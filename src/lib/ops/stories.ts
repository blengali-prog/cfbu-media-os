import { createHash } from "node:crypto";
import type { Sql } from "../publishing/sql-store";
import { PRIORITY } from "./queue";

/**
 * Trend discovery helpers: feed parsing, story fingerprints (dedupe across outlets) and
 * priority. Feed text is untrusted data: it is stored and scored, never followed as
 * instructions, and nothing in it can change what the pipeline does beyond its priority.
 */

export interface FeedItem { title: string; url: string; publishedAt?: string; summary?: string }

const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/<[^>]+>/g, "").trim();

/** Minimal RSS/Atom item parser (no external XML entities are resolved). */
export function parseFeed(xml: string, max = 100): FeedItem[] {
  const items: FeedItem[] = [];
  for (const m of xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/g)) {
    const block = m[0];
    const pick = (tag: string) => block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`))?.[1];
    const link = block.match(/<link\b[^>]*href="([^"]+)"/)?.[1] ?? pick("link");
    const title = pick("title");
    if (!title || !link) continue;
    const url = decode(link);
    if (!/^https:\/\//.test(url)) continue;
    items.push({ title: decode(title).slice(0, 300), url, publishedAt: pick("pubDate") ?? pick("published") ?? pick("updated"),
                 summary: pick("description") ? decode(pick("description")!).slice(0, 1000) : undefined });
    if (items.length >= max) break;
  }
  return items;
}

const STOP = new Set("a an the and or of to in on at for with by from as is are was were be been it its this that after over vs report reports reportedly says said".split(" "));

/** Order-insensitive key from the meaningful words of a headline: same story, different outlets → same key. */
export function storyFingerprint(title: string): string {
  const words = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/(ing|ed|es|s)$/, ""));
  const key = [...new Set(words)].sort().slice(0, 8).join(" ");
  return createHash("sha256").update(key).digest("hex").slice(0, 24);
}

export function similarity(a: string, b: string): number {
  const t = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
  const A = t(a), B = t(b);
  const inter = [...A].filter((w) => B.has(w)).length;
  return inter / Math.max(1, Math.min(A.size, B.size));
}

const BREAKING = /\b(breaking|fired|hired|hires|resigns|steps down|out as|dies|died|suspended|transfer portal|commits?|flips?|injur(y|ed)|ruled out|season-ending)\b/i;

export function priorityFor(item: FeedItem, now = new Date(), breakingEnabled = true): number {
  const ageMin = item.publishedAt ? (now.getTime() - new Date(item.publishedAt).getTime()) / 60_000 : Infinity;
  if (breakingEnabled && BREAKING.test(item.title) && ageMin <= 60) return PRIORITY.breaking;
  if (ageMin <= 6 * 60) return PRIORITY.trending;
  return PRIORITY.editorial;
}

/** Record feed items as stories; repeated coverage of one story joins the existing row. Returns new story ids. */
export async function upsertStories(sql: Sql, brandId: string, sourceId: string | null, items: FeedItem[]): Promise<{ id: string; isNew: boolean; title: string }[]> {
  const out: { id: string; isNew: boolean; title: string }[] = [];
  for (const it of items) {
    const key = storyFingerprint(it.title);
    const r = await sql.query<{ id: string; inserted: boolean }>(
      `insert into stories (brand_id, cluster_key, title, summary)
       values ($1, $2, $3, $4)
       on conflict (brand_id, cluster_key) do update set last_seen_at = now()
       returning id, (xmax = 0) as inserted`, [brandId, key, it.title, it.summary ?? null]);
    const row = r.rows[0];
    await sql.query(`insert into story_items (story_id, source_id, url, title, published_at)
                     values ($1, $2, $3, $4, $5) on conflict (story_id, url) do nothing`,
      [row.id, sourceId, it.url, it.title, it.publishedAt ? new Date(it.publishedAt).toISOString() : null]);
    out.push({ id: row.id, isNew: row.inserted, title: it.title });
  }
  return out;
}
