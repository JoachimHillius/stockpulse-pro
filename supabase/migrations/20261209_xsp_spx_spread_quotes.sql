-- ALREADY APPLIED — do not run again. (STEP 141: run in the Supabase SQL Editor.)
-- STEP 141: XSP / SPX spread quotes from Yahoo at 2:00 PM and 3:55 PM ET. Run once in the SQL Editor.
-- bid / ask / mark of the row's own long/short strikes (0DTE). Yahoo, may be ~15 min delayed. Empty for backfilled days.
alter table public.xsp_spx_days
  add column if not exists xsp_sp_1400_bid numeric, add column if not exists xsp_sp_1400_ask numeric, add column if not exists xsp_sp_1400_mark numeric,
  add column if not exists xsp_sp_1555_bid numeric, add column if not exists xsp_sp_1555_ask numeric, add column if not exists xsp_sp_1555_mark numeric,
  add column if not exists spx_sp_1400_bid numeric, add column if not exists spx_sp_1400_ask numeric, add column if not exists spx_sp_1400_mark numeric,
  add column if not exists spx_sp_1555_bid numeric, add column if not exists spx_sp_1555_ask numeric, add column if not exists spx_sp_1555_mark numeric;

-- 3:55 PM ET. pg_cron runs in UTC: both daylight-saving hours are listed, the function only acts from 15:55 New York time.
-- Two tries, because a leg Yahoo did not return the first time leaves that quote empty and the second run fills it.
select cron.schedule('xsp-spx-355pm', '55,57 19,20 * * 1-5', $$select public.trigger_xsp_spx()$$);
