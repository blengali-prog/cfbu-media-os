-- =====================================================================
-- Owner rule (2026-12-03): photos must be at least 1080x1080.
-- The minimum now applies to BOTH sides (the shorter side), and CFB
-- University's minimum drops from 2160 to 1080.
-- =====================================================================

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
  ) p
$$;

update public.brands set settings = settings || '{"min_photo_px": 1080}'::jsonb where slug = 'cfb-university';
