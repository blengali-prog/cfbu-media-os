# Engineering Upgrade 001: media intelligence, multi-brand, continuous operation

Branch: `feature/media-intelligence-v1` (from `main` at `d31e01c`). Not merged, no migrations applied to any
live database, publishing stays in mock mode, no paid infrastructure provisioned.

## 1. Architecture and infrastructure inventory (as found, 2026-12-04)

| Component | Found | Where |
| --- | --- | --- |
| App (Next.js 16, dashboard, approval + pause routes) | yes | this repo, `app/` |
| Database schema, RLS, approval triggers (Supabase Postgres) | yes, as migrations | `supabase/migrations/0001-0004` |
| Supabase project | **no project visible** to the connected Supabase account (org "blengali-prog's Org" has 0 projects) | — |
| Supabase player photo library / storage structure | **not found** (no project; no player tables in schema before this branch) | — |
| Player identity / team metadata | team colors only (`src/brands/cfb-university/teams.ts`); no player identities | this repo |
| ESPN photo discovery | **not found** in this repo | — |
| Apify image search | **not found** | — |
| Gemini image/video verification | **not found** | — |
| Video-01 server, rembg | **not found**; no server is connected to this session; rembg not installed in this workspace | — |
| yt-dlp / FFmpeg processing | **not found** in code; FFmpeg exists in this build workspace only | — |
| Post Bridge integration | yes: live client + labeled mock, duplicate-safe publisher | `src/lib/publishing/` |
| Inngest workers | yes: publish-on-approval, retry, recovery sweep (20 min), status sync (hourly) | `src/inngest/functions.ts` |
| Vercel hosting | team "Social Media OS" exists, **0 projects** | — |
| Model router + budget guard + cost ledger | yes | `src/lib/ai/router.ts`, `src/lib/budget.ts` |
| Canva integration (catalog, house designs, build planner) | on local branch `canva-integration` (not pushed) | — |
| Other repositories | `blengali-prog/remix-studio-private` exists (last push 2026-11-22); **this session has no access to it** | — |

