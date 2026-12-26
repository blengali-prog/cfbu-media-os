import type { MediaFile, ProviderPost } from "./types";
import type { JobContext, PublishStore } from "./publisher";
import { mapLimit } from "../parallel";

/** Minimal SQL surface. PGlite matches it directly; postgres.js is wrapped in src/lib/db.ts. */
export interface Sql {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
}

export type LoadAsset = (storagePath: string) => Promise<Uint8Array>;

/**
 * PublishStore backed by the real database. All safety decisions are made by the
 * database triggers; this class only moves rows and gathers what the provider needs.
 * Runs with the worker's service-role connection and app.actor = 'publishing-agent'.
 */
export class SqlPublishStore implements PublishStore {
  constructor(private readonly sql: Sql, private readonly loadAsset: LoadAsset) {}

  async beginSubmit(jobId: string): Promise<JobContext> {
    return this.sql.transaction(async (tx) => {
      await tx.query(`select set_config('app.actor', 'publishing-agent', true)`);
      const job = one(await tx.query<{ content_item_id: string }>(
        `select content_item_id from publish_jobs where id = $1 for update`, [jobId]), "job");
      // Item first: the trigger re-checks approval + pause on entering 'scheduling'.
      await tx.query(
        `update content_items set state = 'scheduling'
          where id = $1 and state in ('approved','failed')`, [job.content_item_id]);
      const j = one(await tx.query<any>(
        `update publish_jobs set status = 'submitting' where id = $1
         returning approval_id, idempotency_key, attempts, submit_started_at`, [jobId]), "job");
      const a = one(await tx.query<any>(
        `select a.scheduled_at, a.platform_config, a.destination_account_ids, v.caption,
                v.rendered_asset_ids, v.rendered_asset_hashes
           from approvals a join content_versions v on v.id = a.content_version_id
          where a.id = $1 and a.revoked_at is null`, [j.approval_id]), "approval");
      const accounts = await tx.query<{ postbridge_account_id: string }>(
        `select postbridge_account_id from social_accounts where id = any($1::uuid[]) order by postbridge_account_id`,
        [a.destination_account_ids]);
      const assets = await tx.query<{ id: string; storage_path: string; mime_type: string; sha256: string }>(
        `select id, storage_path, mime_type, sha256 from assets where id = any($1::uuid[])`, [a.rendered_asset_ids]);
      const byId = new Map(assets.rows.map((r) => [r.id, r]));
      const expected: string[] = a.rendered_asset_hashes ?? [];

      const approved = (a.rendered_asset_ids as string[]).map((id, i) => {
        const asset = byId.get(id);
        if (!asset) throw new Error(`rendered asset ${id} missing`);
        if (asset.sha256 !== expected[i]) throw new Error(`asset ${id} hash differs from the approved version`);
        return asset;
      });
      // Downloads overlap because this transaction holds the job's row lock until they finish.
      const media: JobContext["media"] = await mapLimit(approved, 4, async (asset, i) => ({
        name: asset.storage_path.split("/").pop()!,
        mimeType: asset.mime_type as MediaFile["mimeType"],
        bytes: await this.loadAsset(asset.storage_path),
        expectedSha256: expected[i],
      }));

      return {
        jobId,
        idempotencyKey: j.idempotency_key,
        attempt: j.attempts,
        submitStartedAt: new Date(j.submit_started_at),
        caption: a.caption,
        accountIds: accounts.rows.map((r) => Number(r.postbridge_account_id)),
        scheduledAt: a.scheduled_at ? new Date(a.scheduled_at).toISOString() : null,
        platformConfigurations: a.platform_config ?? {},
        media,
      };
    });
  }

  async recordSubmitted(jobId: string, post: ProviderPost, how: "created" | "reconciled") {
    await this.sql.transaction(async (tx) => {
      await tx.query(`select set_config('app.actor', 'publishing-agent', true)`);
      await tx.query(`select set_config('app.reason', $1, true)`, [`post ${post.id} ${how}`]);
      const j = one(await tx.query<{ content_item_id: string }>(
        `update publish_jobs set status = 'submitted', postbridge_post_id = $2, postbridge_status = $3, last_error = null
          where id = $1 returning content_item_id`, [jobId, post.id, post.status]), "job");
      await tx.query(`update content_items set state = 'scheduled' where id = $1 and state = 'scheduling'`,
        [j.content_item_id]);
    });
  }

  async recordFailed(jobId: string, error: string, retryable: boolean) {
    await this.sql.transaction(async (tx) => {
      await tx.query(`select set_config('app.actor', 'publishing-agent', true)`);
      await tx.query(`select set_config('app.reason', $1, true)`, [error.slice(0, 500)]);
      const j = one(await tx.query<{ content_item_id: string }>(
        `update publish_jobs set status = 'failed', last_error = $2 where id = $1 returning content_item_id`,
        [jobId, `${retryable ? "[retryable] " : ""}${error}`]), "job");
      await tx.query(`update content_items set state = 'failed' where id = $1 and state = 'scheduling'`,
        [j.content_item_id]);
    });
  }

  /** Poll Post Bridge for a submitted job and move the item forward when it posts. */
  async applyProviderStatus(jobId: string, post: ProviderPost) {
    await this.sql.transaction(async (tx) => {
      await tx.query(`select set_config('app.actor', 'publishing-agent', true)`);
      const j = one(await tx.query<{ content_item_id: string }>(
        `update publish_jobs set postbridge_status = $2,
                status = case when $2 = 'posted' then 'confirmed' else status end
          where id = $1 returning content_item_id`, [jobId, post.status]), "job");
      if (post.status === "posted") {
        await tx.query(`update content_items set state = 'published' where id = $1 and state in ('scheduled','publishing')`,
          [j.content_item_id]);
      } else if (post.status === "failed") {
        await tx.query(`update content_items set state = 'failed' where id = $1 and state in ('scheduled','publishing')`,
          [j.content_item_id]);
      }
    });
  }
}

function one<T>(r: { rows: T[] }, what: string): T {
  if (!r.rows[0]) throw new Error(`${what} not found`);
  return r.rows[0];
}
