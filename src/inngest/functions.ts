import { Inngest, NonRetriableError } from "inngest";
import { asAgent, db } from "../lib/db";
import { serverEnv } from "../lib/env";
import { serviceClient } from "../lib/supabase/server";
import { MockPostBridge } from "../lib/publishing/mock";
import { PostBridgeClient } from "../lib/publishing/postbridge";
import { publishApprovedJob } from "../lib/publishing/publisher";
import { SqlPublishStore } from "../lib/publishing/sql-store";
import type { PublishingProvider } from "../lib/publishing/types";
import { recoverStale, runOnce } from "../lib/ops/queue";
import { discoverHandler, scheduleDiscovery } from "../lib/ops/handlers";
import { makeLogger } from "../lib/ops/log";

/**
 * Durable background jobs. They run in the cloud whether or not the dashboard is open.
 * Nothing here can approve; the database refuses any publish step without a valid approval.
 */
export const inngest = new Inngest({ id: "cfbu-media-os" });

function provider(): PublishingProvider {
  const env = serverEnv();
  return env.PUBLISHING_MODE === "live" ? new PostBridgeClient(env.POST_BRIDGE_API_KEY!) : new MockPostBridge();
}

function store() {
  const bucket = serverEnv().STORAGE_BUCKET;
  return new SqlPublishStore(db(), async (path) => {
    const { data, error } = await serviceClient().storage.from(bucket).download(path);
    if (error || !data) throw new Error(`could not load ${path}`);
    return new Uint8Array(await data.arrayBuffer());
  });
}

const REFUSALS = /NOT_APPROVED|PAUSED|BAD_JOB_STATE|BAD_TRANSITION|HUMAN_ONLY|STALE_VERSION/;

async function runPublish(jobId: string) {
  try {
    return await publishApprovedJob(jobId, store(), provider());
  } catch (err) {
    // Database refusals are final: retrying would never change the answer.
    if (err instanceof Error && REFUSALS.test(err.message)) throw new NonRetriableError(err.message);
    throw err;
  }
}

/** Fired by the approval route right after a human approves. */
export const publishOnApproval = inngest.createFunction(
  {
    id: "publish-on-approval",
    triggers: [{ event: "content/approved" }],
    concurrency: { key: "event.data.brandId", limit: 1 },
    retries: 3,
  },
  async ({ event, step }) => {
    const { approvalId } = event.data as { approvalId: string; brandId: string };
    const jobId = await step.run("create-job", () =>
      asAgent("publishing-agent", async (tx) => {
        const r = await tx.query<{ id: string }>(
          `insert into publish_jobs (approval_id, content_item_id, brand_id)
           select id, content_item_id, brand_id from approvals where id = $1 and revoked_at is null
           on conflict (approval_id) do update set updated_at = now()
           returning id`, [approvalId]);
        if (!r.rows[0]) throw new NonRetriableError("approval not found or revoked");
        return r.rows[0].id;
      }));
    return step.run("publish", () => runPublish(jobId));
  },
);

/** Retries a failed, retryable job. Every retry re-checks Post Bridge for an existing post first. */
export const retryPublish = inngest.createFunction(
  { id: "retry-publish", triggers: [{ event: "content/publish.retry" }], concurrency: { key: "event.data.jobId", limit: 1 } },
  async ({ event, step }) => step.run("publish", () => runPublish((event.data as { jobId: string }).jobId)),
);

/** Recovery sweep: a job stuck in "submitting" (worker died) is failed as retryable and retried. */
export const recoverStuckJobs = inngest.createFunction(
  { id: "recover-stuck-jobs", triggers: [{ cron: "*/20 * * * *" }] },
  async ({ step }) => {
    const stuck = await step.run("find-stuck", async () =>
      (await db().query<{ id: string }>(
        `select id from publish_jobs where status = 'submitting' and submit_started_at < now() - interval '10 minutes'`)).rows);
    const retryable = await step.run("find-retryable", async () =>
      (await db().query<{ id: string }>(
        `select id from publish_jobs where status = 'failed' and last_error like '[retryable]%' and attempts < 4`)).rows);
    for (const j of stuck) {
      await step.run(`fail-${j.id}`, () => store().recordFailed(j.id, "stuck in submitting; recovered by sweep", true));
    }
    // Approvals revoked after scheduling (an edit, or a change of accounts/time): pull the post back.
    const toCancel = await step.run("find-cancel-requested", async () =>
      (await db().query<{ id: string; postbridge_post_id: string | null }>(
        `select id, postbridge_post_id from publish_jobs where status = 'cancel_requested'`)).rows);
    for (const j of toCancel) {
      await step.run(`cancel-${j.id}`, async () => {
        if (j.postbridge_post_id) await provider().deletePost(j.postbridge_post_id);
        await asAgent("publishing-agent", (tx) =>
          tx.query(`update publish_jobs set status = 'cancelled' where id = $1 and status = 'cancel_requested'`, [j.id]));
      });
    }
    const ids = [...stuck, ...retryable].map((j) => j.id);
    if (ids.length) await step.sendEvent("retry", ids.map((jobId) => ({ name: "content/publish.retry", data: { jobId } })));
    return { recovered: ids.length };
  },
);

/** Pulls Post Bridge status for submitted posts (Post Bridge has no webhooks). */
export const syncStatuses = inngest.createFunction(
  { id: "sync-post-statuses", triggers: [{ cron: "7 * * * *" }, { event: "content/status.sync" }] },
  async ({ step }) => {
    const jobs = await step.run("due", async () =>
      (await db().query<{ id: string; postbridge_post_id: string }>(
        `select j.id, j.postbridge_post_id from publish_jobs j join approvals a on a.id = j.approval_id
          where j.status = 'submitted' and j.postbridge_post_id is not null
            and (a.scheduled_at is null or a.scheduled_at < now() + interval '5 minutes')`)).rows);
    const p = provider();
    for (const j of jobs) {
      await step.run(`sync-${j.id}`, async () => store().applyProviderStatus(j.id, await p.getPost(j.postbridge_post_id)));
    }
    return { checked: jobs.length };
  },
);

/**
 * Continuous pipeline (off unless PIPELINE_ENABLED=true). Every 5 minutes: recover jobs left
 * running by a dead worker, enqueue discovery per enabled source (idempotent per 15-minute
 * bucket), then run one worker pass. Pipeline jobs never approve or publish.
 */
export const pipelineTick = inngest.createFunction(
  { id: "pipeline-tick", triggers: [{ cron: "*/5 * * * *" }], concurrency: { limit: 1 } },
  async ({ step }) => {
    if (serverEnv().PIPELINE_ENABLED !== "true") return { skipped: "PIPELINE_ENABLED is not true" };
    const recovered = await step.run("recover-stale", () => recoverStale(db()));
    const bucket = new Date(Math.floor(Date.now() / 900_000) * 900_000).toISOString();
    const scheduled = await step.run("schedule-discovery", () => scheduleDiscovery(db(), bucket));
    const ran = await step.run("work", () =>
      // Not wrapped in one transaction: each claim/finish commits on its own, so a slow feed
      // never holds row locks and a crash leaves jobs for recover-stale.
      runOnce(db(), `inngest-${bucket}`, { discover: discoverHandler() }, { limit: 10, log: makeLogger({ fn: "pipeline-tick" }) }));
    return { recovered, scheduled, ran };
  },
);

export const functions = [publishOnApproval, retryPublish, recoverStuckJobs, syncStatuses, pipelineTick];
