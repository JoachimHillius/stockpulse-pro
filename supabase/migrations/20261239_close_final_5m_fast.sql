-- NOT APPLIED YET — Joachim runs this after reviewing it. (STEP 281)
-- No keys, tokens or project addresses in this file.
--
-- PART A  Daily closes must be the real 4 PM close.
--   Before: the evening reset only re-queued symbols whose latest_date was before today. A symbol synced during the day already had
--   latest_date = today, so it was never queued again and kept its intraday price as the day's close.
--   Now: after 16:05 New York time of the trading day being closed out, a symbol goes back to 'pending' when
--     (a) it has no bar for that day yet (this includes 'partial' rows), or
--     (b) it has the bar, but its last sync ran before 16:05 (or the bar came from a live quote), so the close may still be intraday.
--   A symbol synced after 16:05 is final and is left alone, so every symbol is re-synced once, not forever.
--   Which timestamp: price_history.fetched_at is NOT touched by the daily sync's upsert (only by the live writers), so it can't tell
--   "final" from "intraday". price_sync_status.last_synced_at is written by every sync run, so that is the one used.
--   The trading day is SPY's newest price_history date (not the calendar date), so a run after midnight New York still finishes the right day.
--   The cron schedule and the three New York run times (16:05, 18:00, 20:00) are unchanged.
--
-- PART B  The 5-minute bars job timed out: bars_5m_list called bars_5m_keep_days for each symbol (~7 s each, 30 at a time).
--   Now keep_days is stored in bars_5m_state and computed once for the whole universe by bars_5m_universe_refresh (cron bars-5m-universe).
--   bars_5m_list only reads the stored value.

-- ===== Part A: the reset =====
create or replace function public.daily_price_sync_reset(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_et      timestamp   := p_now at time zone 'America/New_York';
  v_minutes integer     := extract(hour from v_et)::int * 60 + extract(minute from v_et)::int;
  v_day     date;          -- the trading day that is being closed out
  v_cut     timestamptz;   -- 16:05 New York on that day: a sync that ran before this may hold an intraday price
  v_count   integer;
begin
  if extract(isodow from v_et) > 5 then return 0; end if;                          -- weekend
  if not (v_minutes between 16*60+5 and 16*60+9
       or v_minutes between 18*60   and 18*60+4
       or v_minutes between 20*60   and 20*60+4) then return 0; end if;            -- not one of the three run times

  select max(trading_date) into v_day from price_history where symbol = 'SPY';     -- after midnight New York this is still the day that just ended
  if v_day is null then return 0; end if;
  v_cut := (v_day + time '16:05') at time zone 'America/New_York';
  if p_now < v_cut then return 0; end if;                                          -- that session is not over yet

  update price_sync_status
  set last_status = 'pending'
  where last_status is distinct from 'pending'
    and not (last_status = 'error' and coalesce(fail_streak, 0) >= 5)
    and (latest_date is null
         or latest_date < v_day                                                    -- no bar for the day yet (also 'partial')
         or (latest_date = v_day and (last_synced_at is null or last_synced_at < v_cut or error_message = 'live_quote')));   -- bar from before the close
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.daily_price_sync_reset(timestamptz) from public, anon, authenticated;

-- ===== Part B: keep_days stored once =====
alter table public.bars_5m_state add column if not exists keep_days date[];
alter table public.bars_5m_state add column if not exists keep_days_at timestamptz;

-- The same rule as bars_5m_keep_days (1 trading day before to 3 trading days after each runner day of the last 60 days,
-- plus the days of the last runner / fast alerts), for ALL symbols in one pass over runner_day_rows.
create or replace function public.bars_5m_keep_days_all(p_now timestamptz default now())
returns table(symbol text, keep_days date[])
language sql stable security definer set search_path to 'public' as $$
  with cal as (select trading_date dd, (row_number() over (order by trading_date))::integer i from price_history where symbol = 'SPY'),
  rd as (
    select r.symbol, r.d from runner_day_rows(p_now::date - 60) r where r.is_runner
    union select a.symbol, a.d from runner_alerts a where a.d >= (p_now at time zone 'America/New_York')::date - 1
    union select f.symbol, (f.at at time zone 'America/New_York')::date from fast_alerts f where f.at >= p_now - interval '2 days'),
  days as (
    select rd.symbol, c2.dd from rd join cal c1 on c1.dd = rd.d join cal c2 on c2.i between c1.i - 1 and c1.i + 3
    union select rd.symbol, rd.d from rd)
  select days.symbol, array_agg(distinct days.dd order by days.dd) from days group by days.symbol $$;

create or replace function public.bars_5m_universe_refresh() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare v_active integer;
begin
  drop table if exists _b5_keep;
  create temp table _b5_keep on commit drop as select k.symbol, k.keep_days from public.bars_5m_keep_days_all(now()) k;   -- one pass, not one per symbol
  insert into bars_5m_state (symbol) select symbol from _b5_keep on conflict (symbol) do nothing;
  update bars_5m_state s set active = true where not s.active and s.symbol in (select symbol from _b5_keep);
  update bars_5m_state s set active = false where s.active and s.symbol not in (select symbol from _b5_keep);
  update bars_5m_state s set keep_days = coalesce((select k.keep_days from _b5_keep k where k.symbol = s.symbol), '{}'::date[]), keep_days_at = now()
   where s.active;
  select count(*) into v_active from bars_5m_state where active;
  return v_active;
end $$;

-- Claims up to p_n stocks in one statement (never synced first, then oldest last_ok, then symbol), exactly as before,
-- but keep_days now comes from the stored column: no per-symbol calculation any more.
create or replace function public.bars_5m_list(p_n integer default 30, p_now timestamptz default now()) returns table(symbol text, last_ts timestamptz, keep_days date[])
language plpgsql security definer set search_path to 'public' as $$
begin
  return query
  with pick as (
    select s.symbol, row_number() over (order by (s.last_ok is not null), s.last_ok, s.symbol) rn
      from bars_5m_state s
     where s.active and bars_15m_due(s.last_ts, s.last_ok, s.last_try, p_now)
     order by 2 limit p_n),
  claimed as (
    update bars_5m_state s set last_try = p_now
      from pick where s.symbol = pick.symbol
       and (s.last_try is null or s.last_try < p_now - interval '10 minutes')   -- a run that claimed it a moment ago wins
    returning s.symbol, s.last_ts, s.keep_days, pick.rn)
  select c.symbol, c.last_ts, coalesce(c.keep_days, '{}'::date[]) from claimed c order by c.rn;
end $$;

revoke all on function public.bars_5m_keep_days_all(timestamptz) from public, anon, authenticated;
revoke all on function public.bars_5m_universe_refresh() from public, anon, authenticated;
revoke all on function public.bars_5m_list(integer, timestamptz) from public, anon, authenticated;

-- Fill keep_days for the current universe now, so tonight's 5-minute run does not wait for the 04:50 UTC refresh (takes ~15 seconds).
select public.bars_5m_universe_refresh();
