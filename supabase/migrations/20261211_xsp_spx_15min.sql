-- ALREADY APPLIED — do not run again. (STEP 145: run in the Supabase SQL Editor.)
-- STEP 145: XSP/SPX 15-minute snapshots 2:15 … 3:45 PM ET (one row per day and slot), saved by the xsp-spx function (mode "quarter").
create table if not exists public.xsp_spx_15min (
  user_id uuid not null default public.sp_owner(),
  d date not null,
  t text not null check (t in ('14:15', '14:30', '14:45', '15:00', '15:15', '15:30', '15:45')),   -- New York time of the slot
  spx numeric, xsp numeric, spy numeric,
  xsp_dist numeric,                         -- price − that day's XSP short strike
  spx_dist numeric,                         -- price − that day's SPX short strike
  xsp_bid numeric, xsp_ask numeric, xsp_mark numeric,   -- spread quotes from Yahoo (empty when Yahoo has none)
  spx_bid numeric, spx_ask numeric, spx_mark numeric,
  sent_at timestamptz,                      -- when the Telegram message was queued; a slot is sent once only
  primary key (user_id, d, t)
);
alter table public.xsp_spx_15min enable row level security;
drop policy if exists own_rows on public.xsp_spx_15min;
create policy own_rows on public.xsp_spx_15min for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.xsp_spx_15min from public, anon;
grant select, insert, update, delete on public.xsp_spx_15min to authenticated;
grant all on public.xsp_spx_15min to service_role;

-- pg_cron runs in UTC: hours 18–20 cover both daylight-saving variants of 2:15–3:45 PM New York time. Each slot gets a second try 2 minutes later.
-- The function acts only when New York time is within 4 minutes after one of the 7 slots, and sends each slot once.
-- Uses the existing trigger_xsp_spx(p_body) wrapper from STEP 136.
select cron.schedule('xsp-spx-15min', '0,2,15,17,30,32,45,47 18-20 * * 1-5', $$select public.trigger_xsp_spx('{"mode":"quarter"}'::jsonb)$$);
