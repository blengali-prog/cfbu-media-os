-- =====================================================================
-- Owner rule (2026-12-01): use only licensed, high-quality images.
-- Enforced at approval time in the database:
--   * every source image/video/audio asset of a version must carry
--     license.status = 'licensed', a license.source, and must not be expired;
--   * photos must be at least the brand's minimum width (default 1080px);
--   * source assets must belong to the same brand.
-- =====================================================================

alter table public.content_versions
  add column source_asset_ids uuid[] not null default '{}';

comment on column public.content_versions.source_asset_ids is
  'Photos, footage, audio and other third-party inputs used to build this version (not the rendered outputs).';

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
     where a.kind = 'photo' and coalesce(a.width, 0) < b.min_px
  ) p
$$;

-- Same guard as 0001, plus the licensing check.
create or replace function app.guard_approval_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v public.content_versions; i public.content_items; problems text[];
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
  problems := app.license_problems(v.id);
  if cardinality(problems) > 0 then
    raise exception 'LICENSE_CHECK_FAILED: %', array_to_string(problems, ', ');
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

-- A license that lapses before a scheduled post goes out must stop it too.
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
      and a.content_hash = app.version_hash(v)
      and a.params_hash  = app.params_hash(a.destination_account_ids, a.scheduled_at, a.platform_config)
      and cardinality(app.license_problems(v.id)) = 0
  )
$$;

-- CFB University: photos must support a 2x export (2160px wide).
update public.brands set settings = settings || '{"min_photo_px": 2160}'::jsonb where slug = 'cfb-university';
