-- ALREADY APPLIED — do not run again.
-- STEP 299 — RECORD-ONLY: written, NOT applied. Read it, run it in the Supabase SQL editor, then tell me and I will mark it applied and run the tests.
-- "A-B-C-D setup" alerts (pre-market, regular hours, after-hours; 1-minute and 5-minute bars).
-- The detection runs in the new edge function abcd-scan (supabase/functions/abcd-scan + _shared/abcd.ts); the database holds the list of stocks to check,
-- the stored setups, and the schedule. No keys or tokens are stored in this file: the cron wrapper reads the key at run time from an existing function,
-- exactly as eod_scan_tg / fifty_fifty_tg do (it also repeats the project's own function URL, as they do).

-- ===== 1) one row per setup that reached C (so we can check the odds later) =====
create table if not exists public.abcd_setups (
  id bigserial primary key,
  symbol text not null,
  tf smallint not null check (tf in (1, 5)),                 -- minutes per bar
  d date not null,                                           -- New York session date
  session text not null,                                     -- 'pre-market' | 'regular' | 'after-hours' — when C completed
  a_start_t timestamptz not null, a_start_px numeric, a_high_t timestamptz, a_high_px numeric, a_pct numeric, a_vol_x numeric,
  b_low_t timestamptz, b_low_px numeric, b_drop_pct numeric, -- share of the A move that was given back
  c_done_t timestamptz, c_low numeric, c_high numeric, c_minutes int,
  volumeless boolean not null default false,                 -- true = no bar volume (Yahoo has none before 9:30): price pattern only
  d_t timestamptz, d_px numeric, d_high numeric, d_vol_x numeric,
  failed text,                                               -- 'broke_c_low' when price fell below the C low before D
  c_alerted_at timestamptz, d_alerted_at timestamptz,        -- when each Telegram alert was claimed (null = not sent)
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (symbol, tf, d, a_start_t)
);
create index if not exists abcd_setups_d_idx on public.abcd_setups (d);
alter table public.abcd_setups enable row level security;    -- no policy: only the service role (the edge function) and the functions below touch it

-- the odds so far, by time frame and session (compare with the backtest numbers in the alert text)
create or replace view public.abcd_odds as
  select tf, session, count(*) setups, count(*) filter (where d_t is not null) reached_d,
         round(100.0 * count(*) filter (where d_t is not null) / count(*)) reached_d_pct,
         count(*) filter (where failed = 'broke_c_low') broke_c_low,
         round((percentile_cont(0.5) within group (order by d_vol_x) filter (where d_t is not null))::numeric, 1) median_d_volume_x
  from public.abcd_setups group by tf, session;
revoke all on public.abcd_odds from public, anon, authenticated;

-- ===== 2) which stocks to check each run =====
-- (a) setups of today still waiting for D, always first; (b) today's movers: price >= $0.10, $1M+ traded today (regular volume, or the pre-market / after-hours volume
-- from vol_accum), and up 10%+ in the session — current change, extended-hours change, or the day's high against the previous close (a stock in its B or C
-- phase has already given part of the run back); (c) stocks with a RUNNER alert today; (d) the fast_watch list. Muted stocks (STOP SYMBOL) are left out.
create or replace function public.abcd_candidates(p_n int default 150) returns table(symbol text)
language sql stable security definer set search_path to 'public' as $$
  with today as (select (now() at time zone 'America/New_York')::date d),
  lv as (
    select p.symbol, case when p.market_state in ('PRE', 'PREPRE', 'POST', 'POSTPOST') and p.ext_price is not null then p.ext_price else p.price end px,
           greatest(coalesce(p.change_pct, -999), coalesce(p.ext_change_pct, -999), coalesce((p.day_high / nullif(p.prev_close, 0) - 1) * 100, -999)) best_pct,
           greatest(coalesce(p.volume, 0), coalesce(va.today_vol, 0)) vol
    from price_live p left join vol_accum va on va.symbol = p.symbol and va.d = (select d from today)
    where p.updated_at > now() - interval '30 minutes'),
  pick as (
    select s.symbol, 0 pri, 0::numeric pct from abcd_setups s where s.d = (select d from today) and s.d_t is null and s.failed is null
    union
    select lv.symbol, 1, -lv.best_pct from lv where lv.px >= 0.10 and lv.vol * lv.px >= 1e6 and lv.best_pct >= 10
    union
    select r.symbol, 2, 0 from runner_alerts r where r.d = (select d from today)
    union
    select f.symbol, 3, 0 from fast_watch f)
  select x.symbol from (select symbol, min(pri) pri, min(pct) pct from pick group by symbol) x
  where x.symbol ~ '^[A-Z][A-Z.\-]{0,6}$' and not exists (select 1 from tg_mute m where m.symbol = x.symbol)
  order by x.pri, x.pct, x.symbol limit greatest(1, least(p_n, 200)) $$;
revoke all on function public.abcd_candidates(int) from public, anon, authenticated;

-- ===== 3) the schedule =====
-- Every 2 minutes from 4:00 AM to 8:00 PM New York time on trading days. pg_cron runs on UTC, so the job fires on a superset of times (08:00–01:59 UTC)
-- and this function acts only inside 4:00–20:00 ET on a trading day (sp_is_trading_day), in EDT and EST alike.
create or replace function public.abcd_scan_run() returns int
language plpgsql security definer set search_path to 'public' as $$
declare v_et timestamp := now() at time zone 'America/New_York'; v_key text;
begin
  if not sp_is_trading_day(v_et::date) or v_et::time < time '04:00' or v_et::time >= time '20:00' then return 0; end if;
  v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
  perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/abcd-scan',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key), body := '{}'::jsonb, timeout_milliseconds := 120000);
  return 1;
end $$;
revoke all on function public.abcd_scan_run() from public, anon, authenticated;

select cron.schedule('abcd-scan-a', '*/2 8-23 * * 1-5', 'select public.abcd_scan_run()');   -- 08:00–23:58 UTC, Mon–Fri
select cron.schedule('abcd-scan-b', '*/2 0-1 * * 2-6',  'select public.abcd_scan_run()');   -- 00:00–01:58 UTC, Tue–Sat (the evening of the ET weekday before)
