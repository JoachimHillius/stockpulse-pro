-- 15-minute bars, saved every night (4:00 AM - 8:00 PM New York, premarket + regular + after-hours), for later backtests of intraday rules.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor.
--  * bars_15m        the bars (lean: ~5 GB a year). Written only by the bars-15m-sync edge function (service role).
--  * bars_15m_state  one row per stock on the list: active, last bar saved, last try / last success, last error.
--  * bars_15m_universe_refresh()  the list = listed stocks trading $1M+ a day (30 days) and last close >= $0.025, plus the MAG 7+ list. Bars and state rows are never deleted.
--  * bars_15m_list(n)  the next stocks to fetch tonight; it also claims them (last_try) so overlapping runs never take the same stock.
--  * bars_15m_kick()   every minute 21:00-00:59 New York while something is due: starts the edge function.
--  Cron (UTC): bars-15m-sync '* 2-5 * * *' (the New York time check inside the kick handles summer / winter time) · bars-15m-universe Sundays 01:17.

create table if not exists public.bars_15m (
  symbol text not null,
  ts timestamptz not null,   -- start of the 15-minute bar
  o real not null, h real not null, l real not null, c real not null,
  v bigint,
  primary key (symbol, ts)
);

create table if not exists public.bars_15m_state (
  symbol text primary key,
  active boolean not null default true,
  last_ts timestamptz,    -- start of the newest bar saved
  last_try timestamptz,   -- last time the stock was handed to a run (the claim)
  last_ok timestamptz,    -- last successful sync
  error text,
  added_at timestamptz default now()
);

-- Only an admin may read; nobody signed in through the app can write (the edge function writes with the service role).
alter table public.bars_15m enable row level security;
alter table public.bars_15m_state enable row level security;
revoke all on public.bars_15m, public.bars_15m_state from public, anon, authenticated;
grant select on public.bars_15m, public.bars_15m_state to authenticated;
drop policy if exists admin_read on public.bars_15m;
drop policy if exists admin_read on public.bars_15m_state;
create policy admin_read on public.bars_15m for select to authenticated using (public.sp_is_admin());
create policy admin_read on public.bars_15m_state for select to authenticated using (public.sp_is_admin());

-- The cut-off for "synced tonight": 04:00 New York on the night's date. The night's date = New York time minus 4 hours, so 21:00-00:59 is one night.
-- A stock synced 21:30 (or 00:15) tonight is after the cut-off (not due again tonight, nor after midnight); one synced at 23:00 or 00:30
-- last night is before tomorrow night's cut-off (due again).
create or replace function public.bars_15m_due_since(p_now timestamptz default now()) returns timestamptz
language sql immutable set search_path to 'public' as $$
  select ((((p_now at time zone 'America/New_York') - interval '4 hours')::date::timestamp) + interval '4 hours') at time zone 'America/New_York' $$;
revoke all on function public.bars_15m_due_since(timestamptz) from public, anon, authenticated;

-- THE rule for "this stock is due" (bars_15m_list and bars_15m_kick both use it; the active flag is checked by the caller):
--  * not synced tonight yet (last_ok before the cut-off) and not handed to a run in the last 10 minutes, AND
--  * never synced (last_ts null), OR the newest SPY trading day is after the New York date of its newest saved bar.
--    So weekends and holidays (no new SPY day) do nothing, and the first 60-day run happens because every stock starts never synced.
create or replace function public.bars_15m_due(p_last_ts timestamptz, p_last_ok timestamptz, p_last_try timestamptz, p_now timestamptz default now()) returns boolean
language sql stable set search_path to 'public' as $$
  select (p_last_ok is null or p_last_ok < bars_15m_due_since(p_now))
     and (p_last_try is null or p_last_try < p_now - interval '10 minutes')
     and (p_last_ts is null or (select max(trading_date) from price_history where symbol = 'SPY') > (p_last_ts at time zone 'America/New_York')::date) $$;
revoke all on function public.bars_15m_due(timestamptz, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;

create or replace function public.bars_15m_universe_refresh() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare v_active integer;
begin
  drop table if exists _bars_want;
  create temp table _bars_want on commit drop as
    select symbol from (
      select ph.symbol from price_history ph join market_symbols m on m.symbol = ph.symbol
       where ph.trading_date >= current_date - 30
       group by ph.symbol
      having avg(ph.close * ph.volume) >= 1000000
         and (array_agg(ph.close order by ph.trading_date desc))[1] >= 0.025
      union
      select symbol from sp_compare where list = 'mag7'   -- MAG 7+, whatever its volume
    ) w;
  insert into bars_15m_state (symbol) select symbol from _bars_want on conflict (symbol) do nothing;
  update bars_15m_state s set active = true where not s.active and s.symbol in (select symbol from _bars_want);
  update bars_15m_state s set active = false where s.active and s.symbol not in (select symbol from _bars_want);
  select count(*) into v_active from bars_15m_state where active;
  return v_active;
end $$;
revoke all on function public.bars_15m_universe_refresh() from public, anon, authenticated;

-- Claims up to p_n stocks in one statement: never synced first, then oldest last_ok, then symbol.
create or replace function public.bars_15m_list(p_n integer default 30, p_now timestamptz default now()) returns table(symbol text, last_ts timestamptz)
language plpgsql security definer set search_path to 'public' as $$
begin
  return query
  with pick as (
    select s.symbol, row_number() over (order by (s.last_ok is not null), s.last_ok, s.symbol) rn
      from bars_15m_state s
     where s.active and bars_15m_due(s.last_ts, s.last_ok, s.last_try, p_now)
     order by 2 limit p_n),
  claimed as (
    update bars_15m_state s set last_try = p_now
      from pick where s.symbol = pick.symbol
       and (s.last_try is null or s.last_try < p_now - interval '10 minutes')   -- a run that claimed it a moment ago wins
    returning s.symbol, s.last_ts, pick.rn)
  select c.symbol, c.last_ts from claimed c order by c.rn;
end $$;
revoke all on function public.bars_15m_list(integer, timestamptz) from public, anon, authenticated;

-- Same start-up as float_sync_kick(): the key is read from an existing server function. The project address is read from there too, so it is not written here.
create or replace function public.bars_15m_kick(p_now timestamptz default now()) returns void
language plpgsql security definer set search_path to 'public' as $$
declare v_et timestamp := p_now at time zone 'America/New_York'; v_def text; v_key text; v_url text;
begin
  if extract(hour from v_et) not in (21, 22, 23, 0) then return; end if;
  if not exists (select 1 from bars_15m_state s   -- read-only: the same rule as bars_15m_list, without claiming
                  where s.active and bars_15m_due(s.last_ts, s.last_ok, s.last_try, p_now)) then return; end if;
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/bars-15m-sync',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
end $$;
revoke all on function public.bars_15m_kick(timestamptz) from public, anon, authenticated;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('bars-15m-sync', 'bars-15m-universe');
  perform cron.schedule('bars-15m-sync', '* 2-5 * * *', 'select public.bars_15m_kick()');
  perform cron.schedule('bars-15m-universe', '17 1 * * 0', 'select public.bars_15m_universe_refresh()');
end $$;

-- tonight's list
select public.bars_15m_universe_refresh();
