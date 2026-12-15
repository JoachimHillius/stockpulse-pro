-- FIX CLOSE OF 2026-12-14: 811 daily bars held an intraday price as their close (mover-scan wrote it; the price sync that normally replaces it with Yahoo's
-- final daily bar was stuck). NOT applied by Claude: reviewed first, then run in the SQL Editor.
--
-- Rule: for trading_date 2026-12-14, where price_live holds the official regular close of that same day (quote_date = 2026-12-14, price > 0) and the stored close
-- differs by more than 0.5%, the close becomes price_live.price; high / low are widened so they still contain the close; volume never goes down.
-- The fixed price sync rewrites these rows from Yahoo's final daily bars as well; this only makes them right immediately.
-- fix_close_for_day() returns how many rows changed. p_day is a parameter only so a test can use made-up dates.

create or replace function public.fix_close_for_day(p_day date)
returns integer language plpgsql security definer set search_path = public as $fn$
declare v_rows int := 0;
begin
  with fixed as (
    update public.price_history ph
       set close  = l.price,
           high   = greatest(ph.high, l.price),
           low    = least(ph.low, l.price),
           volume = greatest(ph.volume, l.volume),
           fetched_at = now()
      from public.price_live l
     where ph.symbol = l.symbol and ph.trading_date = p_day
       and l.quote_date = p_day and l.price > 0
       and abs(l.price - ph.close) / nullif(ph.close, 0) > 0.005
    returning 1)
  select count(*) into v_rows from fixed;
  return v_rows;
end $fn$;

revoke all on function public.fix_close_for_day(date) from public, anon, authenticated;
grant execute on function public.fix_close_for_day(date) to service_role;

-- repair once (the first query returns the number of rows changed), then recompute the Single Pattern signals from the corrected candles
select public.fix_close_for_day(date '2026-12-14') as rows_changed;
select public.refresh_single_pattern();

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select count(*) from public.price_history h join public.price_live l on l.symbol = h.symbol and l.quote_date = h.trading_date
--     where h.trading_date = date '2026-12-14' and l.price > 0 and abs(l.price - h.close) / nullif(h.close, 0) > 0.005;     -- 0 (before: 811)