Environment variables (names only): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `STORAGE_BUCKET`, `PUBLISHING_MODE`, `POST_BRIDGE_API_KEY`,
`ANTHROPIC_API_KEY`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`. Added here (optional, off until set):
`PIPELINE_ENABLED`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `APIFY_TOKEN`, `APIFY_IMAGE_ACTOR_ID`.

Conclusion: the ESPN/Apify/Gemini/Video-01 services described in the brief are not in any place this session can
see. If they live in `remix-studio-private` or on a server, they need to be connected before they can be reused;
nothing here duplicates them. The new code puts them behind provider interfaces so they plug in, not get rewritten.

## 2. Repository and branch locations

| Service | Repository / branch |
| --- | --- |
| Everything in this report | `blengali-prog/cfbu-media-os` @ `feature/media-intelligence-v1` |
| Daily batch drafts | `cfbu-media-os` @ `main` |
| Canva connector work | `cfbu-media-os` @ `canva-integration` (local, unpushed) |
| Unknown (possibly photo/video services) | `blengali-prog/remix-studio-private` (no access) |

## 3. Existing functionality verified

All 69 pre-existing tests still pass with the new migrations applied (database safety 27, publishing 10,
rendering and pipeline 32), along with `tsc --noEmit` and `next build`.

## 4. Missing functionality identified (still missing after this branch)

- A Supabase project and Vercel project to deploy to.
- The ESPN discovery service and the Video-01 worker (FFmpeg, rembg, yt-dlp, transcription, scoreboard OCR,
  player tracking). This branch adds the decision logic and command builders; the worker that runs them is not here.
- Live implementations for render, QA and submit-for-approval as pipeline stages (the queue only claims kinds that
  have a handler, so unbuilt stages never churn).
- Brand standards for the NFL brand (name, handle, DNA, typography, colors, logos, accounts) and for FB Universe
  (DNA, typography, colors, logos). Both are `setup_required` and the pipeline will not produce for them.

## 5. Files created and modified

Created:
- `supabase/migrations/0005_media_intelligence.sql`, `0006_pipeline_jobs.sql`
- `src/lib/media/`: `types.ts`, `safe-fetch.ts`, `image.ts`, `deduplication.ts`, `licensing.ts`, `scoring.ts`,
  `verification.ts`, `rotation.ts`, `discovery.ts`, `feedback.ts`, `engine.ts`, `providers/index.ts`,
  `video/exact-play.ts`, `video/ffmpeg.ts`, `video/acquisition.ts`
- `src/lib/ops/`: `log.ts`, `queue.ts`, `stories.ts`, `handlers.ts`
- `src/brands/registry.ts`
- `tests/media/`: `fixtures.ts`, `media.test.ts`, `safety.test.ts`, `db.test.ts`
- `docs/ENGINEERING_REPORT_001.md`

Modified: `src/inngest/functions.ts` (adds `pipeline-tick`, off unless `PIPELINE_ENABLED=true`), `src/lib/env.ts`,
`.env.example`, `package.json` / `package-lock.json` (sharp 0.35.6 as a direct dependency; it was already installed via Next).

## 6. Database migrations added (additive; not applied anywhere)

- **0005_media_intelligence**: `teams`, `players`, `player_team_history`; new `assets` columns (provider,
  source_url, attribution, phash, team, season, opponent, game_date, play_id, quality_score, verification_status,
  usage_count, last_used_at); `asset_players`, `asset_verifications` (append-only), `asset_usage` (keeps counters),
  `asset_reviews` (human-only, append-only), `asset_performance`. Guards: only a signed-in owner/editor review sets
  `human_approved`/`human_rejected`; an agent can `auto_approve` only a licensed asset; `license_problems()` now
  also blocks `REJECTED_ASSET`. RLS on every new table. No existing policy or trigger is loosened.
- **0006_pipeline_jobs**: per-brand `daily_draft_target` (10), `max_concurrency` (2), `breaking_news`;
  `pipeline_jobs` + `pipeline_dead_letters`; `enqueue` (idempotent), `claim` (priority order, SKIP LOCKED,
  per-brand concurrency, pause-aware), `finish` (backoff 30s·2^n capped at 1h, dead-letter), stale recovery.
  Queue functions are revoked from signed-in users and granted to the service role only.

## 7. Tests executed (actual results, 2026-12-04)

- `npx vitest run`: **9 files, 124 tests passed** (69 existing + 55 new).
- `npx tsc --noEmit`: passed.
- `npx next build`: passed (7 routes).

Coverage of the brief's list: wrong player, wrong uniform, low resolution (original bytes, either side), duplicate
detection (exact/resized/cropped), cover reuse inside a carousel, missing/expired license and discovery-only
sources, uncertain Gemini output, malformed/truncated files, unsafe URLs (scheme, credentials, ports, internal
names, private IPs, DNS rebinding, redirect hops, size caps, content type), exact-play failure, budget enforcement
before Gemini and Apify calls, concurrent claims and concurrency limits, human-only asset review, rejected asset
blocking approval. Unauthorized publishing, approval invalidation and failed-publishing recovery are covered by the
existing suites (`tests/db/safety.test.ts`, `tests/publishing/publisher.test.ts`), re-run green.

Not tested here: real Gemini, Apify or ESPN calls (no keys, no service), a real FFmpeg render on the video worker.

## 8. Estimated operating costs (estimates; prices to confirm before enabling)

For 30 drafts/day (3 brands × 10):
- Claude (research, copy, fact check) at the router's listed prices: about $0.08–0.15 per draft → $2.50–4.50/day.
- Gemini photo verification: about 10 candidates per draft at an assumed ~$0.002 each → ~$0.60/day.
  Gemini model id and price must be confirmed (`GEMINI_MODEL`).
- Apify: only when library and Imagn come up short; assume ~$0.005 per search → under $1/day.
- Fixed: Supabase Pro ~$25/month, Vercel Pro ~$20/month, Inngest (the 5-minute tick is ~35k steps/month; check
  the plan), video worker hosting (not sized), Imagn subscription (existing).
- Variable total roughly **$100–200/month** plus fixed costs. Brand caps in the database default to $5/day and
  $75/month per brand and stop paid calls when reached.

## 9. Remaining blockers

1. No Supabase or Vercel project visible to the connected accounts.
2. `remix-studio-private` (and any server running Video-01) is not connected to this session.
3. Pushing this branch to GitHub was refused by this session's permission check; the commits are local.
4. NFL and FB Universe brand standards and accounts not supplied.
5. Post Bridge connector currently shows no social accounts (see the workspace issue).

## 10. Owner actions required

1. Decide where production runs: create or connect the Supabase project and the Vercel project (or point to the
   existing ones), then add every repository and server that holds the photo/video services to a session.
2. Allow the push of `feature/media-intelligence-v1`, review it, and decide on merging.
3. Apply 0005 and 0006 to a Supabase **branch** first; production only with your sign-off.
4. Supply the NFL brand (name, handle, DNA, fonts, colors, logos) and FB Universe standards.
5. Provide `GEMINI_API_KEY` / `GEMINI_MODEL` and (optional) `APIFY_TOKEN` / `APIFY_IMAGE_ACTOR_ID` in the hosting
   environment yourself; keep `PUBLISHING_MODE=mock` and `PIPELINE_ENABLED=false` until you approve.
6. Confirm the minimum photo size stays 1080x1080 (unchanged here).

## 11. Commits

See `git log feature/media-intelligence-v1` (listed in the hand-off message). No pull request: push was not permitted.
