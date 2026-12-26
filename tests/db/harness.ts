import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

export const OWNER = "11111111-1111-1111-1111-111111111111";
export const EDITOR = "22222222-2222-2222-2222-222222222222";
export const OUTSIDER = "33333333-3333-3333-3333-333333333333";

let template: Promise<PGlite> | null = null;
let previous: PGlite | null = null;

/**
 * A fresh in-memory Postgres with the real migrations applied. The migrations run once per
 * test file; each test gets its own isolated clone of that untouched database. The previous
 * test's clone is closed first, since each one holds a whole Postgres in memory.
 */
export async function freshDb(): Promise<PGlite> {
  await previous?.close();
  previous = null;
  return (previous = (await (await (template ??= migratedDb())).clone()) as PGlite);
}

export async function migratedDb() {
  const db = new PGlite();
  await db.exec(read("supabase/tests/auth_stub.sql"));
  for (const f of readdirSync(join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(read(`supabase/migrations/${f}`));
  }
  await db.exec(`
    grant usage on schema public to authenticated, service_role;
    grant select, insert, update on all tables in schema public to authenticated, service_role;
    grant usage, select on all sequences in schema public to authenticated, service_role;
    insert into auth.users (id, email) values
      ('${OWNER}', 'owner@example.com'), ('${EDITOR}', 'editor@example.com'), ('${OUTSIDER}', 'x@example.com');
  `);
  return db;
}

/** Act as a signed-in user (RLS applies), as a background agent (service role), or as the migration superuser. */
export async function as(db: PGlite, who: { user?: string; agent?: string; superuser?: boolean }) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who.user ?? ""]);
  await db.query("select set_config('app.actor', $1, false)", [who.agent ?? ""]);
  if (who.user) await db.exec("set role authenticated");
  else if (who.agent) await db.exec("set role service_role");
}

export async function one<T = any>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const r = await db.query<T>(sql, params);
  return r.rows[0];
}

/** Seed two brands, memberships, accounts and one carousel item at awaiting_approval. */
export async function seed(db: PGlite) {
  await as(db, { superuser: true });
  const cfb = await one<{ id: string }>(db,
    `insert into brands (slug, name) values ('cfb-university', 'CFB University') returning id`);
  const fbu = await one<{ id: string }>(db,
    `insert into brands (slug, name) values ('fb-universe', 'FB_Universe') returning id`);
  await db.query(`insert into brand_members (brand_id, user_id, role) values
      ($1, '${OWNER}', 'owner'), ($1, '${EDITOR}', 'editor'), ($2, '${OUTSIDER}', 'owner')`,
    [cfb.id, fbu.id]);
  const ig = await one<{ id: string }>(db,
    `insert into social_accounts (brand_id, postbridge_account_id, platform, username)
     values ($1, 101, 'instagram', 'cfbuniversity') returning id`, [cfb.id]);
  const fbuIg = await one<{ id: string }>(db,
    `insert into social_accounts (brand_id, postbridge_account_id, platform, username)
     values ($1, 202, 'instagram', 'fb_universe') returning id`, [fbu.id]);

  // A background agent produces the content.
  await as(db, { agent: "carousel-agent" });
  const item = await one<{ id: string }>(db,
    `insert into content_items (brand_id, format, title, state)
     values ($1, 'carousel_multi', 'Top 5 rivalry weeks', 'in_production') returning id`, [cfb.id]);
  const v1 = await addVersion(db, item.id, "Week 13 is undefeated");
  await advance(db, item.id, ["quality_review", "awaiting_approval"]);
  await as(db, { superuser: true });
  return { cfb: cfb.id, fbu: fbu.id, ig: ig.id, fbuIg: fbuIg.id, item: item.id, v1 };
}

export async function addVersion(db: PGlite, itemId: string, headline: string, caption = "Which week wins?") {
  const scene = { slides: [{ canvas: { w: 1080, h: 1350 }, layers: [{ id: "headline", type: "text", text: headline }] }] };
  const r = await one<{ id: string }>(db,
    `insert into content_versions (content_item_id, brand_id, version_no, scene, caption, content_hash)
     values ($1, '00000000-0000-0000-0000-000000000000', 0, $2, $3, '') returning id`,
    [itemId, JSON.stringify(scene), caption]);
  return r.id;
}

export async function advance(db: PGlite, itemId: string, states: string[]) {
  for (const s of states) await db.query(`update content_items set state = $1 where id = $2`, [s, itemId]);
}

export async function state(db: PGlite, itemId: string) {
  await as(db, { superuser: true });
  return (await one<{ state: string }>(db, `select state from content_items where id = $1`, [itemId])).state;
}
