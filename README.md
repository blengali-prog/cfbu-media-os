# CFB University Media OS

An AI media operating system for CFB University (first) and FB_Universe. It researches, designs, writes and schedules social posts, and **nothing is ever scheduled or published unless a brand owner approved that exact version**. That rule is enforced by the database, not just the UI.

Planning package (PRD, architecture, schema, Post Bridge assessment, costs, roadmap):
https://claude.ai/artifact/V8V7P35VhZEpjh913BoSVe

## Status: Phase 1 done, Phase 2 (Brand DNA) started

| Area | State |
| --- | --- |
| Database schema, row-level security, lifecycle state machine | Done, tested |
| Version-specific approval enforced by triggers | Done, tested |
| Post Bridge adapter (live client + labeled mock) | Done; live client not yet run against a real key |
| Duplicate-safe publishing (timeouts, crashes, retries) | Done, tested against the mock |
| Layered scene renderer (Satori + resvg), deterministic QA checks | Done, tested |
| Durable jobs (Inngest): publish, retry, recovery sweep, status sync | Written; needs Inngest keys to run |
| Model router with budget guard and cost logging | Written; needs Anthropic key |
| Dashboard, sign-in, pause controls | Minimal; Approval Center UI is Phase 4 |
| CFB University Brand DNA v2 (30 references + wordmark; Anton confirmed) | Draft in `src/brands/cfb-university/brand-dna.v2.json` (v1 kept for history); rules load as proposed |
| CFB layouts: cover, story slide, three closer forms, photo strips (1080x1440) | Done; side-by-side checked against published posts |
| CFB post formats: story carousel, news set, single question | `src/brands/cfb-university/formats.ts`; copy limits measured from 8 published sets, all of which pass |
| Licensed, high-resolution images only | Enforced in the database at approval and again before sending (migration 0002) |

`npm test` runs 54 tests: 27 database safety tests against a real Postgres engine (PGlite) running the actual migration, 10 end-to-end publishing tests, and 11 rendering tests.

## What the database guarantees

1. Content versions are immutable. Any change is a new version.
2. The database computes each version's SHA-256 content hash itself.
3. Only a signed-in **owner** can approve, through `approve_version()`. Background agents have no user identity, so they cannot approve.
4. Entering `approved`, `scheduling`, `scheduled`, `publishing` or `published` requires a live approval whose hash matches the item's current version.
5. A new version revokes earlier approvals, pulls the item back to review, and flags any scheduled Post Bridge post for cancellation.
6. Brand pause and global pause block scheduling and job submission.
7. Only transitions listed in `allowed_transitions` are possible, and every move is logged.
8. The audit log and transition log are append-only.

## Duplicate prevention (Post Bridge has no idempotency keys or webhooks)

- One publish job per approval (unique), one Post Bridge post id per job (set once).
- Each caption carries an invisible marker derived from the job's idempotency key.
- After any timeout, and before any retry, the publisher searches recent Post Bridge posts by marker, or by exact caption + accounts + time if the marker was stripped, and adopts an existing post instead of posting again.
- Media bytes are re-hashed and must match the approved version before upload.
- A recovery sweep fails and retries jobs stuck mid-submit; a status sync moves items to `published` when Post Bridge reports `posted`.

## Setup

1. **Supabase** (free to start; Pro before relying on it, since free projects pause after a week idle): create a project, run `supabase/migrations/0001_foundation.sql`, then `supabase/seed.sql`. Create a private storage bucket named `media`. Invite yourself under Authentication, sign in once, then run the owner-membership snippet at the bottom of `seed.sql`.
2. **Inngest**: create an app, copy the event and signing keys.
3. **Vercel**: import the repo, set the variables from `.env.example`. Keep `PUBLISHING_MODE=mock` until the first end-to-end test.
4. **Post Bridge**: add `POST_BRIDGE_API_KEY`, then switch `PUBLISHING_MODE=live`.

Local development:

```bash
npm install
cp .env.example .env.local   # fill in values
npm test                     # no external services needed
npm run render:sample        # writes demo PNGs to out/
npm run dev
```

## Layout

```
supabase/migrations/   schema, triggers, RLS (the source of truth for safety rules)
supabase/tests/        auth stub used only by local tests
src/lib/publishing/    provider interface, Post Bridge client, MOCK, publisher, DB-backed store
src/lib/render/        scene schema, text fitting, renderer, deterministic QA checks
src/lib/ai/router.ts   task -> model routing, budget guard, cost logging, untrusted-data wrapping
src/lib/budget.ts      per-brand daily/monthly caps
src/inngest/           durable background jobs
src/templates/         brand kits and starter templates (CFB University placeholders)
app/                   Next.js dashboard and API routes
tests/                 database, publishing and rendering tests
```

## Still to confirm

- Fonts are final: Anton (all slide text) and Norwester (handle), both SIL OFL.

- Licensed photo provider (Imagn / USA TODAY Sports, Getty, AP, other) for automatic license records.
