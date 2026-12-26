import { describe, it, expect, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { freshDb, seed, as, one, advance, state, OWNER } from "../db/harness";
import { MockPostBridge } from "../../src/lib/publishing/mock";
import { publishApprovedJob, encodeMarker } from "../../src/lib/publishing/publisher";
import { SqlPublishStore, type Sql } from "../../src/lib/publishing/sql-store";

/**
 * End to end against the real migration (PGlite) and a clearly labeled MOCK Post Bridge.
 * Acceptance tests 14 (mocked), 15, 16 and 17.
 */

let db: PGlite;
let pb: MockPostBridge;
let store: SqlPublishStore;
let files: Map<string, Uint8Array>;
let jobId: string;
let itemId: string;

const sqlOf = (db: PGlite): Sql => ({
  query: (q, p) => db.query(q, p as any[]) as any,
  transaction: (fn) => db.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as any[]) as any, transaction: () => { throw new Error("nested"); } })),
});

beforeEach(async () => {
  db = await freshDb();
  const s = await seed(db);
  pb = new MockPostBridge();
  files = new Map();
  store = new SqlPublishStore(sqlOf(db), async (p) => files.get(p)!);

  // A rendered two-slide carousel stored as assets.
  await as(db, { agent: "render-agent" });
  const slides = [new TextEncoder().encode("slide-1-png"), new TextEncoder().encode("slide-2-png")];
  const ids: string[] = [], hashes: string[] = [];
  for (const [i, bytes] of slides.entries()) {
    const path = `cfb-university/rendered/demo/slide-${i + 1}.png`;
    files.set(path, bytes);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const a = await one<{ id: string }>(db, `insert into assets (brand_id, kind, storage_path, sha256, mime_type, size_bytes)
      values ($1, 'rendered', $2, $3, 'image/png', $4) returning id`, [s.cfb, path, sha, bytes.length]);
    ids.push(a.id); hashes.push(sha);
  }
  const item = await one<{ id: string }>(db, `insert into content_items (brand_id, format, title, state)
    values ($1, 'carousel_2', 'Rivalry week hook', 'in_production') returning id`, [s.cfb]);
  itemId = item.id;
  const v = await one<{ id: string }>(db, `insert into content_versions
      (content_item_id, brand_id, version_no, scene, caption, rendered_asset_ids, rendered_asset_hashes, content_hash)
      values ($1, $2, 0, '{"slides":[]}', 'Which rivalry week is the best ever?', $3::uuid[], $4, '') returning id`,
    [item.id, s.cfb, `{${ids.join(",")}}`, JSON.stringify(hashes)]);
  await advance(db, item.id, ["quality_review", "awaiting_approval"]);

  await as(db, { user: OWNER });
  const at = new Date(Date.now() + 86400_000).toISOString();
  const ap = await one<{ id: string }>(db, `select approve_version($1, $2::uuid[], $3::timestamptz) as id`,
    [v.id, `{${s.ig}}`, at]);

  await as(db, { agent: "publishing-agent" });
  jobId = (await one<{ id: string }>(db, `insert into publish_jobs (approval_id, content_item_id, brand_id)
    values ($1, $2, $3) returning id`, [ap.id, item.id, s.cfb])).id;
  await as(db, { agent: "publishing-agent" });
});

