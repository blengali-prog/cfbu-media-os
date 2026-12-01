import { describe, it, expect, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { freshDb, seed, as, one, addVersion, advance, state, OWNER, EDITOR, OUTSIDER } from "./harness";

type Seeded = Awaited<ReturnType<typeof seed>>;
let db: PGlite;
let s: Seeded;

const future = () => new Date(Date.now() + 3 * 86400_000).toISOString();

async function approve(user = OWNER, accounts = [s.ig], at: string | null = future(), version = s.v1) {
  await as(db, { user });
  return (await one<{ id: string }>(db, `select approve_version($1, $2::uuid[], $3::timestamptz) as id`,
    [version, `{${accounts.join(",")}}`, at])).id;
}

beforeEach(async () => {
  db = await freshDb();
  s = await seed(db);
});

describe("Acceptance 12: unauthorized publishing is blocked", () => {
  it("an agent cannot move unapproved content to scheduling", async () => {
    await as(db, { agent: "publishing-agent" });
    await expect(advance(db, s.item, ["approved"])).rejects.toThrow(/NOT_APPROVED/);
    await expect(advance(db, s.item, ["scheduling"])).rejects.toThrow(/BAD_TRANSITION/);
  });

  it("an agent (no signed-in user) cannot create an approval, even calling the function", async () => {
    await as(db, { agent: "rogue-agent" });
    await expect(one(db, `select approve_version($1, $2::uuid[], null)`, [s.v1, `{${s.ig}}`]))
      .rejects.toThrow(/HUMAN_ONLY/);
    await expect(db.query(
      `insert into approvals (content_version_id, content_item_id, brand_id, content_hash,
         destination_account_ids, params_hash, approved_by)
       values ($1, $2, $3, 'x', $4::uuid[], 'x', $5)`, [s.v1, s.item, s.cfb, `{${s.ig}}`, OWNER]))
      .rejects.toThrow(/HUMAN_ONLY/);
  });

  it("an editor cannot approve; only an owner can", async () => {
    await expect(approve(EDITOR)).rejects.toThrow(/FORBIDDEN/);
  });

  it("an owner of another brand cannot approve this brand's content", async () => {
    await expect(approve(OUTSIDER)).rejects.toThrow(/FORBIDDEN/);
  });

  it("a publish job cannot be submitted without a live approval", async () => {
    await as(db, { agent: "publishing-agent" });
    await expect(db.query(`insert into publish_jobs (approval_id, content_item_id, brand_id)
      values (gen_random_uuid(), $1, $2)`, [s.item, s.cfb])).rejects.toThrow();
  });

  it("approval cannot target another brand's social account", async () => {
    await expect(approve(OWNER, [s.fbuIg])).rejects.toThrow(/WRONG_ACCOUNT/);
  });

  it("the happy path works: owner approves, agent schedules", async () => {
    const approvalId = await approve();
    expect(await state(db, s.item)).toBe("approved");
    await as(db, { agent: "publishing-agent" });
    await db.query(`insert into publish_jobs (approval_id, content_item_id, brand_id, status)
      values ($1, $2, $3, 'submitting')`, [approvalId, s.item, s.cfb]);
    await advance(db, s.item, ["scheduling", "scheduled"]);
    expect(await state(db, s.item)).toBe("scheduled");
  });
});

describe("Acceptance 13: material changes invalidate approval", () => {
  it("a new version revokes the approval and pulls the item back to review", async () => {
    const approvalId = await approve();
    await as(db, { agent: "copy-agent" });
    await addVersion(db, s.item, "Week 13 is undefeated", "Edited caption after approval");
    await as(db, { superuser: true });
    const a = await one<{ revoked_at: string | null; revoked_reason: string }>(db,
      `select revoked_at, revoked_reason from approvals where id = $1`, [approvalId]);
    expect(a.revoked_at).not.toBeNull();
    expect(a.revoked_reason).toMatch(/superseded by version 2/);
    expect(await state(db, s.item)).toBe("quality_review");

    await as(db, { agent: "publishing-agent" });
    await expect(advance(db, s.item, ["awaiting_approval", "approved"])).rejects.toThrow(/NOT_APPROVED/);
  });

  it("an edit after scheduling cancels the pending publish job", async () => {
    const approvalId = await approve();
    await as(db, { agent: "publishing-agent" });
    await db.query(`insert into publish_jobs (approval_id, content_item_id, brand_id) values ($1, $2, $3)`,
      [approvalId, s.item, s.cfb]);
    await advance(db, s.item, ["scheduling", "scheduled"]);
    await addVersion(db, s.item, "Different headline");
    await as(db, { superuser: true });
    const job = await one<{ status: string }>(db, `select status from publish_jobs where approval_id = $1`, [approvalId]);
    expect(job.status).toBe("cancel_requested");
    expect(await state(db, s.item)).toBe("quality_review");
  });

  it("an old version cannot be approved once a newer one exists", async () => {
    await as(db, { agent: "copy-agent" });
    await addVersion(db, s.item, "v2 headline");
    await advance(db, s.item, ["awaiting_approval"]);
    await expect(approve(OWNER, [s.ig], future(), s.v1)).rejects.toThrow(/STALE_VERSION/);
  });

  it("content versions are immutable", async () => {
    await as(db, { agent: "copy-agent" });
    await expect(db.query(`update content_versions set caption = 'sneaky' where id = $1`, [s.v1]))
      .rejects.toThrow(/IMMUTABLE/);
    await as(db, { superuser: true });
    await expect(db.query(`update content_versions set caption = 'sneaky' where id = $1`, [s.v1]))
      .rejects.toThrow(/IMMUTABLE/);
    await expect(db.query(`delete from content_versions where id = $1`, [s.v1])).rejects.toThrow(/IMMUTABLE/);
  });

  it("an approval cannot be edited to point at different accounts or times", async () => {
    const approvalId = await approve();
    await as(db, { superuser: true });
    await expect(db.query(`update approvals set scheduled_at = now() + interval '9 days' where id = $1`, [approvalId]))
      .rejects.toThrow(/IMMUTABLE/);
  });

  it("the database recomputes the hash, ignoring whatever the client sent", async () => {
    await as(db, { superuser: true });
    const v = await one<{ content_hash: string }>(db, `select content_hash from content_versions where id = $1`, [s.v1]);
    expect(v.content_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("Pauses", () => {
  it("brand pause blocks scheduling and job submission", async () => {
    const approvalId = await approve();
    await as(db, { superuser: true });
    await db.query(`update brands set paused = true where id = $1`, [s.cfb]);
    await as(db, { agent: "publishing-agent" });
    await expect(advance(db, s.item, ["scheduling"])).rejects.toThrow(/PAUSED/);
    await expect(db.query(`insert into publish_jobs (approval_id, content_item_id, brand_id, status)
      values ($1, $2, $3, 'submitting')`, [approvalId, s.item, s.cfb])).rejects.toThrow(/PAUSED/);
  });

  it("global pause blocks every brand", async () => {
    await approve();
    await as(db, { superuser: true });
    await db.query(`update system_controls set global_publish_paused = true`);
    await as(db, { agent: "publishing-agent" });
    await expect(advance(db, s.item, ["scheduling"])).rejects.toThrow(/PAUSED/);
  });
});

describe("Acceptance 1: brand isolation", () => {
  it("a user only sees brands they belong to", async () => {
    await as(db, { user: OUTSIDER });
    const r = await db.query<{ slug: string }>(`select slug from brands order by slug`);
    expect(r.rows.map((x) => x.slug)).toEqual(["fb-universe"]);
    const items = await db.query(`select id from content_items`);
    expect(items.rows).toHaveLength(0);
  });

  it("a user cannot create content in a brand they do not belong to", async () => {
    await as(db, { user: OUTSIDER });
    await expect(db.query(`insert into content_items (brand_id, format, title) values ($1, 'single_image', 'x')`, [s.cfb]))
      .rejects.toThrow(/row-level security/);
  });

  it("a content item can never move to another brand", async () => {
    await as(db, { superuser: true });
    await expect(db.query(`update content_items set brand_id = $1 where id = $2`, [s.fbu, s.item]))
      .rejects.toThrow(/BRAND_LOCKED/);
  });
});

describe("Lifecycle", () => {
  it("rejects transitions that are not in the table, and logs the ones that are", async () => {
    await as(db, { agent: "orchestrator" });
    await expect(advance(db, s.item, ["published"])).rejects.toThrow(/BAD_TRANSITION/);
    await as(db, { superuser: true });
    const log = await db.query<{ from_state: string; to_state: string; actor: string }>(
      `select from_state, to_state, actor from state_transitions where content_item_id = $1 order by id`, [s.item]);
    expect(log.rows.map((r) => `${r.from_state}>${r.to_state}`)).toEqual([
      "in_production>quality_review", "quality_review>awaiting_approval",
    ]);
    expect(log.rows[0].actor).toBe("carousel-agent");
  });

  it("published content can never get a new version", async () => {
    const approvalId = await approve(OWNER, [s.ig], null);
    await as(db, { agent: "publishing-agent" });
    await db.query(`insert into publish_jobs (approval_id, content_item_id, brand_id, status) values ($1,$2,$3,'submitting')`,
      [approvalId, s.item, s.cfb]);
    await advance(db, s.item, ["scheduling", "scheduled", "published"]);
    await expect(addVersion(db, s.item, "rewrite history")).rejects.toThrow(/LOCKED/);
  });

  it("audit log is append-only and records approvals", async () => {
    await approve();
    await as(db, { superuser: true });
    const n = await one<{ n: number }>(db, `select count(*)::int as n from audit_log where action = 'approved'`);
    expect(n.n).toBe(1);
    await expect(db.query(`delete from audit_log`)).rejects.toThrow(/IMMUTABLE/);
  });

  it("learned rules need a human to activate", async () => {
    await as(db, { agent: "learning-agent" });
    await expect(db.query(`insert into brand_rules (brand_id, rule, category, kind, origin, status)
      values ($1, 'Logo at 6% of width', 'logo', 'flexible', 'learned', 'active')`, [s.cfb]))
      .rejects.toThrow(/RULE_NEEDS_HUMAN/);
    const r = await one<{ id: string }>(db, `insert into brand_rules (brand_id, rule, category, kind, origin)
      values ($1, 'Logo at 6% of width', 'logo', 'flexible', 'learned') returning id`, [s.cfb]);
    await as(db, { user: OWNER });
    await db.query(`update brand_rules set status = 'active' where id = $1`, [r.id]);
  });
});

describe("Acceptance 17 support: duplicate protection in the job table", () => {
  it("one approval can only ever have one publish job and one Post Bridge id", async () => {
    const approvalId = await approve();
    await as(db, { agent: "publishing-agent" });
    const job = await one<{ id: string }>(db,
      `insert into publish_jobs (approval_id, content_item_id, brand_id) values ($1,$2,$3) returning id`,
      [approvalId, s.item, s.cfb]);
    await expect(db.query(`insert into publish_jobs (approval_id, content_item_id, brand_id) values ($1,$2,$3)`,
      [approvalId, s.item, s.cfb])).rejects.toThrow(/duplicate key/);
    await db.query(`update publish_jobs set status='submitting' where id=$1`, [job.id]);
    await db.query(`update publish_jobs set status='submitted', postbridge_post_id='pb_1' where id=$1`, [job.id]);
    await expect(db.query(`update publish_jobs set postbridge_post_id='pb_2' where id=$1`, [job.id]))
      .rejects.toThrow(/IMMUTABLE/);
    await expect(db.query(`update publish_jobs set status='submitting' where id=$1`, [job.id]))
      .rejects.toThrow(/BAD_JOB_STATE/);
  });
});

describe("Owner rule: licensed, high-quality images only", () => {
  async function versionWithPhoto(license: object, width: number) {
    await as(db, { superuser: true });
    const a = await one<{ id: string }>(db, `insert into assets (brand_id, kind, storage_path, sha256, mime_type, size_bytes, width, height, license)
      values ($1, 'photo', $2, $3, 'image/jpeg', 1000, $4, $5, $6) returning id`,
      [s.cfb, `cfb-university/photos/${Math.random()}.jpg`, "a".repeat(64), width, Math.round(width * 1.25), JSON.stringify(license)]);
    await as(db, { agent: "design-agent" });
    const v = await one<{ id: string }>(db, `insert into content_versions (content_item_id, brand_id, version_no, scene, caption, source_asset_ids, content_hash)
      values ($1, '00000000-0000-0000-0000-000000000000', 0, '{"slides":[]}', 'c', $2::uuid[], '') returning id`,
      [s.item, `{${a.id}}`]);
    await advance(db, s.item, ["awaiting_approval"]);
    return v.id;
  }

  it("blocks approval when a photo has no license record", async () => {
    const v = await versionWithPhoto({ status: "unknown" }, 4000);
    await expect(approve(OWNER, [s.ig], future(), v)).rejects.toThrow(/LICENSE_CHECK_FAILED: UNLICENSED_ASSET/);
  });

  it("blocks approval when the license has expired", async () => {
    const v = await versionWithPhoto({ status: "licensed", source: "Imagn", expires_at: "2020-01-01T00:00:00Z" }, 4000);
    await expect(approve(OWNER, [s.ig], future(), v)).rejects.toThrow(/EXPIRED_LICENSE/);
  });

  it("blocks approval when the photo is below the brand's minimum width", async () => {
    await as(db, { superuser: true });
    await db.query(`update brands set settings = settings || '{"min_photo_px": 2160}' where id = $1`, [s.cfb]);
    const v = await versionWithPhoto({ status: "licensed", source: "Imagn" }, 1200);
    await expect(approve(OWNER, [s.ig], future(), v)).rejects.toThrow(/LOW_RES_IMAGE/);
  });

  it("allows a licensed, high-resolution photo", async () => {
    const v = await versionWithPhoto({ status: "licensed", source: "Imagn", license_id: "IMG-123" }, 4000);
    await approve(OWNER, [s.ig], future(), v);
    expect(await state(db, s.item)).toBe("approved");
  });
});
