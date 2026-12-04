import type { Sql } from "../publishing/sql-store";
import { safeFetchBytes } from "../media/safe-fetch";
import { PermanentJobError, type Handler } from "./queue";
import { parseFeed, priorityFor, upsertStories } from "./stories";

/**
 * Stage handlers that can run today. Later stages (asset acquisition with the media engine,
 * render, QA, submit-for-approval) register here as they are wired to real infrastructure;
 * until a handler exists its jobs are never claimed. No handler can approve or publish.
 */

export interface DiscoverDeps { fetchImpl?: typeof fetch; resolve?: (host: string) => Promise<string[]>; now?: () => Date }

export function discoverHandler(deps: DiscoverDeps = {}): Handler {
  return async (job, { sql, log }) => {
    const sourceId = String(job.payload.sourceId ?? "");
    const src = await sql.query<{ id: string; url: string; kind: string; enabled: boolean; brand_id: string }>(
      `select id, url, kind, enabled, brand_id from sources where id = $1`, [sourceId]);
    const s = src.rows[0];
    if (!s || s.brand_id !== job.brand_id) throw new PermanentJobError("source not found for this brand");
    if (!s.enabled) return {};
    if (s.kind !== "rss") throw new PermanentJobError(`source kind ${s.kind} has no discovery handler yet`);
    const brand = (await sql.query<{ breaking_news: boolean }>(`select breaking_news from brands where id = $1`, [job.brand_id])).rows[0];
    const feed = await safeFetchBytes(s.url, {
      maxBytes: 2_000_000, timeoutMs: 15_000, fetchImpl: deps.fetchImpl, resolve: deps.resolve,
      acceptMime: /(xml|rss|atom|text\/plain)/i,
    });
    const items = parseFeed(new TextDecoder().decode(feed.bytes));
    const stories = await upsertStories(sql, job.brand_id, s.id, items);
    const now = deps.now?.() ?? new Date();
    let breaking = 0;
    for (const [i, st] of stories.entries()) {
      const p = priorityFor(items[i], now, brand?.breaking_news ?? true);
      if (p >= 100) breaking++;
      await sql.query(`update stories set opportunity_score = greatest(coalesce(opportunity_score, 0), $2) where id = $1`, [st.id, p]);
    }
    log.info("feed processed", { items: items.length, new: stories.filter((x) => x.isNew).length, breaking });
    return {};
  };
}

/** Enqueue a discovery job per enabled RSS source, one per source per time bucket (idempotent). */
export async function scheduleDiscovery(sql: Sql, bucket: string): Promise<number> {
  const r = await sql.query<{ n: number }>(
    `select count(app.enqueue_pipeline_job(s.brand_id, 'discover', 'discover:' || s.id || ':' || $1,
                                           jsonb_build_object('sourceId', s.id), 60, 3)) as n
       from sources s join brands b on b.id = s.brand_id
      where s.enabled and s.kind = 'rss' and not b.paused`, [bucket]);
  return Number(r.rows[0]?.n ?? 0);
}
