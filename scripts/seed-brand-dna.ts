// Loads a Brand DNA profile into the database as a DRAFT version with PROPOSED rules.
// Nothing becomes active until an owner activates it (the database enforces this for learned/reference rules).
// Usage: DATABASE_URL=... npx tsx scripts/seed-brand-dna.ts src/brands/cfb-university/brand-dna.v1.json
import { readFileSync } from "node:fs";
import postgres from "postgres";

const file = process.argv[2];
if (!file || !process.env.DATABASE_URL) throw new Error("usage: DATABASE_URL=... tsx scripts/seed-brand-dna.ts <brand-dna.json>");
const dna = JSON.parse(readFileSync(file, "utf8"));
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });

await sql.begin(async (tx) => {
  await tx`select set_config('app.actor', 'brand-dna-loader', true)`;
  const [brand] = await tx`select id from brands where slug = ${dna.brand}`;
  if (!brand) throw new Error(`brand ${dna.brand} not found; run supabase/seed.sql first`);
  const [v] = await tx`
    insert into brand_dna_versions (brand_id, version_no, profile, status)
    values (${brand.id}, ${dna.version}, ${tx.json(dna)}, 'draft')
    on conflict (brand_id, version_no) do update set profile = excluded.profile
    returning id`;
  for (const r of dna.rules) {
    await tx`
      insert into brand_rules (brand_id, rule, category, kind, origin, status, evidence)
      values (${brand.id}, ${r.rule}, ${r.category}, ${r.kind}, ${r.origin ?? "reference"}, 'proposed',
              ${tx.json([{ dna_version: dna.version, note: r.evidence }])})`;
  }
  console.log(`Brand DNA v${dna.version} loaded as draft (${v.id}); ${dna.rules.length} rules proposed.`);
});
await sql.end();
