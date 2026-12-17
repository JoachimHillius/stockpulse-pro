-- STEP 14 phase 1: "Alarm on phone". One row per phone (or browser) that wants push alarms.
-- Apply this BEFORE deploying the send-push function. It changes nothing for existing alarms.
-- A user can read, add and delete only their own rows. A phone that is handed to another account is taken over by the two
-- functions below (they run as the database owner, but only ever act on the address the caller already holds).

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and length(endpoint) <= 1000),   -- the push service address of this phone
  keys jsonb not null check (jsonb_typeof(keys) = 'object' and keys ? 'p256dh' and keys ? 'auth'),
  label text check (label is null or length(label) <= 80),   -- e.g. "iPhone" — only so the list of devices is readable
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists push_subscriptions_select on public.push_subscriptions;
drop policy if exists push_subscriptions_insert on public.push_subscriptions;
drop policy if exists push_subscriptions_delete on public.push_subscriptions;
create policy push_subscriptions_select on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
create policy push_subscriptions_insert on public.push_subscriptions for insert to authenticated with check (user_id = auth.uid());
create policy push_subscriptions_delete on public.push_subscriptions for delete to authenticated using (user_id = auth.uid());
revoke all on public.push_subscriptions from public, anon, authenticated;
grant select, insert, delete on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

-- The phone ticks the box: this row becomes theirs, even if another account had this same phone before.
create or replace function public.push_register(p_endpoint text, p_keys jsonb, p_label text default null)
returns bigint language plpgsql security definer set search_path = public as $fn$
declare v_id bigint;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id <> auth.uid();
  insert into public.push_subscriptions(user_id, endpoint, keys, label)
  values (auth.uid(), p_endpoint, p_keys, left(p_label, 80))
  on conflict (endpoint) do update set keys = excluded.keys, label = excluded.label
  returning id into v_id;
  return v_id;
end $fn$;

-- A signed-in account finds that this phone still points at someone else's row (or the box is unticked): drop that row, whoever owned it.
create or replace function public.push_release(p_endpoint text)
returns void language plpgsql security definer set search_path = public as $fn$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint;
end $fn$;

revoke all on function public.push_register(text, jsonb, text), public.push_release(text) from public, anon, authenticated;
grant execute on function public.push_register(text, jsonb, text), public.push_release(text) to authenticated, service_role;
