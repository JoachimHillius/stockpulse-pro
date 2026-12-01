-- ALREADY APPLIED — do not run again (DELETEs not run).
-- STEP 294 — RECORD-ONLY: written, NOT applied. Run it in the Supabase SQL editor after you have read it, then tell me and I will mark it applied.
-- "50-50 candle after a run" watch alert + holiday-safe price history.
-- No keys or tokens are stored in this file: the Telegram flush reads the key at run time from an existing function, exactly as eod_scan_tg does
-- (it also repeats the project's own telegram-outbox function URL, as eod_scan_tg and meter_check already do).
--
-- Part A — holidays: table us_market_holidays + sp_is_trading_day(). The edge functions (sync-price-history, mover-scan) now carry the same
--          calendar in supabase/functions/_shared/market-days.ts and never write a row for a non-trading day. The DELETE of the existing
--          holiday rows is at the very bottom, COMMENTED OUT and separate — you decide whether to run it.
-- Part B — detection: sp_5050_scan() (daily candles, holiday rows skipped) + sp_5050_odds() (backtest 12/2024–11/2026, 863 candles).
-- Part C — alerts: fifty_alerts, fifty_fifty_tg() (8:10 PM ET), fifty_fifty_premkt() (9:15 AM ET), sp_5050_chart() for the chart's orange dot.

-- ===== Part A: the US market calendar (NYSE, 2024–2027) =====
create table if not exists public.us_market_holidays (d date primary key, name text not null);
alter table public.us_market_holidays enable row level security;   -- no policy: only the security-definer functions below read it
insert into public.us_market_holidays (d, name) values
  ('2024-01-01', 'New Year''s Day'),
  ('2024-01-15', 'Martin Luther King Jr. Day'),
  ('2024-02-19', 'Presidents'' Day'),
  ('2024-03-29', 'Good Friday'),
  ('2024-05-27', 'Memorial Day'),
  ('2024-06-19', 'Juneteenth'),
  ('2024-07-04', 'Independence Day'),
  ('2024-09-02', 'Labor Day'),
  ('2024-11-28', 'Thanksgiving Day'),
  ('2024-12-25', 'Christmas Day'),
  ('2025-01-01', 'New Year''s Day'),
  ('2025-01-09', 'National Day of Mourning (Carter)'),
  ('2025-01-20', 'Martin Luther King Jr. Day'),
  ('2025-02-17', 'Presidents'' Day'),
  ('2025-04-18', 'Good Friday'),
  ('2025-05-26', 'Memorial Day'),
  ('2025-06-19', 'Juneteenth'),
  ('2025-07-04', 'Independence Day'),
  ('2025-09-01', 'Labor Day'),
  ('2025-11-27', 'Thanksgiving Day'),
  ('2025-12-25', 'Christmas Day'),
  ('2026-01-01', 'New Year''s Day'),
  ('2026-01-19', 'Martin Luther King Jr. Day'),
  ('2026-02-16', 'Presidents'' Day'),
  ('2026-04-03', 'Good Friday'),
  ('2026-05-25', 'Memorial Day'),
  ('2026-06-19', 'Juneteenth'),
  ('2026-07-03', 'Independence Day'),
  ('2026-09-07', 'Labor Day'),
  ('2026-11-26', 'Thanksgiving Day'),
  ('2026-12-25', 'Christmas Day'),
  ('2027-01-01', 'New Year''s Day'),
  ('2027-01-18', 'Martin Luther King Jr. Day'),
  ('2027-02-15', 'Presidents'' Day'),
  ('2027-03-26', 'Good Friday'),
  ('2027-05-31', 'Memorial Day'),
  ('2027-06-18', 'Juneteenth'),
  ('2027-07-05', 'Independence Day'),
  ('2027-09-06', 'Labor Day'),
  ('2027-11-25', 'Thanksgiving Day'),
  ('2027-12-24', 'Christmas Day')
on conflict (d) do nothing;

create or replace function public.sp_is_trading_day(p_d date) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select extract(dow from p_d) between 1 and 5 and not exists (select 1 from us_market_holidays h where h.d = p_d) $$;
revoke all on function public.sp_is_trading_day(date) from public, anon;
grant execute on function public.sp_is_trading_day(date) to authenticated;

-- ===== Part B: detection =====
-- 50-50 candle: body <= 30% of the day's range, close between 35% and 65% of the range, upper wick >= 25% and lower wick >= 25%.
-- Ignition day = sp_phase's rule: close >= +20% vs the day before, volume >= 5x the 20-day average, >= 2M shares and >= $1M traded.
-- Day N = N real trading days after the run's ignition day (the ignition day itself is Day 0). When several ignition days fall in the 4 days
--   before the candle, the BIGGEST (most volume) is the run's ignition: BNAI 11/25 and 11/30 both count from 11/23 (51.5M shares), not from 11/20 or 11/25.
-- Run still intact: the candle closes at least halfway up the ignition move (close >= pre-run close + 50% of (ignition close - pre-run close)).
-- Holiday / weekend rows are skipped; the scan stops at the last completed session (after 4:30 PM ET today counts).
create or replace function public.sp_5050_scan(p_from date, p_to date, p_syms text[] default null)
returns table(symbol text, d date, day_n int, open numeric, high numeric, low numeric, close numeric, ign_d date,
              body_pct int, close_pct int, upper_wick_pct int, lower_wick_pct int)
language sql stable security definer set search_path to 'public' as $fn$
  with lim as (select least(p_to, case when (now() at time zone 'America/New_York')::time >= time '16:30' then (now() at time zone 'America/New_York')::date
                                       else (now() at time zone 'America/New_York')::date - 1 end) v_to),
  td as (select p.symbol, p.trading_date d, p.open, p.high, p.low, p.close, p.volume from price_history p   -- two branches so each can use its index (symbol+date, or date)
         where p_syms is not null and p.symbol = any(p_syms) and p.trading_date between p_from - 60 and p_to
           and extract(dow from p.trading_date) between 1 and 5 and not exists (select 1 from us_market_holidays h where h.d = p.trading_date)
           and p.open > 0 and p.close > 0
         union all
         select p.symbol, p.trading_date, p.open, p.high, p.low, p.close, p.volume from price_history p
         where p_syms is null and p.trading_date between p_from - 60 and p_to
           and extract(dow from p.trading_date) between 1 and 5 and not exists (select 1 from us_market_holidays h where h.d = p.trading_date)
           and p.open > 0 and p.close > 0),
  h0 as (select t.*, row_number() over w rn, lag(t.close) over w pcl,
                avg(t.volume) over (partition by t.symbol order by t.d rows between 20 preceding and 1 preceding) av
         from td t window w as (partition by t.symbol order by t.d)),
  h1 as (select h0.*, (h0.pcl > 0 and h0.close >= h0.pcl * 1.20 and h0.av > 0 and h0.volume >= 5 * h0.av and h0.volume >= 2e6 and h0.volume * h0.close >= 1e6) is_ig from h0),
  c as (select * from h1 where d >= p_from and d <= (select v_to from lim) and high > low
          and abs(close - open) / (high - low) <= 0.30 and (close - low) / (high - low) between 0.35 and 0.65
          and (high - greatest(open, close)) / (high - low) >= 0.25 and (least(open, close) - low) / (high - low) >= 0.25)
  select c.symbol, c.d, (c.rn - i.rn)::int, c.open, c.high, c.low, c.close, i.d,
         round(100 * abs(c.close - c.open) / (c.high - c.low))::int, round(100 * (c.close - c.low) / (c.high - c.low))::int,
         round(100 * (c.high - greatest(c.open, c.close)) / (c.high - c.low))::int, round(100 * (least(c.open, c.close) - c.low) / (c.high - c.low))::int
  from c cross join lateral (select h1.rn, h1.d, h1.close, h1.pcl from h1 where h1.symbol = c.symbol and h1.is_ig and h1.rn between c.rn - 4 and c.rn - 1
                             order by h1.volume desc limit 1) i
  where c.close >= i.pcl + 0.5 * (i.close - i.pcl)
  order by c.d, c.symbol $fn$;
revoke all on function public.sp_5050_scan(date, date, text[]) from public, anon, authenticated;

-- Backtest 12/2024–11/2026 (24 months, every symbol in price_history, holiday rows excluded, 863 candles with the run-intact rule), next session after the 50-50 candle:
--   Day 1: 272 candles — traded above the 50-50 high 34%, closed higher 35%, median best gain from the 50-50 close +3.4%
--   Day 2: 212 — 44% / 44% / +4.9%      Day 3: 208 — 53% / 51% / +4.6%      Day 4: 171 — 37% / 39% / +3.2%
create or replace function public.sp_5050_odds(p_day int) returns table(above_high int, closed_higher int, samples int, med_best numeric)
language sql immutable as $$
  select v.a, v.c, v.n, v.m from (values (1, 34, 35, 272, 3.4), (2, 44, 44, 212, 4.9), (3, 53, 51, 208, 4.6), (4, 37, 39, 171, 3.2)) v(day, a, c, n, m) where v.day = p_day $$;
revoke all on function public.sp_5050_odds(int) from public, anon, authenticated;

-- ===== Part C: the alerts =====
create table if not exists public.fifty_alerts (symbol text not null, d date not null, day_n int not null, hi numeric, lo numeric, cl numeric,
  alerted_at timestamptz not null default now(), chase_sent boolean not null default false, primary key (symbol, d));
alter table public.fifty_alerts enable row level security;   -- no policy: read and written only by the functions below

create or replace function public.fifty_fifty_msg(p_sym text, p_day int, p_hi numeric, p_lo numeric) returns text
language sql stable security definer set search_path to 'public' as $$
  select '🟠 <b>' || p_sym || '</b> — 50-50 candle on Day ' || p_day || ' after the run. If it is not up in pre-market, watch the regular open. Entry: break above the 50-50 high '
    || sp_px(p_hi) || ' with volume · stop below its low ' || sp_px(p_lo) || ' · history: ' || o.above_high || '% traded above the high next day, ' || o.closed_higher || '% closed higher.'
    || E'\nSTOP ' || p_sym || ' to mute'
  from sp_5050_odds(p_day) o $$;
revoke all on function public.fifty_fifty_msg(text, int, numeric, numeric) from public, anon, authenticated;

-- 8:10 PM ET on trading days: every 50-50 candle of today's session, one message each; muted symbols (STOP SYMBOL) and repeats are skipped.
-- Cron (UTC): fifty-fifty-8pm '10 0,1 * * 2-6' — only the run at 8 PM New York time sends (EDT / EST), like eod-scan-8pm.
create or replace function public.fifty_fifty_tg(p_force boolean default false) returns int
language plpgsql security definer set search_path to 'public' as $$
declare v_today date := (now() at time zone 'America/New_York')::date; r record; n int := 0; v_key text; v_q int;
begin
  if not p_force and extract(hour from now() at time zone 'America/New_York') <> 20 then return 0; end if;
  if not sp_is_trading_day(v_today) then return 0; end if;
  for r in select s.* from sp_5050_scan(v_today, v_today) s
           where not exists (select 1 from tg_mute m where m.symbol = s.symbol)
             and not exists (select 1 from fifty_alerts a where a.symbol = s.symbol and a.d = s.d) loop
    insert into fifty_alerts(symbol, d, day_n, hi, lo, cl) values (r.symbol, r.d, r.day_n, r.high, r.low, r.close) on conflict do nothing;
    insert into telegram_outbox(text, parse_mode) values (fifty_fifty_msg(r.symbol, r.day_n, r.high, r.low), 'HTML');
    n := n + 1;
  end loop;
  if n > 0 then   -- flush the outbox (same pattern as eod_scan_tg; the key is read from an existing function, never stored here)
    select count(*) into v_q from telegram_outbox where sent_at is null and status is null;
    v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
    for i in 1 .. greatest(1, ceil(v_q / 25.0)::int) loop
      perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/telegram-outbox',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key), body := '{}'::jsonb, timeout_milliseconds := 30000);
    end loop;
  end if;
  return n;
end $$;
revoke all on function public.fifty_fifty_tg(boolean) from public, anon, authenticated;

-- 9:15 AM ET: yesterday's 50-50 stocks that are ALREADY above the 50-50 high in pre-market get one "don't chase" message (once).
-- Cron (UTC): fifty-fifty-premkt '15 13,14 * * 1-5' — only the run at 9 AM New York time sends.
create or replace function public.fifty_fifty_premkt(p_force boolean default false) returns int
language plpgsql security definer set search_path to 'public' as $$
declare v_et timestamp := now() at time zone 'America/New_York'; v_today date := (now() at time zone 'America/New_York')::date; v_prev date; r record; n int := 0; v_key text; v_q int;
begin
  if not p_force and not (extract(hour from v_et) = 9 and extract(minute from v_et) < 30) then return 0; end if;
  if not sp_is_trading_day(v_today) then return 0; end if;
  select max(x::date) into v_prev from generate_series(v_today - 7, v_today - 1, interval '1 day') x where sp_is_trading_day(x::date);
  for r in select a.symbol, a.d, a.hi, l.px, l.pct from fifty_alerts a
           join lateral (select case when ext_price is not null then ext_price else price end px, case when ext_price is not null then ext_change_pct else change_pct end pct
                         from price_live pl where pl.symbol = a.symbol and pl.market_state in ('PRE', 'PREPRE') and pl.updated_at > now() - interval '15 minutes') l on true
           where a.d = v_prev and not a.chase_sent and l.px > a.hi and not exists (select 1 from tg_mute m where m.symbol = a.symbol) loop
    update fifty_alerts set chase_sent = true where symbol = r.symbol and d = r.d;
    insert into telegram_outbox(text, parse_mode) values ('🟠 <b>' || r.symbol || '</b> — already above the 50-50 high ' || sp_px(r.hi) || ' in pre-market (' || sp_px(r.px)
      || coalesce(' · ' || case when r.pct >= 0 then '+' else '' end || round(r.pct, 1) || '%', '') || ') — don''t chase.' || E'\nSTOP ' || r.symbol || ' to mute', 'HTML');
    n := n + 1;
  end loop;
  if n > 0 then
    select count(*) into v_q from telegram_outbox where sent_at is null and status is null;
    v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
    for i in 1 .. greatest(1, ceil(v_q / 25.0)::int) loop
      perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/telegram-outbox',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key), body := '{}'::jsonb, timeout_milliseconds := 30000);
    end loop;
  end if;
  return n;
end $$;
revoke all on function public.fifty_fifty_premkt(boolean) from public, anon, authenticated;

-- The chart's orange dots: this symbol's 50-50 candles over the last 2 years (the app calls this when a daily chart opens).
create or replace function public.sp_5050_chart(p_sym text)
returns table(d date, day_n int, hi numeric, lo numeric, above_high int, closed_higher int)
language sql stable security definer set search_path to 'public' as $$
  select s.d, s.day_n, s.high, s.low, o.above_high, o.closed_higher
  from sp_5050_scan((now() at time zone 'America/New_York')::date - 740, (now() at time zone 'America/New_York')::date, array[upper(p_sym)]) s
  cross join lateral sp_5050_odds(s.day_n) o order by s.d $$;
revoke all on function public.sp_5050_chart(text) from public, anon;
grant execute on function public.sp_5050_chart(text) to authenticated;

select cron.schedule('fifty-fifty-8pm',    '10 0,1 * * 2-6',  'select public.fifty_fifty_tg()');
select cron.schedule('fifty-fifty-premkt', '15 13,14 * * 1-5', 'select public.fifty_fifty_premkt()');

-- ===================================================================================================================================
-- ===== SEPARATE — DO NOT RUN WITH THE REST. Your decision. Run each statement on its own, only if you approve. ===================
-- Part A.2: remove the daily rows that belong to non-trading days. Counted read-only on 12/1/2026:
--   holiday rows, whole table = 2,088  (11/26/2026 Thanksgiving: 2,067 · 1/1/2024: 6 · 1/1/2025: 4 · 9/1/2025: 4 · 1/1/2026: 5 · 5/25/2026: 1 · 9/7/2026: 1; 2,082 of them in the last 24 months)
--   weekend rows (Saturday / Sunday), whole table = 404  (86 of them in the last 24 months; the oldest is from 1988)
-- 1) holidays — exactly 2,088 rows expected:
-- delete from public.price_history where trading_date in (select d from public.us_market_holidays);
-- 2) weekends — exactly 404 rows expected (the oldest, from 1988, are old imported data):
-- delete from public.price_history where extract(dow from trading_date) in (0, 6);
-- ===================================================================================================================================
