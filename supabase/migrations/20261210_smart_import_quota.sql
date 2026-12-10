-- ============================================================================
-- SHOW TIME — standalone migration: Smart Event Import rate limiting
-- ----------------------------------------------------------------------------
-- NOT YET APPLIED. Run in the Supabase SQL Editor only after approval.
-- Idempotent (safe to re-run; never overwrites limits you've changed).
-- Additive only: two small tables + one function; nothing existing is touched.
--
-- The smart-import Edge Function calls consume_smart_import_quota() AS THE
-- SIGNED-IN USER (anon key + user JWT) — no service-role key is involved.
-- Until this runs, the deployed function fails closed ("not configured").
--
-- Change a limit later (takes effect immediately, no deploy):
--   update public.smart_import_limits set per_day = 20 where kind = 'page';
-- ============================================================================

-- 1) Configurable limits ------------------------------------------------------
create table if not exists public.smart_import_limits (
  kind text primary key check (kind in ('page', 'image')),
  per_hour int not null check (per_hour >= 0),
  per_day int not null check (per_day >= 0),
  global_per_day int not null check (global_per_day >= 0),
  updated_at timestamptz not null default now()
);

-- Conservative initial limits (keep in sync with config.ts QUOTA_DEFAULTS).
insert into public.smart_import_limits (kind, per_hour, per_day, global_per_day) values
  ('page', 5, 10, 100),
  ('image', 5, 15, 100)
on conflict (kind) do nothing;

-- RLS on with NO policies: users can't read or change limits.
alter table public.smart_import_limits enable row level security;

-- 2) Usage log ----------------------------------------------------------------
create table if not exists public.smart_import_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('page', 'image')),
  created_at timestamptz not null default now()
);

create index if not exists smart_import_usage_user_idx
  on public.smart_import_usage (user_id, kind, created_at desc);
create index if not exists smart_import_usage_global_idx
  on public.smart_import_usage (kind, created_at desc);

-- RLS on with NO policies: users can't read, insert or delete usage rows
-- (so they can't reset their own counters). Only the function below writes.
alter table public.smart_import_usage enable row level security;

-- 3) Atomic check-and-consume -------------------------------------------------
-- Returns true and records one use when under every limit; false otherwise.
create or replace function public.consume_smart_import_quota(p_kind text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  lim public.smart_import_limits%rowtype;
  used_hour int;
  used_day int;
  used_global int;
begin
  if uid is null then
    return false;
  end if;

  select * into lim from public.smart_import_limits where kind = p_kind;
  if not found then
    return false; -- unknown kind or missing config → fail closed
  end if;

  -- Serialize concurrent calls (one lock per kind covers the global cap too)
  -- so parallel requests can't slip past any limit.
  perform pg_advisory_xact_lock(hashtext('smart_import:' || p_kind));

  -- Keep the table tiny: rows older than 2 days are never needed.
  delete from public.smart_import_usage
   where created_at < now() - interval '2 days';

  select count(*) filter (where created_at > now() - interval '1 hour'),
         count(*)
    into used_hour, used_day
    from public.smart_import_usage
   where user_id = uid and kind = p_kind
     and created_at > now() - interval '1 day';

  select count(*) into used_global
    from public.smart_import_usage
   where kind = p_kind and created_at > now() - interval '1 day';

  if used_hour >= lim.per_hour
     or used_day >= lim.per_day
     or used_global >= lim.global_per_day then
    return false;
  end if;

  insert into public.smart_import_usage (user_id, kind) values (uid, p_kind);
  return true;
end;
$$;

revoke all on function public.consume_smart_import_quota(text) from public, anon;
grant execute on function public.consume_smart_import_quota(text) to authenticated;
