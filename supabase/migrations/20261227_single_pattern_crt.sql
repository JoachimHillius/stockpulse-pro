-- CRT (Candle Range Theory, daily) on Single Pattern signals. NOT applied yet.
-- CRT = the signal candle's LOW is below the previous day's low AND its CLOSE is back above the previous day's low
--       and below the previous day's high. CRT target = the previous day's high.
-- One place for the rule: refresh_single_pattern() below. The page only reads crt / crt_target / crt_prev_low.
-- Equal does not count: low = yesterday's low is not CRT, close = yesterday's low is not CRT.

alter table public.single_pattern
  add column if not exists crt boolean not null default false,
  add column if not exists crt_target numeric,
  add column if not exists crt_prev_low numeric;

CREATE OR REPLACE FUNCTION public.refresh_single_pattern()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET statement_timeout TO '240s'
AS $function$
-- "Single Pattern", signals in the last 10 trading days. Exchange-listed stocks only (market_symbols). One row per stock per tier.
--  PENNY (unchanged rules) = close $0.40 - $10 and >= $1M traded · 3 straight down closes before the signal day ·
--          close in the top 25% of the day's range · lower wick >= 2x body · volume > 50-day average.
--  LARGE (Matt Monaco's rules, 11/18) = close >= $10, >= $5M traded, listed options (optionable_symbols, CBOE) ·
--          5 straight down closes before the signal day · doji: body <= 10% of the day's range (bull or bear) · volume > 20-day average.
--          NEAR (near = true) = every Large rule except the doji: body up to 30% on a red candle, up to 20% on a green one, and not up 3%+ on the day; a real signal wins over a near one.
--  Plan: entry = signal close (last hour) · target = close + 2 x ATR(10) (hit = intraday high) · stop = a CLOSE below the signal low.
--  (a stop needs a finished day: today's bar counts only after 4:00 PM ET)
--  Status: target hit / stop hit (with the date, whichever came first) · working = signal today or the day before · open otherwise.
--          best_pct / best_date = highest high since the signal vs the entry.
--  CRT (daily): signal low < previous day's low AND signal close > previous day's low AND signal close < previous day's high.
--          crt_target = the previous day's high · crt_prev_low = the previous day's low (for the tooltip).
declare v_from date; v_prev date; n int;
begin
  select min(trading_date) into v_from from (select trading_date from price_history where symbol = 'SPY' order by trading_date desc limit 10) x;
  select min(trading_date) into v_prev from (select trading_date from price_history where symbol = 'SPY' order by trading_date desc limit 2) x;

  create temp table _a on commit drop as
  with a as (
    select symbol, trading_date d, open o, high h, low l, close c, volume v,
      lag(close,1) over w c1, lag(close,2) over w c2, lag(close,3) over w c3, lag(close,4) over w c4, lag(close,5) over w c5, lag(close,6) over w c6,
      lag(low,1) over w l1, lag(high,1) over w h1
    from price_history
    where trading_date >= current_date - 130 and symbol in (select symbol from market_symbols)
    window w as (partition by symbol order by trading_date)),
  b as (select *, greatest(h-l, abs(h-c1), abs(l-c1)) tr,
      avg(v) over (partition by symbol order by d rows between 50 preceding and 1 preceding) av50,
      avg(v) over (partition by symbol order by d rows between 20 preceding and 1 preceding) av20 from a)
  select *, avg(tr) over (partition by symbol order by d rows between 9 preceding and current row) atr from b;

  create temp table _sig on commit drop as
  select distinct on (tier, symbol) * from (
    select 'penny'::text tier, false is_near, x.* from _a x
    where d >= v_from and h > l and c1 > 0 and av50 > 0
      and c >= 0.40 and c < 10 and c * v >= 1000000 and c4 > c3 and c3 > c2 and c2 > c1
      and (c - l) / (h - l) >= 0.75
      and (least(o, c) - l) >= 2 * greatest(abs(c - o), (h - l) * 0.05)
      and v > av50
    union all
    select 'large'::text tier, abs(c - o) > 0.10 * (h - l) is_near, x.* from _a x
    where d >= v_from and h > l and c1 > 0 and av20 > 0
      and c >= 10 and c * v >= 5000000
      and c6 > c5 and c5 > c4 and c4 > c3 and c3 > c2 and c2 > c1
      and v > av20
      and (abs(c - o) <= 0.10 * (h - l) or (c < o and abs(c - o) <= 0.30 * (h - l)) or (c >= o and abs(c - o) <= 0.20 * (h - l)))
      and (abs(c - o) <= 0.10 * (h - l) or c < c1 * 1.03)   -- a NEAR candle up 3%+ on the day = already moving, too late
      and not (d = current_date and o = c)   -- stale intraday bar (open not loaded yet)
      and exists (select 1 from optionable_symbols os where os.symbol = x.symbol)
  ) s
  order by tier, symbol, is_near, d desc;

  delete from single_pattern;
  insert into single_pattern (tier, symbol, signal_date, name, exchange, open, high, low, close, prev_close, close_pos, vol_x,
     prior3d_pct, dip_pct, day_chg_pct, dollar_vol, atr, target, stop, last_close, last_date, since_pct, status, updown, down5, rsi_signal, rsi10, computed_at, sector,
     target_date, stop_date, best_pct, best_date, body_pct, near, crt, crt_target, crt_prev_low)
  select s.tier, s.symbol, s.d, m.name, m.exchange, s.o, s.h, s.l, s.c, s.c1,
    round((s.c - s.l) / (s.h - s.l) * 100), round(s.v / case when s.tier = 'large' then s.av20 else s.av50 end, 2),
    round((s.c1 / s.c4 - 1) * 100, 1), round((s.l / s.c1 - 1) * 100, 1), round((s.c / s.c1 - 1) * 100, 1), round(s.c * s.v),
    round(s.atr, 4), round(s.c + 2 * s.atr, 4), s.l,
    lt.c, lt.d, round((lt.c / s.c - 1) * 100, 1),
    case when ev.first_target is not null and (ev.first_stop is null or ev.first_target <= ev.first_stop) then 'target hit'
         when ev.first_stop is not null then 'stop hit'
         when s.d >= v_prev then 'working' else 'open' end,
    ud.updown, ud.down5, rs.rsi_signal, rs.rsi10, now(), public.sp_sector(s.symbol),
    case when ev.first_target is not null and (ev.first_stop is null or ev.first_target <= ev.first_stop) then ev.first_target end,
    case when ev.first_stop is not null and (ev.first_target is null or ev.first_stop < ev.first_target) then ev.first_stop end,
    round((bx.hh / s.c - 1) * 100, 1), bx.hd, round(abs(s.c - s.o) / (s.h - s.l) * 100, 1), s.is_near,
    coalesce(s.l < s.l1 and s.c > s.l1 and s.c < s.h1, false),
    case when s.l < s.l1 and s.c > s.l1 and s.c < s.h1 then s.h1 end,
    case when s.l < s.l1 and s.c > s.l1 and s.c < s.h1 then s.l1 end
  from _sig s
  join market_symbols m on m.symbol = s.symbol
  cross join lateral (select x.c, x.d from _a x where x.symbol = s.symbol order by x.d desc limit 1) lt
  cross join lateral (select min(x.d) filter (where x.h >= s.c + 2 * s.atr) first_target, min(x.d) filter (where x.c < s.l and (x.d < (now() at time zone 'America/New_York')::date or (now() at time zone 'America/New_York')::time >= '16:00')) first_stop
                      from _a x where x.symbol = s.symbol and x.d > s.d) ev
  left join lateral (select x.h hh, x.d hd from _a x where x.symbol = s.symbol and x.d > s.d order by x.h desc, x.d limit 1) bx on true
  cross join lateral (select string_agg(case when z.c > z.pc then 'U' when z.c < z.pc then 'D' else '=' end, '' order by z.d) updown,
                             count(*) filter (where z.c < z.pc and z.d < s.d) down5
                      from (select x.d, x.c, x.c1 pc from _a x where x.symbol = s.symbol and x.d <= s.d order by x.d desc limit 6) z) ud
  cross join lateral (select max(r.rsi) filter (where r.d = s.d) rsi_signal,
                             jsonb_agg(jsonb_build_object('d', r.d, 'v', r.rsi) order by r.d) rsi10
                      from (select * from public.rsi_series(s.symbol, 400) q order by q.d desc limit 10) r) rs;
  get diagnostics n = row_count;
  return n;
end $function$;

-- Rows already in the table get the same answer now, so the page does not wait for the next refresh.
update public.single_pattern sp
   set crt = (sp.low < q.plow and sp.close > q.plow and sp.close < q.phigh),
       crt_target = case when sp.low < q.plow and sp.close > q.plow and sp.close < q.phigh then q.phigh end,
       crt_prev_low = case when sp.low < q.plow and sp.close > q.plow and sp.close < q.phigh then q.plow end
  from (select s2.tier, s2.symbol, p.low plow, p.high phigh
          from public.single_pattern s2
          cross join lateral (select ph.low, ph.high from public.price_history ph
                               where ph.symbol = s2.symbol and ph.trading_date < s2.signal_date
                               order by ph.trading_date desc limit 1) p) q
 where q.tier = sp.tier and q.symbol = sp.symbol;
