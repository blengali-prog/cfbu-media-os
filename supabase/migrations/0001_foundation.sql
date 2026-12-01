-- =====================================================================
-- CFB University Media OS — Phase 1 foundation schema
--
-- Safety rules enforced HERE, in the database, not in app code or prompts:
--   1. content_versions are immutable (no UPDATE / DELETE).
--   2. The content hash of a version is computed by the database.
--   3. Only a signed-in brand OWNER can approve, and only via approve_version().
--      Agents run with the service role (no user id) and therefore can never approve.
--   4. Entering approved / scheduling / scheduled / publishing / published requires a
--      live approval whose hash matches the item's CURRENT version.
--   5. A new version revokes every earlier approval and pulls the item back to review.
--   6. Scheduling / publishing is refused while the brand or the whole system is paused.
--   7. Every lifecycle move must be in allowed_transitions and is logged.
--   8. audit_log is append-only.
-- =====================================================================

-- ---------- helpers ---------------------------------------------------

create schema if not exists app;

-- Who is acting: the signed-in user, or a named agent set by server code.
create or replace function app.actor() returns text
language sql stable as $$
  select coalesce(
    auth.uid()::text,
    nullif(current_setting('app.actor', true), ''),
    'system'
  )
$$;

create or replace function app.sha256_text(t text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(t, 'UTF8')), 'hex')
$$;

-- ---------- brands and membership ------------------------------------

create table public.brands (
  id                    uuid primary key default gen_random_uuid(),
  slug                  text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name                  text not null,
  description           text,
  settings              jsonb not null default '{}'::jsonb,
  paused                boolean not null default false,
  daily_budget_cents    integer not null default 500   check (daily_budget_cents >= 0),
  monthly_budget_cents  integer not null default 7500  check (monthly_budget_cents >= 0),
  created_at            timestamptz not null default now()
);