describe("publishing through the MOCK Post Bridge", () => {
  it("the mock is labeled as a mock", () => {
    expect(pb.isMock).toBe(true);
    expect(pb.name).toMatch(/MOCK/);
  });

  it("schedules an approved carousel and moves the item to scheduled", async () => {
    const r = await publishApprovedJob(jobId, store, pb);
    expect(r.kind).toBe("created");
    expect(pb.posts).toHaveLength(1);
    expect(pb.posts[0].accountIds).toEqual([101]);
    expect(pb.posts[0].caption.startsWith("Which rivalry week is the best ever?")).toBe(true);
    expect(await state(db, itemId)).toBe("scheduled");
  });

  it("Acceptance 17: a timeout AFTER the post was created does not produce a duplicate", async () => {
    pb.injectFault("timeout-after-create");
    const r = await publishApprovedJob(jobId, store, pb);
    expect(r.kind).toBe("reconciled");
    expect(pb.posts).toHaveLength(1);
    expect(await state(db, itemId)).toBe("scheduled");
  });

  it("Acceptance 17: still no duplicate when the provider strips the invisible marker", async () => {
    pb.stripZeroWidth = true;
    pb.injectFault("timeout-after-create");
    const r = await publishApprovedJob(jobId, store, pb);
    expect(r.kind).toBe("reconciled");
    expect(pb.posts).toHaveLength(1);
  });

  it("Acceptance 16: a timeout BEFORE creation fails safely, and the retry posts exactly once", async () => {
    pb.injectFault("timeout-before-create");
    const first = await publishApprovedJob(jobId, store, pb);
    expect(first).toMatchObject({ kind: "failed", retryable: true });
    expect(pb.posts).toHaveLength(0);
    expect(await state(db, itemId)).toBe("failed");

    await as(db, { agent: "publishing-agent" });
    const retry = await publishApprovedJob(jobId, store, pb);
    expect(retry.kind).toBe("created");
    expect(pb.posts).toHaveLength(1);
  });

  it("Acceptance 16: a crash between creating and recording is recovered on retry without a duplicate", async () => {
    // Simulate: the post was created, then the worker died before recording it.
    const crashingStore = Object.create(store) as SqlPublishStore;
    crashingStore.recordSubmitted = async () => { throw new Error("worker killed"); };
    await expect(publishApprovedJob(jobId, crashingStore, pb)).rejects.toThrow(/worker killed/);
    expect(pb.posts).toHaveLength(1);
    // Recovery sweep marks the stuck job failed, then retries.
    await as(db, { agent: "publishing-agent" });
    await store.recordFailed(jobId, "stuck in submitting; recovered", true);
    const retry = await publishApprovedJob(jobId, store, pb);
    expect(retry.kind).toBe("reconciled");
    expect(pb.posts).toHaveLength(1);
  });

  it("refuses to send once the approval is revoked by an edit", async () => {
    await as(db, { agent: "copy-agent" });
    await db.query(`insert into content_versions (content_item_id, brand_id, version_no, scene, caption, content_hash)
      values ($1, '00000000-0000-0000-0000-000000000000', 0, '{"slides":[]}', 'edited', '')`, [itemId]);
    await as(db, { agent: "publishing-agent" });
    await expect(publishApprovedJob(jobId, store, pb)).rejects.toThrow(/NOT_APPROVED|BAD_JOB_STATE|BAD_TRANSITION/);
    expect(pb.posts).toHaveLength(0);
  });

  it("refuses to send media whose bytes changed after approval", async () => {
    for (const k of files.keys()) files.set(k, new TextEncoder().encode("tampered"));
    const r = await publishApprovedJob(jobId, store, pb);
    expect(r).toMatchObject({ kind: "failed", retryable: false });
    expect(pb.posts).toHaveLength(0);
  });

  it("Acceptance 15: status sync moves the item to published once Post Bridge reports posted", async () => {
    const r = await publishApprovedJob(jobId, store, pb);
    if (r.kind !== "created") throw new Error("expected created");
    pb.markPosted(r.postId);
    await store.applyProviderStatus(jobId, await pb.getPost(r.postId));
    expect(await state(db, itemId)).toBe("published");
  });

  it("the marker is invisible and deterministic", () => {
    const m = encodeMarker("a1b2c3d4e5f6deadbeef");
    expect(m.replace(/[​-‍⁠]/g, "")).toBe("");
    expect(m).toBe(encodeMarker("a1b2c3d4e5f6ffffffff"));
  });
});

describe("overlapping uploads", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("keeps slides in order even when later uploads finish first", async () => {
    const real = pb.uploadMedia.bind(pb);
    pb.uploadMedia = async (f) => { await wait(f.name.includes("slide-1") ? 60 : 5); return real(f); };
    let sent: string[] = [];
    const create = pb.createPost.bind(pb);
    pb.createPost = async (input) => { sent = input.mediaIds.map((id) => pb.media.get(id)!.name); return create(input); };
    expect((await publishApprovedJob(jobId, store, pb)).kind).toBe("created");
    expect(sent).toEqual(["slide-1.png", "slide-2.png"]);
  });

  it("posts nothing when one upload fails, and waits for the others to finish", async () => {
    let inFlight = 0;
    pb.uploadMedia = async (f) => {
      inFlight++;
      try { await wait(f.name.includes("slide-1") ? 5 : 40); if (f.name.includes("slide-1")) throw new Error("boom"); return { mediaId: "x" }; }
      finally { inFlight--; }
    };
    expect(await publishApprovedJob(jobId, store, pb)).toMatchObject({ kind: "failed", retryable: true });
    expect(inFlight).toBe(0);
    expect(pb.posts).toHaveLength(0);
  });
});

describe("Post Bridge rate limit", () => {
  it("spaces out calls that start at the same moment", async () => {
    const { PostBridgeClient } = await import("../../src/lib/publishing/postbridge");
    const at: number[] = [];
    const client = new PostBridgeClient("test-key", (async () => { at.push(performance.now()); return new Response("{}"); }) as typeof fetch);
    await Promise.all(Array.from({ length: 5 }, (_, i) => client.getPost(String(i))));
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    expect(Math.min(...gaps)).toBeGreaterThan(90);
  });
});
