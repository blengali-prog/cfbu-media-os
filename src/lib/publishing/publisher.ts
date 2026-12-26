import { createHash } from "node:crypto";
import { mapLimit } from "../parallel";
import {
  AmbiguousOutcomeError,
  ProviderRejectedError,
  type MediaFile,
  type ProviderPost,
  type PublishingProvider,
} from "./types";

/**
 * Publishes ONE approved content version through a PublishingProvider, exactly once.
 *
 * Safety layers:
 *  - store.beginSubmit() flips the job to "submitting" in the database; the database trigger
 *    refuses unless a live approval matches the current version and nothing is paused.
 *  - Every media file's SHA-256 must equal the hash recorded in the approved version.
 *  - Post Bridge has no idempotency keys, so each caption carries an invisible marker derived
 *    from the job's idempotency key. Before any retry, and after any ambiguous failure, we look
 *    for an existing post (by marker, or by exact caption + accounts + time) and adopt it.
 */

export interface JobContext {
  jobId: string;
  idempotencyKey: string;
  attempt: number;                 // 1 on first submission
  submitStartedAt: Date;
  caption: string;
  accountIds: number[];            // Post Bridge account ids, from the approval
  scheduledAt: string | null;      // from the approval; null = now
  platformConfigurations: Record<string, unknown>;
  media: Array<MediaFile & { expectedSha256: string }>;
}

export interface PublishStore {
  /** Atomically mark the job submitting. MUST throw if the database refuses. */
  beginSubmit(jobId: string): Promise<JobContext>;
  recordSubmitted(jobId: string, post: ProviderPost, how: "created" | "reconciled"): Promise<void>;
  recordFailed(jobId: string, error: string, retryable: boolean): Promise<void>;
}

export type PublishOutcome =
  | { kind: "created"; postId: string }
  | { kind: "reconciled"; postId: string }
  | { kind: "failed"; error: string; retryable: boolean };

const ZW0 = "​", ZW1 = "‌", ZWD = "⁠";
const MARKER_HEX = 12;               // 48 bits
const MARKER_LEN = MARKER_HEX * 4 + 2;
const INSTAGRAM_CAPTION_LIMIT = 2200;

export function encodeMarker(key: string): string {
  const hex = key.replace(/[^0-9a-f]/gi, "").slice(0, MARKER_HEX).toLowerCase().padEnd(MARKER_HEX, "0");
  let bits = "";
  for (const c of hex) bits += parseInt(c, 16).toString(2).padStart(4, "0");
  return ZWD + [...bits].map((b) => (b === "1" ? ZW1 : ZW0)).join("") + ZWD;
}

export function withMarker(caption: string, key: string): string {
  return caption.length + MARKER_LEN <= INSTAGRAM_CAPTION_LIMIT ? caption + encodeMarker(key) : caption;
}

const stripInvisible = (s: string) => s.replace(/[​-‍⁠]/g, "");
const sameSet = (a: number[], b: number[]) =>
  a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
const sameTime = (a: string | null, b: string | null) =>
  a === b || (!!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < 1000);

export async function findExistingPost(provider: PublishingProvider, ctx: JobContext): Promise<ProviderPost | null> {
  const marker = encodeMarker(ctx.idempotencyKey);
  const since = ctx.submitStartedAt.getTime() - 10 * 60_000;
  for (let offset = 0; offset < 200; offset += 50) {
    const page = await provider.listPosts({ limit: 50, offset });
    for (const p of page) {
      if (p.caption.includes(marker)) return p;
      const recent = Date.parse(p.createdAt) >= since;
      if (recent && stripInvisible(p.caption) === stripInvisible(ctx.caption)
          && sameSet(p.accountIds, ctx.accountIds) && sameTime(p.scheduledAt, ctx.scheduledAt)) {
        return p;
      }
    }
    if (page.length < 50) break;
  }
  return null;
}

export async function publishApprovedJob(
  jobId: string,
  store: PublishStore,
  provider: PublishingProvider,
): Promise<PublishOutcome> {
  const ctx = await store.beginSubmit(jobId); // throws if not approved / paused

  for (const m of ctx.media) {
    const actual = createHash("sha256").update(m.bytes).digest("hex");
    if (actual !== m.expectedSha256) {
      const error = `media ${m.name} does not match the approved file`;
      await store.recordFailed(jobId, error, false);
      return { kind: "failed", error, retryable: false };
    }
  }

  // Any retry starts by checking whether an earlier attempt already succeeded.
  if (ctx.attempt > 1) {
    const existing = await findExistingPost(provider, ctx);
    if (existing) {
      await store.recordSubmitted(jobId, existing, "reconciled");
      return { kind: "reconciled", postId: existing.id };
    }
  }

  let mediaIds: string[];
  try {
    // Slides upload together; ids stay in slide order.
    mediaIds = await mapLimit(ctx.media, 4, async (m) => (await provider.uploadMedia(m)).mediaId);
  } catch (err) {
    const error = `media upload failed: ${(err as Error).message}`;
    await store.recordFailed(jobId, error, true); // nothing was posted yet
    return { kind: "failed", error, retryable: true };
  }

  let post: ProviderPost;
  try {
    post = await provider.createPost({
      caption: withMarker(ctx.caption, ctx.idempotencyKey),
      accountIds: ctx.accountIds,
      mediaIds,
      scheduledAt: ctx.scheduledAt,
      platformConfigurations: ctx.platformConfigurations,
    });
  } catch (err) {
    if (err instanceof AmbiguousOutcomeError) {
      const existing = await findExistingPost(provider, ctx).catch(() => null);
      if (existing) {
        await store.recordSubmitted(jobId, existing, "reconciled");
        return { kind: "reconciled", postId: existing.id };
      }
      const error = "request timed out and no post was found; safe to retry (retry re-checks first)";
      await store.recordFailed(jobId, error, true);
      return { kind: "failed", error, retryable: true };
    }
    const error = err instanceof ProviderRejectedError ? `${err.message}: ${JSON.stringify(err.body ?? "")}` : String(err);
    await store.recordFailed(jobId, error, false);
    return { kind: "failed", error, retryable: false };
  }

  // The post now exists. If recording it fails, let the error propagate: the job stays in
  // "submitting" and the recovery sweep (recoverStuckJobs) reconciles it on retry instead of
  // ever marking a live post as failed.
  await store.recordSubmitted(jobId, post, "created");
  return { kind: "created", postId: post.id };
}
