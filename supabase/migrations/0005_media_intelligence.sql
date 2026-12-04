-- =====================================================================
-- Media intelligence (Engineering Upgrade 001). ADDITIVE ONLY.
--
--   * teams, players and their team history (identity + historical imagery)
--   * asset metadata: provider, source, attribution, perceptual hash, season,
--     game, play id, quality score, verification status, usage
--   * per-asset verification results, usage history, human reviews, performance
--   * approval gate tightened: a rejected asset can never be approved into a post
--
-- Nothing here loosens 0001-0004. Human-only rules:
--   * an asset reaches 'human_approved' / 'human_rejected' only through
--     asset_reviews, written by a signed-in owner or editor;
--   * an agent can mark an asset 'auto_approved' only when it carries a license.
-- =====================================================================

-- ---------- teams and players ----------------------------------------

create table public.teams (
  id          uuid primary key default gen_random_uuid(),
  league      text not null check (league in ('ncaaf','nfl')),
  slug        text not null check (slug ~ '^[a-z0-9-]+$'),
  name        text not null,
  conference  text,
  colors      jsonb not null default '{}'::jsonb,
  unique (league, slug)
);

create table public.players (
  id               uuid primary key default gen_random_uuid(),
  league           text not null check (league in ('ncaaf','nfl')),
  full_name        text not null,
  aliases          text[] not null default '{}',
  position         text,
  jersey_number    text,
  current_team_id  uuid references public.teams(id) on delete set null,
  external_ids     jsonb not null default '{}'::jsonb,   -- e.g. {"espn": "...", "imagn_keyword": "..."}
  created_at       timestamptz not null default now()
);
create index players_name on public.players (lower(full_name));

create table public.player_team_history (
  player_id     uuid not null references public.players(id) on delete cascade,
  team_id       uuid not null references public.teams(id) on delete cascade,
  season_start  integer not null check (season_start between 1869 and 2100),
  season_end    integer check (season_end is null or season_end >= season_start),
  jersey_number text,
  primary key (player_id, team_id, season_start)
);

-- ---------- asset metadata (additive columns) ------------------------

alter table public.assets
  add column provider             text,
  add column source_url           text,
  add column attribution          text,
  add column phash                text check (phash is null or phash ~ '^[0-9a-f]{16}$'),
  add column team_id              uuid references public.teams(id) on delete set null,
  add column season               integer,
  add column opponent_team_id     uuid references public.teams(id) on delete set null,
  add column game_date            date,
  add column play_id              text,
  add column quality_score        numeric(5,2) check (quality_score is null or quality_score between 0 and 100),
  add column verification_status  text not null default 'unverified'
    check (verification_status in ('unverified','auto_approved','manual_review','rejected','human_approved','human_rejected')),
  add column usage_count          integer not null default 0 check (usage_count >= 0),
  add column last_used_at         timestamptz;

create index assets_phash on public.assets (phash) where phash is not null;
create index assets_sha256 on public.assets (sha256);
create index assets_team_season on public.assets (team_id, season);

comment on column public.assets.license is
  'License evidence: {status: licensed|unknown|denied, source, reference, granted_by, expires_at, evidence_url}';

create table public.asset_players (
  asset_id    uuid not null references public.assets(id) on delete cascade,
  player_id   uuid not null references public.players(id) on delete cascade,
  role        text not null default 'primary' check (role in ('primary','secondary')),
  confidence  numeric(4,3) check (confidence between 0 and 1),
  primary key (asset_id, player_id)
);

create table public.asset_verifications (
  id          uuid primary key default gen_random_uuid(),
  asset_id    uuid not null references public.assets(id) on delete cascade,
  brand_id    uuid not null references public.brands(id) on delete cascade,
  verifier    text not null,                 -- e.g. 'gemini', 'rules'
  model       text,
  result      jsonb not null,                -- structured verification output
  score       numeric(5,2) check (score between 0 and 100),
  tier        text not null check (tier in ('premium','approved','manual_review','rejected')),
  blockers    text[] not null default '{}',
  created_by  text not null default app.actor(),
  created_at  timestamptz not null default now()
);
create index asset_verifications_asset on public.asset_verifications (asset_id, created_at desc);

