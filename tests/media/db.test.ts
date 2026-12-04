import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, EDITOR, freshDb, one, OWNER, seed } from "../db/harness";
import { claim, enqueue, finish, recoverStale, runOnce, PermanentJobError } from "../../src/lib/ops/queue";
import { GeminiVerifier } from "../../src/lib/media/verification";
import { request, candidate } from "./fixtures";

/**
 * Database-level behavior of 0005/0006 on a real Postgres (PGlite) with every migration applied.
 */

let db: PGlite;
let s: Awaited<ReturnType<typeof seed>>;
const sql = () => ({ query: (q: string, p?: unknown[]) => db.query(q, p), transaction: async (fn: any) => fn(sql()) }) as any;

async function photo(brand: string, over: Record<string, unknown> = {}) {
  const o = { license: { status: "licensed", source: "Imagn Images", reference: "imagn:1" }, width: 2400, height: 1600, status: "unverified", ...over };
  return (await one<{ id: string }>(db,
    `insert into assets (brand_id, kind, storage_path, sha256, mime_type, size_bytes, width, height, license, verification_status)
     values ($1, 'photo', $2, $3, 'image/jpeg', 1000, $4, $5, $6, $7) returning id`,
    [brand, `p/${Math.random()}`, "a".repeat(64), o.width, o.height, JSON.stringify(o.license), o.status])).id;
}

beforeEach(async () => { db = await freshDb(); s = await seed(db); }, 60_000);

describe("asset reviews and statuses", () => {
  it("an agent cannot mark an asset human-approved", async () => {
    await as(db, { agent: "media-agent" });
    await expect(photo(s.cfb, { status: "human_approved" })).rejects.toThrow(/HUMAN_ONLY/);
    const id = await photo(s.cfb);
    await expect(db.query(`update assets set verification_status = 'human_approved' where id = $1`, [id])).rejects.toThrow(/HUMAN_ONLY/);
  });

  it("an agent cannot review an asset; an owner or editor can, and the status follows", async () => {
    await as(db, { agent: "media-agent" });
    const id = await photo(s.cfb);
    await expect(db.query(`insert into asset_reviews (asset_id, brand_id, decision, reviewer) values ($1, $2, 'approve', $3)`, [id, s.cfb, OWNER]))
      .rejects.toThrow(/HUMAN_ONLY/);
    await as(db, { user: EDITOR });
    await db.query(`insert into asset_reviews (asset_id, brand_id, decision, reviewer) values ($1, $2, 'reject', $3)`, [id, s.cfb, EDITOR]);
    await as(db, { superuser: true });
    expect((await one<{ verification_status: string }>(db, `select verification_status from assets where id = $1`, [id])).verification_status).toBe("human_rejected");
  });

  it("an agent cannot auto-approve an asset without license evidence", async () => {
    await as(db, { agent: "media-agent" });
    await expect(photo(s.cfb, { status: "auto_approved", license: { status: "unknown" } })).rejects.toThrow(/LICENSE_REQUIRED/);
  });

  it("a rejected asset blocks post approval", async () => {
    await as(db, { agent: "media-agent" });
    const id = await photo(s.cfb, { status: "rejected" });
    await as(db, { superuser: true });
    expect((await one<{ p: string[] }>(db, `select app.license_problems(id) as p from content_versions where id = $1`, [s.v1])).p).toEqual([]);
    // attach the rejected asset by creating a new version (versions are immutable)
    await as(db, { agent: "carousel-agent" });
    const v2 = (await one<{ id: string }>(db,
      `insert into content_versions (content_item_id, brand_id, version_no, scene, caption, content_hash, source_asset_ids)
       values ($1, $2, 0, '{"slides":[]}', 'c', '', $3) returning id`, [s.item, s.cfb, [id]])).id;
    await as(db, { superuser: true });
    expect((await one<{ p: string[] }>(db, `select app.license_problems($1) as p`, [v2])).p.join()).toMatch(/REJECTED_ASSET/);
  });

  it("usage rows keep usage counters current", async () => {
    await as(db, { agent: "media-agent" });
    const id = await photo(s.cfb);
    await db.query(`insert into asset_usage (asset_id, brand_id, role) values ($1, $2, 'cover'), ($1, $2, 'slide')`, [id, s.cfb]);
    expect((await one<{ usage_count: number }>(db, `select usage_count from assets where id = $1`, [id])).usage_count).toBe(2);
  });
});

