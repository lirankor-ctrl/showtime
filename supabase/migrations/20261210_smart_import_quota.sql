-- ============================================================================
-- SHOW TIME — standalone migration: Smart Event Import rate limiting
-- ----------------------------------------------------------------------------
-- NOT YET APPLIED. Run in the Supabase SQL Editor only after approval.
-- Idempotent (safe to re-run). Additive only: one small table + one function;
-- no existing table, policy or row is touched.
--
-- The smart-import Edge Function calls consume_smart_import_quota() AS THE
-- SIGNED-IN USER (anon key + user JWT) — no service-role key is involved.
-- Until this runs, the deployed function fails closed ("not configured").
-- ============================================================================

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

-- RLS on, and deliberately NO policies: users can't read, insert or delete
-- usage rows directly (so they can't reset their own counters). Only the
-- SECURITY DEFINER function below writes here.
alter table public.smart_import_usage enable row level security;

-- Returns true and records one use when under the limits; false otherwise.
--   page imports : 10 / hour, 30 / day per user;  500 / day across all users
--   poster fetch : 20 / hour, 60 / day per user; 1000 / day across all users
create or replace function public.consume_smart_import_quota(p_kind text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  per_hour int;
  per_day int;
  global_day int;
  used_hour int;
  used_day int;
  used_global int;
begin
  if uid is null then
    return false;
  end if;

  if p_kind = 'page' then
    per_hour := 10; per_day := 30; global_day := 500;
  elsif p_kind = 'image' then
    per_hour := 20; per_day := 60; global_day := 1000;
  else
    return false;
  end if;

  -- Serialize concurrent calls per user+kind so parallel requests can't
  -- slip past the limit.
  perform pg_advisory_xact_lock(hashtext(uid::text || ':' || p_kind));

  -- Keep the table tiny: rows older than 2 days are no longer needed.
  delete from public.smart_import_usage
   where user_id = uid and created_at < now() - interval '2 days';

  select count(*) filter (where created_at > now() - interval '1 hour'),
         count(*)
    into used_hour, used_day
    from public.smart_import_usage
   where user_id = uid and kind = p_kind
     and created_at > now() - interval '1 day';

  select count(*) into used_global
    from public.smart_import_usage
   where kind = p_kind and created_at > now() - interval '1 day';

  if used_hour >= per_hour or used_day >= per_day or used_global >= global_day then
    return false;
  end if;

  insert into public.smart_import_usage (user_id, kind) values (uid, p_kind);
  return true;
end;
$$;

revoke all on function public.consume_smart_import_quota(text) from public, anon;
grant execute on function public.consume_smart_import_quota(text) to authenticated;