create table public.asset_usage (
  id                  bigint generated always as identity primary key,
  asset_id            uuid not null references public.assets(id) on delete cascade,
  brand_id            uuid not null references public.brands(id) on delete cascade,
  content_version_id  uuid references public.content_versions(id) on delete set null,
  role                text not null check (role in ('cover','slide','video','background')),
  slot                integer,
  used_at             timestamptz not null default now()
);
create index asset_usage_brand on public.asset_usage (brand_id, used_at desc);

create table public.asset_reviews (
  id           uuid primary key default gen_random_uuid(),
  asset_id     uuid not null references public.assets(id) on delete cascade,
  brand_id     uuid not null references public.brands(id) on delete cascade,
  decision     text not null check (decision in ('approve','reject')),
  reason       text,
  reviewer     uuid not null references auth.users(id),
  reviewed_at  timestamptz not null default now()
);

create table public.asset_performance (
  id               bigint generated always as identity primary key,
  asset_id         uuid not null references public.assets(id) on delete cascade,
  brand_id         uuid not null references public.brands(id) on delete cascade,
  content_item_id  uuid references public.content_items(id) on delete set null,
  platform         text not null,
  metrics          jsonb not null,           -- {impressions, reach, likes, comments, shares, saves}
  captured_at      timestamptz not null default now()
);

-- ---------- guards ----------------------------------------------------

-- Only a human review may set human_* statuses; an agent may auto-approve only a licensed asset.
create or replace function app.guard_asset_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.verification_status is not distinct from old.verification_status
     and new.license is not distinct from old.license then
    return new;
  end if;
  if new.verification_status in ('human_approved','human_rejected')
     and (tg_op = 'INSERT' or new.verification_status is distinct from old.verification_status)
     and (coalesce(current_setting('app.asset_review_in_progress', true), '') <> 'on'
          or auth.uid() is null or not app.has_role(new.brand_id, array['owner','editor'])) then
    raise exception 'HUMAN_ONLY: human_approved / human_rejected are set by an asset review';
  end if;
  if new.verification_status = 'auto_approved'
     and (coalesce(new.license->>'status','') <> 'licensed' or nullif(new.license->>'source','') is null) then
    raise exception 'LICENSE_REQUIRED: an asset cannot be auto-approved without license evidence';
  end if;
  return new;
end $$;

create trigger assets_guard_status before insert or update on public.assets
  for each row execute function app.guard_asset_status();

-- A review must come from a signed-in owner or editor of the asset's brand; it then sets the status.
create or replace function app.guard_asset_review() returns trigger
language plpgsql security definer set search_path = public as $$
declare a public.assets;
begin
  if auth.uid() is null or new.reviewer is distinct from auth.uid() then
    raise exception 'HUMAN_ONLY: asset reviews must be made by the signed-in user';
  end if;
  select * into a from public.assets where id = new.asset_id;
  if a.id is null then raise exception 'MISSING_ASSET'; end if;
  new.brand_id := a.brand_id;
  if not app.has_role(a.brand_id, array['owner','editor']) then
    raise exception 'FORBIDDEN: only a brand owner or editor can review assets';
  end if;
  return new;
end $$;

create or replace function app.after_asset_review() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.asset_review_in_progress', 'on', true);
  update public.assets
     set verification_status = case new.decision when 'approve' then 'human_approved' else 'human_rejected' end
   where id = new.asset_id;
  perform set_config('app.asset_review_in_progress', '', true);
  perform app.audit('asset_' || new.decision, 'asset', new.asset_id::text, jsonb_build_object('reason', new.reason));
  return new;
end $$;

create trigger asset_reviews_guard before insert on public.asset_reviews
  for each row execute function app.guard_asset_review();