create table public.brand_members (
  brand_id   uuid not null references public.brands(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       text not null check (role in ('owner','editor','designer','viewer')),
  created_at timestamptz not null default now(),
  primary key (brand_id, user_id)
);

create or replace function app.is_member(p_brand uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.brand_members
                 where brand_id = p_brand and user_id = auth.uid())
$$;

create or replace function app.has_role(p_brand uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.brand_members
                 where brand_id = p_brand and user_id = auth.uid() and role = any(p_roles))
$$;

create table public.system_controls (
  id                      smallint primary key default 1 check (id = 1),
  global_publish_paused   boolean not null default false,
  updated_at              timestamptz not null default now()
);
insert into public.system_controls (id) values (1);

-- ---------- brand intelligence ---------------------------------------

create table public.brand_dna_versions (
  id              uuid primary key default gen_random_uuid(),
  brand_id        uuid not null references public.brands(id) on delete cascade,
  version_no      integer not null,
  parent_id       uuid references public.brand_dna_versions(id),
  profile         jsonb not null,
  status          text not null default 'draft' check (status in ('draft','active','retired')),
  approved_by     uuid references auth.users(id),
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  unique (brand_id, version_no)
);
-- At most one active DNA version per brand.
create unique index brand_dna_one_active on public.brand_dna_versions(brand_id) where status = 'active';

create table public.assets (
  id              uuid primary key default gen_random_uuid(),
  brand_id        uuid not null references public.brands(id) on delete cascade,
  kind            text not null check (kind in ('logo','font','photo','generated_image','rendered','reference','video','audio','other')),
  storage_path    text not null,
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  mime_type       text not null,
  size_bytes      bigint not null check (size_bytes > 0),
  width           integer,
  height          integer,
  ai_generated    boolean not null default false,
  license         jsonb not null default '{"status":"unknown"}'::jsonb,
  provenance      jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  unique (brand_id, storage_path)
);

create table public.brand_references (
  id               uuid primary key default gen_random_uuid(),
  brand_id         uuid not null references public.brands(id) on delete cascade,
  asset_id         uuid references public.assets(id) on delete set null,
  source_url       text,
  intent           text not null default 'emulate' check (intent in ('emulate','avoid')),
  influence_scope  text not null default 'brand' check (influence_scope in ('post','format','brand')),
  format           text,
  analysis         jsonb,
  created_at       timestamptz not null default now(),
  check (asset_id is not null or source_url is not null)
);

create table public.brand_rules (
  id           uuid primary key default gen_random_uuid(),
  brand_id     uuid not null references public.brands(id) on delete cascade,
  rule         text not null,
  category     text not null,
  kind         text not null check (kind in ('permanent','flexible','experimental','one_off')),
  scope        text not null default 'brand' check (scope in ('brand','format','post')),
  format       text,
  origin       text not null default 'manual' check (origin in ('manual','learned','reference')),
  status       text not null default 'proposed' check (status in ('proposed','active','retired','rejected')),
  evidence     jsonb not null default '[]'::jsonb,
  decided_by   uuid references auth.users(id),
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);

-- A learned rule can never become active without a human decision.
create or replace function app.guard_rule_activation() returns trigger
language plpgsql as $$
begin
  if new.status = 'active' and new.origin <> 'manual'
     and (tg_op = 'INSERT' or old.status <> 'active') then
    if auth.uid() is null or not app.has_role(new.brand_id, array['owner','editor']) then
      raise exception 'RULE_NEEDS_HUMAN: learned or reference rules are activated only by a brand owner or editor';
    end if;
    new.decided_by := auth.uid();
    new.decided_at := now();
  end if;
  return new;
end $$;
create trigger brand_rules_guard before insert or update on public.brand_rules
  for each row execute function app.guard_rule_activation();

-- ---------- research --------------------------------------------------

create table public.sources (
  id           uuid primary key default gen_random_uuid(),
  brand_id     uuid not null references public.brands(id) on delete cascade,
  kind         text not null check (kind in ('rss','reddit','website','search','api')),
  url          text not null,
  label        text,
  trust_score  numeric(3,2) not null default 0.50 check (trust_score between 0 and 1),
  enabled      boolean not null default true,
  unique (brand_id, url)
);

create table public.stories (
  id                  uuid primary key default gen_random_uuid(),
  brand_id            uuid not null references public.brands(id) on delete cascade,
  cluster_key         text not null,
  title               text not null,
  summary             text,
  opportunity_score   numeric(5,2),
  score_breakdown     jsonb,
  relevant_until      timestamptz,
  first_seen_at       timestamptz not null default now(),
  last_seen_at        timestamptz not null default now(),
  unique (brand_id, cluster_key)
);

create table public.story_items (
  id            uuid primary key default gen_random_uuid(),
  story_id      uuid not null references public.stories(id) on delete cascade,
  source_id     uuid references public.sources(id) on delete set null,
  url           text not null,
  title         text,
  published_at  timestamptz,
  raw           jsonb,
  unique (story_id, url)
);

create table public.research_briefs (
  id          uuid primary key default gen_random_uuid(),
  story_id    uuid not null references public.stories(id) on delete cascade,
  claims      jsonb not null default '[]'::jsonb,  -- [{claim, status: verified|unverified|disputed, sources:[url]}]
  summary     text,
  created_by  text not null default app.actor(),
  created_at  timestamptz not null default now()
);

-- ---------- content lifecycle ----------------------------------------

create table public.lifecycle_states (
  state     text primary key,
  terminal  boolean not null default false,
  gated     boolean not null default false,   -- requires a matching live approval
  sends     boolean not null default false    -- refused while brand/system paused
);
insert into public.lifecycle_states (state, terminal, gated, sends) values
  ('discovered',false,false,false), ('researched',false,false,false), ('verified',false,false,false),
  ('strategized',false,false,false), ('creative_direction',false,false,false), ('in_production',false,false,false),
  ('quality_review',false,false,false), ('revision_required',false,false,false), ('awaiting_approval',false,false,false),
  ('approved',false,true,false), ('scheduling',false,true,true), ('scheduled',false,true,false),
  ('publishing',false,true,true), ('published',false,true,false), ('analytics_collection',false,false,false),
  ('learning_complete',true,false,false), ('rejected',true,false,false), ('expired',true,false,false),
  ('cancelled',true,false,false), ('failed',false,false,false), ('archived',true,false,false);

create table public.allowed_transitions (
  from_state text not null references public.lifecycle_states(state),
  to_state   text not null references public.lifecycle_states(state),
  primary key (from_state, to_state)
);
insert into public.allowed_transitions (from_state, to_state) values
  ('discovered','researched'), ('researched','verified'), ('verified','strategized'),
  ('strategized','creative_direction'), ('creative_direction','in_production'),
  ('in_production','quality_review'),
  ('quality_review','revision_required'), ('quality_review','awaiting_approval'),
  ('revision_required','in_production'), ('revision_required','awaiting_approval'),
  ('awaiting_approval','approved'), ('awaiting_approval','revision_required'),
  ('approved','scheduling'), ('approved','quality_review'), ('approved','awaiting_approval'),
  ('scheduling','scheduled'), ('scheduling','failed'), ('scheduling','quality_review'),
  ('scheduled','publishing'), ('scheduled','published'), ('scheduled','quality_review'), ('scheduled','failed'),
  ('publishing','published'), ('publishing','failed'),
  ('published','analytics_collection'), ('analytics_collection','learning_complete'),
  ('failed','scheduling'), ('failed','quality_review');
-- Exits: any non-terminal state may be rejected, expired, cancelled; anything may be archived.
insert into public.allowed_transitions (from_state, to_state)
  select s.state, x.to_state
  from public.lifecycle_states s
  cross join (values ('rejected'),('expired'),('cancelled')) as x(to_state)
  where not s.terminal and s.state not in ('publishing','published','analytics_collection')
  on conflict do nothing;
insert into public.allowed_transitions (from_state, to_state)
  select state, 'archived' from public.lifecycle_states where state <> 'archived'
  on conflict do nothing;

create table public.content_items (
  id                  uuid primary key default gen_random_uuid(),
  brand_id            uuid not null references public.brands(id) on delete cascade,
  story_id            uuid references public.stories(id) on delete set null,
  format              text not null check (format in ('single_image','carousel_2','carousel_multi','reel')),
  title               text not null,
  state               text not null default 'discovered' references public.lifecycle_states(state),
  current_version_id  uuid,
  priority            text not null default 'editorial'
                        check (priority in ('breaking','trending','editorial','evergreen','sponsored','experimental')),
  expires_at          timestamptz,
  created_by          text not null default app.actor(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table public.content_versions (
  id                     uuid primary key default gen_random_uuid(),
  content_item_id        uuid not null references public.content_items(id) on delete cascade,
  brand_id               uuid not null references public.brands(id) on delete cascade,
  version_no             integer not null,
  scene                  jsonb not null,               -- { slides: [ {canvas, layers:[...]} ] }
  caption                text not null default '',
  platform_captions      jsonb not null default '{}'::jsonb,
  rendered_asset_ids     uuid[] not null default '{}',
  rendered_asset_hashes  jsonb not null default '[]'::jsonb, -- sha256 per slide, in order
  brand_dna_version_id   uuid references public.brand_dna_versions(id),
  qa_report              jsonb,
  change_note            text,
  content_hash           text not null,                -- computed by trigger, never trusted from client
  created_by             text not null default app.actor(),
  created_at             timestamptz not null default now(),
  unique (content_item_id, version_no)
);

alter table public.content_items
  add constraint content_items_current_version_fk
  foreign key (current_version_id) references public.content_versions(id) deferrable initially deferred;

create or replace function app.version_hash(v public.content_versions) returns text
language sql immutable as $$
  select app.sha256_text(jsonb_build_object(
    'scene', v.scene,
    'caption', v.caption,
    'platform_captions', v.platform_captions,
    'rendered_asset_hashes', v.rendered_asset_hashes
  )::text)
$$;

create table public.social_accounts (
  id                       uuid primary key default gen_random_uuid(),
  brand_id                 uuid not null references public.brands(id) on delete cascade,
  postbridge_account_id    bigint not null unique,
  platform                 text not null,
  username                 text not null,
  needs_reconnect          boolean not null default false,
  synced_at                timestamptz not null default now()
);

create table public.approvals (
  id                       uuid primary key default gen_random_uuid(),
  content_version_id       uuid not null references public.content_versions(id) on delete cascade,
  content_item_id          uuid not null references public.content_items(id) on delete cascade,
  brand_id                 uuid not null references public.brands(id) on delete cascade,
  content_hash             text not null,
  destination_account_ids  uuid[] not null check (cardinality(destination_account_ids) > 0),
  scheduled_at             timestamptz,           -- null = publish immediately
  platform_config          jsonb not null default '{}'::jsonb,
  params_hash              text not null,
  approved_by              uuid not null references auth.users(id),
  approved_at              timestamptz not null default now(),
  revoked_at               timestamptz,
  revoked_reason           text
);
create unique index approvals_one_live_per_item on public.approvals(content_item_id) where revoked_at is null;

create or replace function app.params_hash(p_accounts uuid[], p_at timestamptz, p_cfg jsonb) returns text
language sql immutable as $$
  select app.sha256_text(jsonb_build_object(
    'accounts', (select coalesce(jsonb_agg(a order by a), '[]'::jsonb) from unnest(p_accounts) a),
    'scheduled_at', case when p_at is null then null
                         else to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end,
    'platform_config', coalesce(p_cfg, '{}'::jsonb)
  )::text)
$$;

create table public.publish_jobs (
  id                    uuid primary key default gen_random_uuid(),
  approval_id           uuid not null unique references public.approvals(id),
  content_item_id       uuid not null references public.content_items(id) on delete cascade,
  brand_id              uuid not null references public.brands(id) on delete cascade,
  idempotency_key       text not null unique default replace(gen_random_uuid()::text, '-', ''),
  status                text not null default 'pending'
                          check (status in ('pending','submitting','submitted','confirmed','failed',
                                            'cancel_requested','cancelled')),
  postbridge_post_id    text unique,
  postbridge_status     text,
  attempts              integer not null default 0,
  submit_started_at     timestamptz,
  last_error            text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create table public.state_transitions (
  id               bigint generated always as identity primary key,
  content_item_id  uuid not null references public.content_items(id) on delete cascade,
  from_state       text not null,
  to_state         text not null,
  actor            text not null,
  reason           text,
  at               timestamptz not null default now()
);

-- ---------- learning, cost, audit ------------------------------------

create table public.feedback_events (
  id                   uuid primary key default gen_random_uuid(),
  brand_id             uuid not null references public.brands(id) on delete cascade,
  content_version_id   uuid references public.content_versions(id) on delete set null,
  kind                 text not null check (kind in ('approve','reject','revision_request','manual_edit','caption_edit')),
  instruction          text,
  diff                 jsonb,
  category             text,
  actor                text not null default app.actor(),
  created_at           timestamptz not null default now()
);

create table public.agent_runs (
  id                bigint generated always as identity primary key,
  brand_id          uuid references public.brands(id) on delete cascade,
  content_item_id   uuid references public.content_items(id) on delete set null,
  agent             text not null,
  provider          text,
  model             text,
  prompt_version    text,
  input_tokens      integer not null default 0,
  output_tokens     integer not null default 0,
  cost_micros       bigint not null default 0,   -- millionths of a dollar
  duration_ms       integer,
  outcome           text not null default 'ok',
  created_at        timestamptz not null default now()
);

create table public.cost_ledger (
  id            bigint generated always as identity primary key,
  brand_id      uuid not null references public.brands(id) on delete cascade,
  category      text not null check (category in ('llm','image','video','search','render','storage','other')),
  amount_micros bigint not null check (amount_micros >= 0),
  agent_run_id  bigint references public.agent_runs(id),
  note          text,
  at            timestamptz not null default now()
);

create table public.audit_log (
  id         bigint generated always as identity primary key,
  actor      text not null,
  action     text not null,
  entity     text not null,
  entity_id  text,
  detail     jsonb,
  at         timestamptz not null default now()
);

create or replace function app.audit(p_action text, p_entity text, p_id text, p_detail jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.audit_log (actor, action, entity, entity_id, detail)
  values (app.actor(), p_action, p_entity, p_id, p_detail)
$$;

create or replace function app.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'IMMUTABLE: % rows cannot be %d', tg_table_name, lower(tg_op);
end $$;

create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function app.forbid_change();
create trigger state_transitions_append_only before update or delete on public.state_transitions
  for each row execute function app.forbid_change();

-- =====================================================================
-- Enforcement triggers
-- =====================================================================

-- Is the item's CURRENT version covered by a live, hash-matching approval?
create or replace function app.has_valid_approval(p_item uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.content_items i
    join public.content_versions v on v.id = i.current_version_id
    join public.approvals a        on a.content_version_id = v.id
    where i.id = p_item
      and a.revoked_at is null
      and a.content_hash = v.content_hash
      and a.content_hash = app.version_hash(v)          -- re-derived, not just stored
      and a.params_hash  = app.params_hash(a.destination_account_ids, a.scheduled_at, a.platform_config)
  )
$$;

create or replace function app.is_paused(p_brand uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (select global_publish_paused from public.system_controls where id = 1)
      or (select paused from public.brands where id = p_brand)
$$;

-- content_versions: number it, hash it, refuse after publication, take over as current,
-- revoke older approvals, pull approved/scheduled items back to review.
create or replace function app.before_version_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_item public.content_items;
begin
  select * into v_item from public.content_items where id = new.content_item_id for update;
  if v_item.id is null then
    raise exception 'NO_ITEM: content item % not found', new.content_item_id;
  end if;
  if v_item.state in ('publishing','published','analytics_collection','learning_complete','archived') then
    raise exception 'LOCKED: item is % and can no longer change', v_item.state;
  end if;
  new.brand_id   := v_item.brand_id;
  new.version_no := coalesce((select max(version_no) from public.content_versions
                              where content_item_id = new.content_item_id), 0) + 1;
  new.content_hash := app.version_hash(new);
  return new;
end $$;

create or replace function app.after_version_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_state text;
begin
  update public.approvals
     set revoked_at = now(), revoked_reason = 'superseded by version ' || new.version_no
   where content_item_id = new.content_item_id and revoked_at is null;

  update public.publish_jobs
     set status = 'cancel_requested', updated_at = now()
   where content_item_id = new.content_item_id and status in ('pending','submitted');

  select state into v_state from public.content_items where id = new.content_item_id;

  update public.content_items
     set current_version_id = new.id,
         state = case when v_state in ('approved','scheduling','scheduled','failed')
                      then 'quality_review' else state end,
         updated_at = now()
   where id = new.content_item_id;

  perform app.audit('version_created', 'content_version', new.id::text,
                    jsonb_build_object('item', new.content_item_id, 'version_no', new.version_no,
                                       'hash', new.content_hash, 'previous_state', v_state));
  return new;
end $$;

create trigger content_versions_before_insert before insert on public.content_versions
  for each row execute function app.before_version_insert();
create trigger content_versions_after_insert after insert on public.content_versions
  for each row execute function app.after_version_insert();
create trigger content_versions_immutable before update or delete on public.content_versions
  for each row execute function app.forbid_change();

-- content_items: validate every state move; gate the publishing states.
create or replace function app.guard_item_update() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_gated boolean; v_sends boolean;
begin
  if new.brand_id <> old.brand_id then
    raise exception 'BRAND_LOCKED: a content item cannot move between brands';
  end if;

  if new.current_version_id is distinct from old.current_version_id then
    -- only the version trigger may move the pointer, and only to a version of this item
    if not exists (select 1 from public.content_versions
                   where id = new.current_version_id and content_item_id = new.id
                     and version_no = (select max(version_no) from public.content_versions
                                       where content_item_id = new.id)) then
      raise exception 'VERSION_POINTER: current version must be this item''s newest version';
    end if;
  end if;

  if new.state is distinct from old.state then
    if not exists (select 1 from public.allowed_transitions
                   where from_state = old.state and to_state = new.state) then
      raise exception 'BAD_TRANSITION: % -> % is not allowed', old.state, new.state;
    end if;

    select gated, sends into v_gated, v_sends from public.lifecycle_states where state = new.state;

    if v_gated and not app.has_valid_approval(new.id) then
      raise exception 'NOT_APPROVED: % requires a live approval of the current version', new.state;
    end if;
    if v_sends and app.is_paused(new.brand_id) then
      raise exception 'PAUSED: publishing is paused for this brand or system-wide';
    end if;
  end if;

  new.updated_at := now();
  return new;
end $$;

create or replace function app.log_item_transition() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.state is distinct from old.state then
    insert into public.state_transitions (content_item_id, from_state, to_state, actor, reason)
    values (new.id, old.state, new.state, app.actor(), nullif(current_setting('app.reason', true), ''));
  end if;
  return new;
end $$;

create or replace function app.guard_item_insert() returns trigger
language plpgsql as $$
begin
  if new.state <> 'discovered' and new.state <> 'in_production' then
    raise exception 'BAD_START: new items start as discovered or in_production';
  end if;
  if new.current_version_id is not null then
    raise exception 'VERSION_POINTER: set by the version trigger only';
  end if;
  return new;
end $$;

create trigger content_items_guard_insert before insert on public.content_items
  for each row execute function app.guard_item_insert();
create trigger content_items_guard_update before update on public.content_items
  for each row execute function app.guard_item_update();
create trigger content_items_log after update on public.content_items
  for each row execute function app.log_item_transition();

-- approvals: only via approve_version(); immutable except revocation.
create or replace function app.guard_approval_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v public.content_versions; i public.content_items;
begin
  if auth.uid() is null or new.approved_by is distinct from auth.uid() then
    raise exception 'HUMAN_ONLY: approvals must be made by the signed-in user';
  end if;
  select * into v from public.content_versions where id = new.content_version_id;
  select * into i from public.content_items where id = v.content_item_id;
  if not app.has_role(i.brand_id, array['owner']) then
    raise exception 'FORBIDDEN: only a brand owner can approve';
  end if;
  if i.current_version_id <> v.id then
    raise exception 'STALE_VERSION: only the current version can be approved';
  end if;
  if i.state <> 'awaiting_approval' then
    raise exception 'NOT_READY: item is %, not awaiting_approval', i.state;
  end if;
  if exists (select 1 from unnest(new.destination_account_ids) acc
             where not exists (select 1 from public.social_accounts s
                               where s.id = acc and s.brand_id = i.brand_id)) then
    raise exception 'WRONG_ACCOUNT: every destination must belong to this brand';
  end if;
  if new.scheduled_at is not null and new.scheduled_at < now() - interval '1 minute' then
    raise exception 'PAST_SCHEDULE: scheduled time is in the past';
  end if;
  new.content_item_id := i.id;
  new.brand_id        := i.brand_id;
  new.content_hash    := app.version_hash(v);
  new.params_hash     := app.params_hash(new.destination_account_ids, new.scheduled_at, new.platform_config);
  new.approved_at     := now();
  new.revoked_at      := null;
  new.revoked_reason  := null;
  return new;
end $$;

create or replace function app.guard_approval_update() returns trigger
language plpgsql as $$
begin
  if old.revoked_at is not null then
    raise exception 'IMMUTABLE: a revoked approval cannot change';
  end if;
  if (new.content_version_id, new.content_item_id, new.brand_id, new.content_hash,
      new.destination_account_ids, new.scheduled_at, new.platform_config, new.params_hash,
      new.approved_by, new.approved_at)
     is distinct from
     (old.content_version_id, old.content_item_id, old.brand_id, old.content_hash,
      old.destination_account_ids, old.scheduled_at, old.platform_config, old.params_hash,
      old.approved_by, old.approved_at) then
    raise exception 'IMMUTABLE: approvals can only be revoked, never edited';
  end if;
  if new.revoked_at is null then
    raise exception 'IMMUTABLE: approvals can only be revoked';
  end if;
  return new;
end $$;

create or replace function app.after_approval_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update public.content_items set state = 'approved' where id = new.content_item_id;
    perform app.audit('approved', 'content_version', new.content_version_id::text,
      jsonb_build_object('approval', new.id, 'hash', new.content_hash,
                         'accounts', new.destination_account_ids, 'scheduled_at', new.scheduled_at));
  elsif new.revoked_at is not null and old.revoked_at is null then
    update public.publish_jobs set status = 'cancel_requested', updated_at = now()
     where approval_id = new.id and status in ('pending','submitted');
    perform app.audit('approval_revoked', 'approval', new.id::text,
      jsonb_build_object('reason', new.revoked_reason));
  end if;
  return new;
end $$;

create trigger approvals_guard_insert before insert on public.approvals
  for each row execute function app.guard_approval_insert();
create trigger approvals_guard_update before update on public.approvals
  for each row execute function app.guard_approval_update();
create trigger approvals_forbid_delete before delete on public.approvals
  for each row execute function app.forbid_change();
create trigger approvals_after after insert or update on public.approvals
  for each row execute function app.after_approval_change();

-- The one sanctioned way for a human to approve.
create or replace function public.approve_version(
  p_version_id uuid,
  p_account_ids uuid[],
  p_scheduled_at timestamptz default null,
  p_platform_config jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.approvals (content_version_id, content_item_id, brand_id, content_hash,
                                destination_account_ids, scheduled_at, platform_config,
                                params_hash, approved_by)
  values (p_version_id, '00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', '',
          p_account_ids, p_scheduled_at, coalesce(p_platform_config, '{}'::jsonb), '', auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- Revoke (for example to change accounts or time). Owner or editor may revoke.
create or replace function public.revoke_approval(p_approval_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_item uuid; v_brand uuid;
begin
  select content_item_id, brand_id into v_item, v_brand from public.approvals where id = p_approval_id;
  if auth.uid() is not null and not app.has_role(v_brand, array['owner','editor']) then
    raise exception 'FORBIDDEN: only an owner or editor can revoke';
  end if;
  update public.approvals set revoked_at = now(), revoked_reason = coalesce(p_reason, 'revoked')
   where id = p_approval_id and revoked_at is null;
  update public.content_items set state = 'awaiting_approval'
   where id = v_item and state = 'approved';
end $$;

-- publish_jobs: may only exist for, and only be submitted under, a valid approval.
create or replace function app.guard_publish_job() returns trigger
language plpgsql security definer set search_path = public as $$
declare a public.approvals;
begin
  select * into a from public.approvals where id = new.approval_id;
  if tg_op = 'INSERT' then
    if a.revoked_at is not null then
      raise exception 'NOT_APPROVED: approval is revoked';
    end if;
    new.content_item_id := a.content_item_id;
    new.brand_id := a.brand_id;
  else
    if (new.approval_id, new.content_item_id, new.brand_id, new.idempotency_key)
       is distinct from (old.approval_id, old.content_item_id, old.brand_id, old.idempotency_key) then
      raise exception 'IMMUTABLE: job identity cannot change';
    end if;
    if old.postbridge_post_id is not null and new.postbridge_post_id is distinct from old.postbridge_post_id then
      raise exception 'IMMUTABLE: the Post Bridge post id of a job is set once';
    end if;
  end if;

  if new.status = 'submitting' and (tg_op = 'INSERT' or old.status <> 'submitting') then
    if a.revoked_at is not null or not app.has_valid_approval(a.content_item_id) then
      raise exception 'NOT_APPROVED: approval no longer matches the current version';
    end if;
    if app.is_paused(a.brand_id) then
      raise exception 'PAUSED: publishing is paused for this brand or system-wide';
    end if;
    if tg_op = 'UPDATE' and old.status not in ('pending','failed') then
      raise exception 'BAD_JOB_STATE: cannot submit from %', old.status;
    end if;
    new.attempts := coalesce(old.attempts, 0) + 1;
    new.submit_started_at := now();
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger publish_jobs_guard before insert or update on public.publish_jobs
  for each row execute function app.guard_publish_job();
create trigger publish_jobs_forbid_delete before delete on public.publish_jobs
  for each row execute function app.forbid_change();

-- Pauses are audited.
create or replace function app.audit_brand_pause() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.paused is distinct from old.paused then
    perform app.audit(case when new.paused then 'brand_paused' else 'brand_resumed' end, 'brand', new.id::text, null);
  end if;
  return new;
end $$;
create or replace function app.audit_system_pause() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.global_publish_paused is distinct from old.global_publish_paused then
    perform app.audit(case when new.global_publish_paused then 'system_paused' else 'system_resumed' end, 'system', '1', null);
  end if;
  return new;
end $$;
create trigger brands_audit_pause after update on public.brands
  for each row execute function app.audit_brand_pause();
create trigger system_audit_pause after update on public.system_controls
  for each row execute function app.audit_system_pause();

-- Spend helpers for the budget guard.
create or replace function public.brand_spend_micros(p_brand uuid, p_since timestamptz)
returns bigint language sql stable as $$
  select coalesce(sum(amount_micros), 0)::bigint from public.cost_ledger
  where brand_id = p_brand and at >= p_since
$$;

-- =====================================================================
-- Row-level security: users only see brands they belong to.
-- (The service role used by background workers bypasses RLS, but NOT the triggers above.)
-- =====================================================================

alter table public.brands             enable row level security;
alter table public.brand_members      enable row level security;
alter table public.brand_dna_versions enable row level security;
alter table public.assets             enable row level security;
alter table public.brand_references   enable row level security;
alter table public.brand_rules        enable row level security;
alter table public.sources            enable row level security;
alter table public.stories            enable row level security;
alter table public.story_items        enable row level security;
alter table public.research_briefs    enable row level security;
alter table public.content_items      enable row level security;
alter table public.content_versions   enable row level security;
alter table public.social_accounts    enable row level security;
alter table public.approvals          enable row level security;
alter table public.publish_jobs       enable row level security;
alter table public.state_transitions  enable row level security;
alter table public.feedback_events    enable row level security;
alter table public.agent_runs         enable row level security;
alter table public.cost_ledger        enable row level security;
alter table public.audit_log          enable row level security;
alter table public.system_controls    enable row level security;

create policy brands_read   on public.brands for select using (app.is_member(id));
create policy brands_owner  on public.brands for update using (app.has_role(id, array['owner']));
create policy members_read  on public.brand_members for select using (app.is_member(brand_id));

-- Generic member-read / editor-write policies for brand-owned tables.
do $$
declare t text;
begin
  foreach t in array array['brand_dna_versions','assets','brand_references','brand_rules','sources',
                           'stories','content_items','content_versions','social_accounts',
                           'feedback_events'] loop
    execute format('create policy %I on public.%I for select using (app.is_member(brand_id))', t || '_read', t);
    execute format('create policy %I on public.%I for insert with check (app.has_role(brand_id, array[''owner'',''editor'',''designer'']))', t || '_insert', t);
    execute format('create policy %I on public.%I for update using (app.has_role(brand_id, array[''owner'',''editor'',''designer'']))', t || '_update', t);
  end loop;
  foreach t in array array['approvals','publish_jobs','agent_runs','cost_ledger'] loop
    execute format('create policy %I on public.%I for select using (app.is_member(brand_id))', t || '_read', t);
  end loop;
end $$;

create policy story_items_read on public.story_items for select
  using (exists (select 1 from public.stories s where s.id = story_id and app.is_member(s.brand_id)));
create policy research_briefs_read on public.research_briefs for select
  using (exists (select 1 from public.stories s where s.id = story_id and app.is_member(s.brand_id)));
create policy transitions_read on public.state_transitions for select
  using (exists (select 1 from public.content_items i where i.id = content_item_id and app.is_member(i.brand_id)));
create policy system_read on public.system_controls for select using (auth.uid() is not null);
create policy audit_read on public.audit_log for select using (false);  -- owners read via a server route

grant usage on schema app to authenticated, service_role;
grant execute on all functions in schema app to authenticated, service_role;
grant execute on function public.approve_version(uuid, uuid[], timestamptz, jsonb) to authenticated;
revoke execute on function public.approve_version(uuid, uuid[], timestamptz, jsonb) from anon;
grant execute on function public.revoke_approval(uuid, text) to authenticated, service_role;
