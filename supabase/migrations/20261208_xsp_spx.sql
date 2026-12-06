-- ALREADY APPLIED — do not run again. (STEP 136: run in the Supabase SQL Editor before STEP 139.)
-- STEP 136: XSP / SPX 2:00 PM debit-spread tracker. Run once in the SQL Editor.
-- 1) one row per user per trading day, own rows only
create table if not exists public.xsp_spx_days (
  user_id uuid not null default public.sp_owner(),
  d date not null,
  spx_1400 numeric, spx_1555 numeric, spx_1600 numeric,
  xsp_1400 numeric, xsp_1555 numeric, xsp_1600 numeric,
  spy_1400 numeric, spy_1555 numeric, spy_1600 numeric,
  xsp_long numeric, xsp_short numeric, spx_long numeric, spx_short numeric,
  xsp_entry numeric, spx_entry numeric,
  strikes_edited boolean not null default false,
  note text,
  source text not null default 'live' check (source in ('backfill', 'live')),
  updated_at timestamptz not null default now(),
  primary key (user_id, d)
);
alter table public.xsp_spx_days enable row level security;
drop policy if exists own_rows on public.xsp_spx_days;
create policy own_rows on public.xsp_spx_days for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.xsp_spx_days from public, anon;
grant select, insert, update, delete on public.xsp_spx_days to authenticated;
grant all on public.xsp_spx_days to service_role;

-- 2) schedule. Same pattern as trigger_sp_alerts: the key is read from the existing trigger function, not written here.
create or replace function public.trigger_xsp_spx(p_body jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_key text := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
begin
  return net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/xsp-spx',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := p_body, timeout_milliseconds := 60000);
end $$;
revoke all on function public.trigger_xsp_spx(jsonb) from public, anon, authenticated;

-- pg_cron runs in UTC: both daylight-saving hours are listed, the function only acts in the New York 2 PM / 4 PM hour.
-- A few tries each, because the run that records first wins and the alert is sent only once.
select cron.schedule('xsp-spx-2pm', '1,3,6,10 18,19 * * 1-5', $$select public.trigger_xsp_spx()$$);
select cron.schedule('xsp-spx-close', '10,25 20,21 * * 1-5', $$select public.trigger_xsp_spx()$$);
