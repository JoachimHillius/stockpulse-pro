-- ALREADY APPLIED — do not run again. (STEP 286: applied to live Supabase and tested for EST, EDT, weekend, holiday guard and repeat calls.)
-- Part A: reliable evening price sync at 4:05 / 6:00 / 8:00 PM New York time (EST and EDT).
-- Part B: price_live gets today's open / high / low + the quote's trading date, so charts can draw a live candle.
-- No keys, tokens or URLs in this file.

-- ===== Part B: new price_live columns (price-scan fills them every 5 minutes) =====
ALTER TABLE public.price_live
  ADD COLUMN IF NOT EXISTS day_open   numeric,
  ADD COLUMN IF NOT EXISTS day_high   numeric,
  ADD COLUMN IF NOT EXISTS day_low    numeric,
  ADD COLUMN IF NOT EXISTS quote_date date;   -- New York trading date of Yahoo's regularMarketTime

-- ===== Part A.1 + A.2: the reset function =====
-- Old one only re-queued symbols synced more than 20 hours ago, so symbols synced overnight by the 3-minute job were skipped.
-- New one: every symbol whose latest_date is before today's completed session goes back to 'pending', whatever last_synced_at says.
-- Symbols in 'error' with a high fail_streak (5+, same as the sync function's dead_after) stay skipped.
-- It acts only on a New York weekday at 16:05-16:09, 18:00-18:04 or 20:00-20:04 (cron fires on a superset of UTC times, DST-proof).
-- Market holiday guard: if SPY's quote is dated before today, today was not a trading day -> do nothing.
-- p_now exists only so the time gate can be tested with fixed times; cron calls it with no arguments.
DROP FUNCTION IF EXISTS public.daily_price_sync_reset();

CREATE OR REPLACE FUNCTION public.daily_price_sync_reset(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_et      timestamp := p_now AT TIME ZONE 'America/New_York';
  v_today   date      := v_et::date;
  v_minutes integer   := EXTRACT(hour FROM v_et)::int * 60 + EXTRACT(minute FROM v_et)::int;
  v_spy     date;
  v_count   integer;
BEGIN
  IF EXTRACT(isodow FROM v_et) > 5 THEN RETURN 0; END IF;                          -- weekend
  IF NOT (v_minutes BETWEEN 16*60+5 AND 16*60+9
       OR v_minutes BETWEEN 18*60   AND 18*60+4
       OR v_minutes BETWEEN 20*60   AND 20*60+4) THEN RETURN 0; END IF;            -- not one of the three run times

  SELECT quote_date INTO v_spy FROM price_live WHERE symbol = 'SPY';
  IF v_spy IS NOT NULL AND v_spy < v_today THEN RETURN 0; END IF;                 -- market holiday

  UPDATE price_sync_status
  SET last_status = 'pending'
  WHERE (latest_date IS NULL OR latest_date < v_today)
    AND last_status IS DISTINCT FROM 'pending'
    AND NOT (last_status = 'error' AND COALESCE(fail_streak, 0) >= 5);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.daily_price_sync_reset(timestamptz) FROM PUBLIC, anon, authenticated;

-- Replace the old "daily-price-sync-reset" job (15 21 * * 1-5). Every 5 minutes in the UTC evening window, Mon-Sat UTC
-- (a Friday-evening ET run lands on Saturday UTC). The function above decides.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'daily-price-sync-reset') THEN PERFORM cron.unschedule('daily-price-sync-reset'); END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'daily-price-sync-reset-b') THEN PERFORM cron.unschedule('daily-price-sync-reset-b'); END IF;
END $$;
SELECT cron.schedule('daily-price-sync-reset',   '*/5 20-23 * * 1-5', 'SELECT public.daily_price_sync_reset();');   -- 20:00-23:55 UTC Mon-Fri
SELECT cron.schedule('daily-price-sync-reset-b', '*/5 0-1 * * 2-6',   'SELECT public.daily_price_sync_reset();');   -- 00:00-01:55 UTC Tue-Sat

-- ===== Part A.3: one-time fix for the 2026-11-30 gap =====
UPDATE price_sync_status
SET last_status = 'pending'
WHERE symbol IN (SELECT symbol FROM scanner_watchlist)
  AND (latest_date IS NULL OR latest_date < DATE '2026-11-30')
  AND NOT (last_status = 'error' AND COALESCE(fail_streak, 0) >= 5);
