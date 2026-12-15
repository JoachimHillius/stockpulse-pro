-- FIX DAILY OPEN: the daily open was saved as the close, which made fake dojis. NOT applied by Claude: reviewed first, then run in the SQL Editor.
--
-- Cause (found in the data): the close-slot run of mover-scan writes the whole stock list in about 4 minutes, and it took Yahoo's 1-minute chart,
-- which has no regularMarketOpen, and then used the CURRENT PRICE as the open (open = close, high / low from the quote). The price sync's live mode had the same
-- fallback until it was fixed for itself earlier. parse_pending_yahoo_prices_run() has a third copy of the idea: COALESCE(open, market_price).
-- The edge functions are fixed in the same branch (not deployed yet); this file fixes the SQL writer and repairs the rows that are already wrong.
--
-- 1) parse_pending_yahoo_prices_run(): a missing open / high / low is never filled with the market price (the bar is skipped), and a partial bar of today
--    that again shows open = close with a range keeps the open that is already stored.
-- 2) fix_daily_open(): rows of the last 60 days with open = close and high > low get the real open:
--      today's rows      price_live.day_open (when its quote_date is that day), else the 09:30 bar
--      older rows        the open of that day's first regular-session 15-minute bar (09:30 New York) in bars_15m
--    only when the real open differs by more than 0.1% from the stored one, so a real doji (bar open = close) is left alone.
--    high / low are widened to include the new open. Returns how many rows changed.
-- 3) fix_daily_open() runs once, then refresh_single_pattern() recomputes the signals.

create or replace function public.parse_pending_yahoo_prices_run()
returns table(rows_parsed integer, prices_written integer, daily_summaries_updated integer)
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_written int := 0;
  v_updated int := 0;
begin
  -- Parse ALL recent Yahoo chart responses. Deduped by the price_history primary key, so re-parsing is harmless.
  with recent_yahoo as (
    select
      r.id,
      r.content::jsonb as body,
      r.content::jsonb->'chart'->'result'->0->'meta'->>'symbol' as symbol_raw,
      (r.content::jsonb->'chart'->'result'->0->'meta'->>'regularMarketPrice')::numeric as market_price
    from net._http_response r
    where r.created > now() - interval '6 hours'
      and r.status_code = 200
      and r.content_type like 'application/json%'
      and r.content::text like '%"chart"%"result"%'
  ),
  decoded as (
    select
      id,
      case when symbol_raw = '^VIX' then 'VIX' else symbol_raw end as symbol,
      body,
      market_price
    from recent_yahoo where symbol_raw is not null
  ),
  expanded as (
    select
      symbol, market_price,
      body->'chart'->'result'->0->'timestamp' as timestamps,
      body->'chart'->'result'->0->'indicators'->'quote'->0->'open'   as opens,
      body->'chart'->'result'->0->'indicators'->'quote'->0->'high'   as highs,
      body->'chart'->'result'->0->'indicators'->'quote'->0->'low'    as lows,
      body->'chart'->'result'->0->'indicators'->'quote'->0->'close'  as closes,
      body->'chart'->'result'->0->'indicators'->'quote'->0->'volume' as vols
    from decoded
    where body->'chart'->'result'->0->'timestamp' is not null
  ),
  flattened as (
    select
      e.symbol,
      (to_timestamp((e.timestamps->>i)::bigint) at time zone 'America/New_York')::date as trading_date,
      -- open / high / low are REAL values or null: never the market price (a partial bar has no real open)
      (e.opens->>i)::numeric as open,
      (e.highs->>i)::numeric as high,
      (e.lows->>i)::numeric  as low,
      coalesce((e.closes->>i)::numeric, e.market_price) as close,
      coalesce((e.vols->>i)::bigint, 0) as volume,
      row_number() over (partition by e.symbol, (to_timestamp((e.timestamps->>i)::bigint) at time zone 'America/New_York')::date order by i desc) as rn
    from expanded e,
         lateral generate_series(0, jsonb_array_length(e.timestamps) - 1) as i
  ),
  upserted as (
    insert into price_history (symbol, trading_date, open, high, low, close, volume, source)
    select symbol, trading_date, open, high, low, close, volume, 'yahoo'
    from flattened
    where close is not null and open is not null and high is not null and low is not null and rn = 1
    on conflict (symbol, trading_date) do update
      set open = case
                   -- today's partial bar again shows open = close with a range: keep the open that is stored
                   when excluded.trading_date = (now() at time zone 'America/New_York')::date
                    and excluded.open = excluded.close and excluded.high > excluded.low
                   then price_history.open
                   else excluded.open end,
          high = excluded.high, low = excluded.low,
          close = excluded.close, volume = excluded.volume
    returning 1
  )
  select count(*) into v_written from upserted;

  -- Always backfill omen_daily_summary
  with updated as (
    update omen_daily_summary as s
    set open_price = ph.open, close_price = ph.close, updated_at = now()
    from price_history as ph
    where s.symbol = ph.symbol and s.trading_date = ph.trading_date
      and (s.open_price is null or s.close_price is null)
    returning 1
  )
  select count(*) into v_updated from updated;

  return query select v_written, v_written, v_updated;
end;
$function$;

-- 2) the repair. Only rows with open = close and a real range are looked at; p_today only exists so a test can pretend to be another day.
create or replace function public.fix_daily_open(p_today date default (now() at time zone 'America/New_York')::date)
returns integer language plpgsql security definer set search_path = public as $fn$
declare v_live int := 0; v_bar int := 0;
begin
  -- today's rows: price_live.day_open, valid only when its quote_date is that same day
  with fixed as (
    update public.price_history ph
       set open = l.day_open, high = greatest(ph.high, l.day_open), low = least(ph.low, l.day_open)
      from public.price_live l
     where ph.symbol = l.symbol and ph.trading_date = p_today and l.quote_date = ph.trading_date
       and ph.open = ph.close and ph.high > ph.low
       and l.day_open is not null and l.day_open > 0
       and abs(l.day_open - ph.open) / nullif(ph.open, 0) > 0.001
    returning 1)
  select count(*) into v_live from fixed;

  -- every day in the last 60 days (today's rows that day_open could not fix too): the open of the 09:30 New York bar
  with fixed as (
    update public.price_history ph
       set open = b.o::numeric, high = greatest(ph.high, b.o::numeric), low = least(ph.low, b.o::numeric)
      from public.bars_15m b
     where ph.trading_date >= p_today - 60 and ph.trading_date <= p_today
       and ph.open = ph.close and ph.high > ph.low
       and b.symbol = ph.symbol
       and (b.ts at time zone 'America/New_York')::date = ph.trading_date
       and (b.ts at time zone 'America/New_York')::time = time '09:30'
       and b.o > 0
       and abs(b.o::numeric - ph.open) / nullif(ph.open, 0) > 0.001
    returning 1)
  select count(*) into v_bar from fixed;

  return v_live + v_bar;
end $fn$;

revoke all on function public.fix_daily_open(date) from public, anon, authenticated;
grant execute on function public.fix_daily_open(date) to service_role;

-- 3) repair once, then recompute the Single Pattern signals from the corrected candles. The first query returns the number of rows changed.
select public.fix_daily_open() as rows_changed;
select public.refresh_single_pattern();

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select trading_date, count(*) filter (where open = close and high > low) as same_open_close, count(*) from public.price_history
--    where trading_date >= current_date - 5 group by 1 order by 1 desc;          -- much lower than before (real dojis stay)
--    select symbol, open, high, low, close from public.price_history where symbol = 'BSX' and trading_date = (now() at time zone 'America/New_York')::date;