describe("pipeline queue", () => {
  it("is idempotent: the same key never creates a second job", async () => {
    await as(db, { agent: "pipeline" });
    const a = await enqueue(sql(), s.cfb, "discover", "k1", { x: 1 });
    const b = await enqueue(sql(), s.cfb, "discover", "k1", { x: 2 });
    expect(a).toBe(b);
  });

  it("concurrent workers never get the same job, and a brand's concurrency limit holds", async () => {
    await as(db, { agent: "pipeline" });
    for (let i = 0; i < 6; i++) await enqueue(sql(), s.cfb, "render", `r${i}`, {}, 50);
    const w1 = await claim(sql(), "w1", 10, ["render"]);
    const w2 = await claim(sql(), "w2", 10, ["render"]);
    expect(w1).toHaveLength(2);           // brands.max_concurrency defaults to 2
    expect(w2).toHaveLength(0);           // both slots are taken
    await finish(sql(), w1[0].id, "w1", true);
    const w3 = await claim(sql(), "w3", 10, ["render"]);
    expect(w3).toHaveLength(1);
    expect(new Set([...w1, ...w3].map((j) => j.id)).size).toBe(3);
  });

  it("claims breaking news first", async () => {
    await as(db, { agent: "pipeline" });
    await enqueue(sql(), s.cfb, "render", "low", {}, 25);
    await enqueue(sql(), s.cfb, "render", "breaking", {}, 100);
    expect((await claim(sql(), "w", 1, ["render"]))[0].idempotency_key).toBe("breaking");
  });

  it("honours the global and per-brand pause", async () => {
    await as(db, { agent: "pipeline" });
    await enqueue(sql(), s.cfb, "render", "p1", {});
    await as(db, { superuser: true });
    await db.query(`update brands set paused = true where id = $1`, [s.cfb]);
    await as(db, { agent: "pipeline" });
    expect(await claim(sql(), "w", 5, ["render"])).toHaveLength(0);
    await as(db, { superuser: true });
    await db.query(`update brands set paused = false where id = $1`, [s.cfb]);
    await db.query(`update system_controls set global_publish_paused = true`);
    await as(db, { agent: "pipeline" });
    expect(await claim(sql(), "w", 5, ["render"])).toHaveLength(0);
  });

  it("retries with exponential backoff, then dead-letters", async () => {
    await as(db, { agent: "pipeline" });
    const id = await enqueue(sql(), s.cfb, "render", "flaky", {}, 50, 2);
    let [j] = await claim(sql(), "w", 1, ["render"]);
    expect(await finish(sql(), j.id, "w", false, "timeout")).toBe("queued");
    const delayed = await one<{ s: number }>(db, `select extract(epoch from run_after - now()) as s from pipeline_jobs where id = $1`, [id]);
    expect(Number(delayed.s)).toBeGreaterThan(20);
    await db.query(`update pipeline_jobs set run_after = now() where id = $1`, [id]);
    [j] = await claim(sql(), "w", 1, ["render"]);
    expect(await finish(sql(), j.id, "w", false, "timeout again")).toBe("dead");
    expect((await one<{ n: number }>(db, `select count(*)::int as n from pipeline_dead_letters where job_id = $1`, [id])).n).toBe(1);
  });

  it("only the worker holding a job can finish it", async () => {
    await as(db, { agent: "pipeline" });
    await enqueue(sql(), s.cfb, "render", "own", {});
    const [j] = await claim(sql(), "w1", 1, ["render"]);
    await expect(finish(sql(), j.id, "w2", true)).rejects.toThrow(/NOT_OWNER/);
  });

  it("recovers jobs left running by a dead worker", async () => {
    await as(db, { agent: "pipeline" });
    const id = await enqueue(sql(), s.cfb, "render", "stuck", {});
    await claim(sql(), "dead-worker", 1, ["render"]);
    await db.query(`update pipeline_jobs set locked_at = now() - interval '1 hour' where id = $1`, [id]);
    expect(await recoverStale(sql())).toBe(1);
    expect((await one<{ status: string }>(db, `select status from pipeline_jobs where id = $1`, [id])).status).toBe("queued");
  });

  it("runOnce dead-letters permanent errors immediately and never touches publishing", async () => {
    await as(db, { agent: "pipeline" });
    await enqueue(sql(), s.cfb, "qa", "bad", {});
    const counts = await runOnce(sql(), "w", { qa: async () => { throw new PermanentJobError("bad input"); } }, { log: { child: () => ({ info() {}, warn() {}, error() {}, child() { return this; } }) } as any });
    expect(counts.dead).toBe(1);
    expect((await one<{ n: number }>(db, `select count(*)::int as n from publish_jobs`)).n).toBe(0);
  });

  it("signed-in users cannot run the queue functions", async () => {
    await as(db, { user: OWNER });
    await expect(db.query(`select app.claim_pipeline_jobs('x', 1, null)`)).rejects.toThrow();
  });
});

describe("budget enforcement on verification", () => {
  it("refuses a Gemini call once the brand's daily cap is spent", async () => {
    await as(db, { superuser: true });
    await db.query(`update brands set daily_budget_cents = 1 where id = $1`, [s.cfb]);
    await db.query(`insert into cost_ledger (brand_id, category, amount_micros) values ($1, 'image', 20000)`, [s.cfb]);
    const f = vi.fn();
    const v = new GeminiVerifier({ apiKey: "k".repeat(20), fetchImpl: f as any, budget: { sql: sql(), brandId: s.cfb } });
    await expect(v.verify({ bytes: new Uint8Array([1]), mime: "image/jpeg", request: request({ brandId: s.cfb }), candidate: candidate() }))
      .rejects.toThrow(/Budget cap reached/);
    expect(f).not.toHaveBeenCalled();
  });
});
