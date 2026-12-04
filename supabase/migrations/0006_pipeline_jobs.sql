-- =====================================================================
-- Continuous operation (Engineering Upgrade 001). ADDITIVE ONLY.
--
--   * per-brand production settings: daily draft target, concurrency, breaking-news switch
--   * pipeline_jobs: prioritized, idempotent work queue with retries, exponential
--     backoff and a dead-letter table. Inngest stays the scheduler/runner; this table
--     is the durable record of what each stage did, what it cost and why it failed.
--   * claims honour the existing global and per-brand pause (app.is_paused).
--
-- Pipeline jobs never approve or publish. Publishing still goes only through
-- publish_jobs, which the 0001/0002 triggers guard.
-- =====================================================================

alter table public.brands
  add column daily_draft_target  integer not null default 10 check (daily_draft_target between 0 and 500),
  add column max_concurrency     integer not null default 2  check (max_concurrency between 1 and 50),
  add column breaking_news       boolean not null default true;

create table public.pipeline_jobs (
  id               uuid primary key default gen_random_uuid(),
  brand_id         uuid not null references public.brands(id) on delete cascade,
  kind             text not null check (kind in ('discover','dedupe','acquire_assets','verify_assets',
                                                 'render','qa','submit_for_approval','video_process')),
  priority         integer not null default 50 check (priority between 0 and 100),  -- 100 = breaking news
  idempotency_key  text not null unique,
  payload          jsonb not null default '{}'::jsonb,
  status           text not null default 'queued' check (status in ('queued','running','succeeded','dead')),
  attempts         integer not null default 0,
  max_attempts     integer not null default 5 check (max_attempts between 1 and 20),
  run_after        timestamptz not null default now(),
  locked_by        text,
  locked_at        timestamptz,
  last_error       text,
  cost_micros      bigint not null default 0 check (cost_micros >= 0),
  created_by       text not null default app.actor(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  finished_at      timestamptz
);
create index pipeline_jobs_ready on public.pipeline_jobs (status, priority desc, run_after, created_at);

create table public.pipeline_dead_letters (
  id          bigint generated always as identity primary key,
  job_id      uuid not null unique references public.pipeline_jobs(id) on delete cascade,
  brand_id    uuid not null references public.brands(id) on delete cascade,
  kind        text not null,
  payload     jsonb not null,
  attempts    integer not null,
  last_error  text,
  dead_at     timestamptz not null default now()
);

-- Enqueue; a repeated idempotency key returns the existing job instead of a duplicate.
create or replace function app.enqueue_pipeline_job(p_brand uuid, p_kind text, p_key text, p_payload jsonb,
                                                    p_priority integer default 50, p_max_attempts integer default 5)
returns uuid language plpgsql security definer set search_path = public as $$
declare jid uuid;
begin
  insert into public.pipeline_jobs (brand_id, kind, idempotency_key, payload, priority, max_attempts)
  values (p_brand, p_kind, p_key, coalesce(p_payload, '{}'::jsonb), p_priority, p_max_attempts)
  on conflict (idempotency_key) do nothing
  returning id into jid;
  if jid is null then
    select id into jid from public.pipeline_jobs where idempotency_key = p_key;
  end if;
  return jid;
end $$;

-- Claim up to p_limit ready jobs, highest priority first, skipping paused brands and brands
-- already at their concurrency limit. FOR UPDATE SKIP LOCKED: two workers never get the same job.
create or replace function app.claim_pipeline_jobs(p_worker text, p_limit integer, p_kinds text[] default null)
returns setof public.pipeline_jobs language plpgsql security definer set search_path = public as $$
begin
  return query
  with eligible as (
    -- rank ready jobs within each brand; a brand gets at most (max_concurrency - running) of them
    select x.id, x.priority, x.run_after, x.created_at from (
      select j.id, j.priority, j.run_after, j.created_at,
             row_number() over (partition by j.brand_id order by j.priority desc, j.run_after, j.created_at) as rn,
             b.max_concurrency - (select count(*) from public.pipeline_jobs r
                                   where r.brand_id = j.brand_id and r.status = 'running') as free_slots
        from public.pipeline_jobs j
        join public.brands b on b.id = j.brand_id
       where j.status = 'queued' and j.run_after <= now()
         and (p_kinds is null or j.kind = any(p_kinds))
         and not app.is_paused(j.brand_id)
    ) x
    where x.rn <= x.free_slots
  ),
  locked as (
    select j.id from public.pipeline_jobs j
     where j.id in (select id from eligible) and j.status = 'queued'
     order by j.priority desc, j.run_after, j.created_at
     limit greatest(p_limit, 0)
     for update skip locked
  )
  update public.pipeline_jobs j
     set status = 'running', locked_by = p_worker, locked_at = now(),
         attempts = j.attempts + 1, updated_at = now()
    from locked where j.id = locked.id
  returning j.*;
end $$;

-- Finish a job. Failure: retry with exponential backoff (30s * 2^(attempt-1), max 1 hour),
-- or dead-letter it when it is out of attempts or the error is not retryable.
create or replace function app.finish_pipeline_job(p_id uuid, p_worker text, p_ok boolean, p_error text default null,
                                                   p_retryable boolean default true, p_cost_micros bigint default 0)
returns text language plpgsql security definer set search_path = public as $$
declare j public.pipeline_jobs; next_status text;
begin
  select * into j from public.pipeline_jobs where id = p_id for update;
  if j.id is null then raise exception 'MISSING_JOB'; end if;
  if j.status <> 'running' or j.locked_by is distinct from p_worker then
    raise exception 'NOT_OWNER: job % is % and held by %', p_id, j.status, coalesce(j.locked_by, 'nobody');
  end if;
  if p_ok then
    next_status := 'succeeded';
    update public.pipeline_jobs set status = next_status, finished_at = now(), updated_at = now(),
           locked_by = null, last_error = null, cost_micros = cost_micros + greatest(p_cost_micros, 0)
     where id = p_id;
  elsif not p_retryable or j.attempts >= j.max_attempts then
    next_status := 'dead';
    update public.pipeline_jobs set status = next_status, finished_at = now(), updated_at = now(),
           locked_by = null, last_error = p_error, cost_micros = cost_micros + greatest(p_cost_micros, 0)
     where id = p_id;
    insert into public.pipeline_dead_letters (job_id, brand_id, kind, payload, attempts, last_error)
    values (j.id, j.brand_id, j.kind, j.payload, j.attempts, p_error)
    on conflict (job_id) do nothing;
  else
    next_status := 'queued';
    update public.pipeline_jobs
       set status = next_status, locked_by = null, locked_at = null, last_error = p_error, updated_at = now(),
           cost_micros = cost_micros + greatest(p_cost_micros, 0),
           run_after = now() + least(interval '30 seconds' * power(2, greatest(j.attempts - 1, 0)), interval '1 hour')
     where id = p_id;
  end if;
  return next_status;
end $$;

-- Recovery: a job left 'running' by a dead worker goes back to the queue (or dead-letters).
create or replace function app.recover_stale_pipeline_jobs(p_older_than interval default interval '15 minutes')
returns integer language plpgsql security definer set search_path = public as $$
declare j record; n integer := 0;
begin
  for j in select id, locked_by from public.pipeline_jobs
            where status = 'running' and locked_at < now() - p_older_than for update skip locked loop
    perform app.finish_pipeline_job(j.id, j.locked_by, false, 'stale: worker stopped responding', true, 0);
    n := n + 1;
  end loop;
  return n;
end $$;

alter table public.pipeline_jobs         enable row level security;
alter table public.pipeline_dead_letters enable row level security;
create policy pipeline_jobs_read on public.pipeline_jobs         for select using (app.is_member(brand_id));
create policy dead_letters_read  on public.pipeline_dead_letters for select using (app.is_member(brand_id));

-- Workers (service role) call these; signed-in users never run them.
revoke execute on function app.enqueue_pipeline_job(uuid, text, text, jsonb, integer, integer) from public, authenticated;
revoke execute on function app.claim_pipeline_jobs(text, integer, text[]) from public, authenticated;
revoke execute on function app.finish_pipeline_job(uuid, text, boolean, text, boolean, bigint) from public, authenticated;
revoke execute on function app.recover_stale_pipeline_jobs(interval) from public, authenticated;
grant execute on function app.enqueue_pipeline_job(uuid, text, text, jsonb, integer, integer) to service_role;
grant execute on function app.claim_pipeline_jobs(text, integer, text[]) to service_role;
grant execute on function app.finish_pipeline_job(uuid, text, boolean, text, boolean, bigint) to service_role;
grant execute on function app.recover_stale_pipeline_jobs(interval) to service_role;