create trigger asset_reviews_after after insert on public.asset_reviews
  for each row execute function app.after_asset_review();
create trigger asset_reviews_append_only before update or delete on public.asset_reviews
  for each row execute function app.forbid_change();
create trigger asset_verifications_append_only before update or delete on public.asset_verifications
  for each row execute function app.forbid_change();

-- Usage rows keep the asset's usage counters current.
create or replace function app.after_asset_usage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.assets set usage_count = usage_count + 1,
                           last_used_at = greatest(coalesce(last_used_at, new.used_at), new.used_at)
   where id = new.asset_id;
  return new;
end $$;
create trigger asset_usage_after after insert on public.asset_usage
  for each row execute function app.after_asset_usage();

-- ---------- approval gate: rejected assets can never ship ------------
-- Same as 0004, plus REJECTED_ASSET.

create or replace function app.license_problems(p_version uuid) returns text[]
language sql stable security definer set search_path = public as $$
  with v as (select * from public.content_versions where id = p_version),
       b as (select coalesce((settings->>'min_photo_px')::int, 1080) as min_px
               from public.brands where id = (select brand_id from v)),
       ids as (select unnest(v.source_asset_ids) as id from v)
  select coalesce(array_agg(problem order by problem), '{}') from (
    select 'MISSING_ASSET:' || ids.id as problem
      from ids left join public.assets a on a.id = ids.id where a.id is null
    union all
    select 'WRONG_BRAND:' || a.id from ids join public.assets a on a.id = ids.id, v
     where a.brand_id <> v.brand_id
    union all
    select 'UNLICENSED_ASSET:' || a.id from ids join public.assets a on a.id = ids.id
     where a.kind in ('photo','generated_image','video','audio','reference','other')
       and (coalesce(a.license->>'status','') <> 'licensed' or nullif(a.license->>'source','') is null)
    union all
    select 'EXPIRED_LICENSE:' || a.id from ids join public.assets a on a.id = ids.id
     where (a.license->>'expires_at') is not null and (a.license->>'expires_at')::timestamptz < now()
    union all
    select 'LOW_RES_IMAGE:' || a.id from ids join public.assets a on a.id = ids.id, b
     where a.kind = 'photo' and least(coalesce(a.width, 0), coalesce(a.height, 0)) < b.min_px
    union all
    select 'REJECTED_ASSET:' || a.id from ids join public.assets a on a.id = ids.id
     where a.verification_status in ('rejected','human_rejected')
  ) p
$$;

-- ---------- row-level security ---------------------------------------

alter table public.teams               enable row level security;
alter table public.players             enable row level security;
alter table public.player_team_history enable row level security;
alter table public.asset_players       enable row level security;
alter table public.asset_verifications enable row level security;
alter table public.asset_usage         enable row level security;
alter table public.asset_reviews       enable row level security;
alter table public.asset_performance   enable row level security;

-- Reference data: any signed-in user reads; only the service role (workers) writes.
create policy teams_read   on public.teams               for select using (auth.uid() is not null);
create policy players_read on public.players             for select using (auth.uid() is not null);
create policy pth_read     on public.player_team_history for select using (auth.uid() is not null);

create policy asset_players_read on public.asset_players for select
  using (exists (select 1 from public.assets a where a.id = asset_id and app.is_member(a.brand_id)));
create policy asset_verifications_read on public.asset_verifications for select using (app.is_member(brand_id));
create policy asset_usage_read         on public.asset_usage         for select using (app.is_member(brand_id));
create policy asset_performance_read   on public.asset_performance   for select using (app.is_member(brand_id));
create policy asset_reviews_read       on public.asset_reviews       for select using (app.is_member(brand_id));
create policy asset_reviews_insert     on public.asset_reviews       for insert
  with check (app.has_role(brand_id, array['owner','editor']) and reviewer = auth.uid());

grant execute on all functions in schema app to authenticated, service_role;
