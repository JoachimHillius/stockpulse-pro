-- ETFs TAB: "Scan failed: statement timeout" on a single ticker (STEP 330). NOT applied by Claude: reviewed first, then run in the SQL Editor. Safe to run again.
--
-- Cause: the first step of etf_eod_scan asked for the newest trading date with
--     select max(h.trading_date) from price_history h join etf_symbols e on e.symbol = h.symbol where h.trading_date <= ...
-- and the planner read the whole price_history table (about 11 million rows, 6 to 7 seconds). The page role has an 8-second limit, so a ticker that was not
-- already in memory (TSLL) timed out.
-- Fix: the same date, found with one index lookup per ETF (the newest row of each ETF symbol, using the (symbol, trading_date) index), then the largest of those.
-- Nothing else changes: same signature, same columns in the same order, same meaning, same security (SECURITY DEFINER, search_path public, run by signed-in users and the server).
-- All 791 ETF rows (active or not) are still asked, exactly as the old join did, so the date is the same one.

create or replace function public.etf_eod_scan(p_n integer default 500, p_d date default null, p_syms text[] default null)
returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, d date, name text, leverage numeric, direction text, underlying text, kind text, und_px numeric, und_chg numeric)
language sql stable security definer set search_path to 'public' as $function$
  with t as (select max(z.d) d from etf_symbols e
              cross join lateral (select h.trading_date d from price_history h where h.symbol = e.symbol
                                    and h.trading_date <= coalesce(p_d, (now() at time zone 'America/New_York')::date)
                                  order by h.trading_date desc limit 1) z),
  ph as (
    select p.symbol, p.close, p.volume::numeric volume, t.d,
      (select q.close from price_history q where q.symbol = p.symbol and q.trading_date < t.d and q.close > 0 order by q.trading_date desc limit 1) pc,
      (select avg(z.volume) from (select q.volume from price_history q where q.symbol = p.symbol and q.trading_date < t.d order by q.trading_date desc limit 20) z) av
    from price_history p join etf_symbols e on e.symbol = p.symbol and e.active cross join t
    where p.trading_date = t.d and p.close > 0 and (p_syms is null and p.close * p.volume >= 1000000 or p.symbol = any(p_syms))),
  x as (
    select ph.*, e.name, e.leverage, e.direction, e.underlying, e.kind,
      (ph.close / nullif(ph.pc, 0) - 1) * 100 dchg,
      u.close uclose, (u.close / nullif((select q.close from price_history q where q.symbol = e.underlying and q.trading_date < ph.d and q.close > 0
                                           order by q.trading_date desc limit 1), 0) - 1) * 100 uchg
    from ph join etf_symbols e on e.symbol = ph.symbol
    left join price_history u on u.symbol = e.underlying and u.trading_date = ph.d)
  select x.symbol, x.close, round(x.dchg, 1), x.volume, round(x.volume / nullif(x.av, 0), 1), round(x.close * x.volume),
    round(least(abs(coalesce(x.dchg, 0)), 30) * 2 + least(coalesce(x.volume / nullif(x.av, 0), 0), 10) * 4, 1),
    null::text, x.d, x.name, x.leverage, x.direction, x.underlying, x.kind, x.uclose, round(x.uchg, 1)
  from x
  order by x.dchg desc nulls last, x.symbol
  limit greatest(1, least(p_n, 1000))
$function$;

-- the grants stay as they are (create or replace keeps them); stated again so a fresh database ends up the same
revoke all on function public.etf_eod_scan(integer, date, text[]) from public, anon;
grant execute on function public.etf_eod_scan(integer, date, text[]) to authenticated, service_role;

-- ── Verification (read-only) ───────────────────────────────────────────────────────────────────────
--    explain (analyze, timing, costs off) select * from public.etf_eod_scan(1, null, array['TSLL']);     -- about 30 ms (was 6 to 7 s)
--    explain (analyze, timing, costs off) select * from public.etf_eod_scan(20, null, null);              -- about 50 ms
--    select has_function_privilege('anon', 'public.etf_eod_scan(integer,date,text[])', 'execute');         -- false
