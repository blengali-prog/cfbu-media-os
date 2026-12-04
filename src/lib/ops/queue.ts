import type { Sql } from "../publishing/sql-store";
import { makeLogger, type Logger } from "./log";

/**
 * Pipeline job queue on top of 0006_pipeline_jobs.sql. The database does the hard parts
 * (atomic claims with SKIP LOCKED, per-brand concurrency, pause checks, backoff, dead
 * letters); this module enqueues, runs handlers with a timeout, and reports results.
 * Only kinds with a registered handler are claimed, so unbuilt stages never churn.
 */

export type JobKind = "discover" | "dedupe" | "acquire_assets" | "verify_assets" | "render" | "qa" | "submit_for_approval" | "video_process";

export const PRIORITY = { breaking: 100, trending: 75, editorial: 50, evergreen: 25 } as const;

export interface PipelineJob {
  id: string; brand_id: string; kind: JobKind; priority: number; idempotency_key: string;
  payload: Record<string, unknown>; attempts: number; max_attempts: number;
}

export interface HandlerResult { costMicros?: number; next?: { kind: JobKind; key: string; payload: Record<string, unknown>; priority?: number }[] }
export type Handler = (job: PipelineJob, ctx: { sql: Sql; log: Logger }) => Promise<HandlerResult | void>;

/** Errors that will never succeed on retry (bad input, refusals, not configured). */
export class PermanentJobError extends Error {
  constructor(message: string) { super(message); this.name = "PermanentJobError"; }
}

export async function enqueue(sql: Sql, brandId: string, kind: JobKind, key: string, payload: Record<string, unknown>,
                              priority: number = PRIORITY.editorial, maxAttempts = 5): Promise<string> {
  const r = await sql.query<{ id: string }>(`select app.enqueue_pipeline_job($1, $2, $3, $4::jsonb, $5, $6) as id`,
    [brandId, kind, key, JSON.stringify(payload), priority, maxAttempts]);
  return r.rows[0].id;
}

export async function claim(sql: Sql, worker: string, limit: number, kinds: JobKind[]): Promise<PipelineJob[]> {
  const r = await sql.query<PipelineJob>(`select * from app.claim_pipeline_jobs($1, $2, $3::text[])`, [worker, limit, kinds]);
  return r.rows;
}

export async function finish(sql: Sql, jobId: string, worker: string, ok: boolean, error?: string, retryable = true, costMicros = 0): Promise<string> {
  const r = await sql.query<{ s: string }>(`select app.finish_pipeline_job($1, $2, $3, $4, $5, $6) as s`,
    [jobId, worker, ok, error ?? null, retryable, Math.max(0, Math.round(costMicros))]);
  return r.rows[0].s;
}

export async function recoverStale(sql: Sql, olderThan = "15 minutes"): Promise<number> {
  const r = await sql.query<{ n: number }>(`select app.recover_stale_pipeline_jobs($1::interval) as n`, [olderThan]);
  return Number(r.rows[0].n);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`handler timed out after ${ms}ms`)), ms);
    p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
  });
}

/** One worker pass: claim, run, finish. Returns counts per outcome. */
export async function runOnce(sql: Sql, worker: string, handlers: Partial<Record<JobKind, Handler>>,
                              opts: { limit?: number; timeoutMs?: number; log?: Logger } = {}) {
  const log = (opts.log ?? makeLogger()).child({ worker });
  const kinds = Object.keys(handlers) as JobKind[];
  const jobs = kinds.length ? await claim(sql, worker, opts.limit ?? 5, kinds) : [];
  const counts = { succeeded: 0, queued: 0, dead: 0 };
  for (const job of jobs) {
    const jl = log.child({ job: job.id, kind: job.kind, brand: job.brand_id, attempt: job.attempts });
    try {
      const out = (await withTimeout(handlers[job.kind]!(job, { sql, log: jl }), opts.timeoutMs ?? 120_000)) || {};
      for (const n of out.next ?? []) await enqueue(sql, job.brand_id, n.kind, n.key, n.payload, n.priority ?? job.priority);
      await finish(sql, job.id, worker, true, undefined, true, out.costMicros ?? 0);
      counts.succeeded++;
      jl.info("job succeeded", { next: (out.next ?? []).length });
    } catch (e) {
      const err = e as Error;
      const retryable = !(err instanceof PermanentJobError);
      const status = await finish(sql, job.id, worker, false, `${err.name}: ${err.message}`.slice(0, 1000), retryable);
      counts[status as "queued" | "dead"]++;
      (status === "dead" ? jl.error : jl.warn)("job failed", { status, error: err.message.slice(0, 300) });
    }
  }
  return counts;
}
