-- FIND BIG MOVERS FASTER AROUND THE CLOSE AND IN PRE-MARKET (STEP 302).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. Safe to run again. Deploy the new fast-scan as well (the first-sighting alert is there).
--
-- Today fast_promote() runs every 5 minutes (jobs fast-promote-a / fast-promote-b, minutes 2, 7, 12 ...). A stock that jumps right after a run
-- is not on the 1-minute list for up to 5 minutes. In two windows (New York time, weekdays) it now also runs in between, every minute:
--     3:55 PM - 8:00 PM (the close and the whole after-hours session)      4:00 AM - 9:35 AM (pre-market and the open)
-- The two old jobs are NOT touched: the 5-minute rhythm is the same all day. The extra minutes do two cheap things, both inside the database:
--   1) fast_promote_quick(): the same test as fast_promote() (moved $0.05 / 1% against the last 5-minute snapshot), without writing the snapshot.
--      The prices it reads (price_live / market_live) are refreshed about every 5 minutes, so this only helps right after a refresh.
--   2) fast_promote_movers(): stocks the movers run (vol_accum, refreshed every 2 minutes) saw 15%+ away from the previous close in the last 4 minutes
--      go on the 1-minute list. This is what finds a spike 1-2 minutes after it starts, with no new market-data call at all.
-- Nothing here calls Yahoo or Nasdaq. fast-scan then prices the longer list: one more quote request per minute only when the list crosses a multiple of 100.

-- the stocks the movers run saw far from the previous close, put on the 1-minute list (never removes or changes anything already on it)
create or replace function public.fast_promote_movers() returns integer
language plpgsql security definer set search_path = public as $fn$
declare v_n int;
begin
  insert into public.fast_watch (symbol, reason)
  select v.symbol, 'mover ' || round(v.pct)::text || '% (volume run)'
    from public.vol_accum v
   where v.d = (now() at time zone 'America/New_York')::date
     and v.updated_at > now() - interval '4 minutes'
     and v.px >= 0.10 and abs(v.pct) >= 15
     and v.symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'
  on conflict (symbol) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

-- fast_promote() without its housekeeping: only adds stocks that moved against the last 5-minute snapshot (fast_prev5), never drops or rewrites it
create or replace function public.fast_promote_quick() returns integer
language plpgsql security definer set search_path = public as $fn$
declare v_add int;
begin
  create temp table _q on commit drop as
  select distinct on (symbol) symbol, px from (
    select p.symbol, case when p.market_state in ('PRE','POST','POSTPOST') and p.ext_price is not null then p.ext_price else p.price end px,
           p.volume vol, p.updated_at u, p.market_state st
      from public.price_live p where p.updated_at > now() - interval '10 minutes'
    union all
    select m.symbol, case when m.market_state in ('PRE','POST','POSTPOST') and m.ext_price is not null then m.ext_price else m.price end,
           m.volume, m.updated_at, m.market_state
      from public.market_live m where m.updated_at > now() - interval '10 minutes') x
  where px is not null and px >= 0.10 and (coalesce(st, '') in ('PRE','POST','POSTPOST') or px * coalesce(vol, 0) >= 250000)
  order by symbol, u desc;
  insert into public.fast_watch (symbol, reason)
  select c.symbol, case when c.px < 10 then 'moved ' || round(abs(c.px - p.px), 2)::text || ' in 5 min' else 'moved ' || round(abs(c.px / p.px - 1) * 100, 1)::text || '% in 5 min' end
    from _q c join public.fast_prev5 p using (symbol)
   where p.at > now() - interval '9 minutes' and p.px > 0
     and ((c.px < 10 and abs(c.px - p.px) > 0.05) or (c.px >= 10 and abs(c.px / p.px - 1) >= 0.01))
  on conflict (symbol) do update set last_move_at = now(), reason = case when public.fast_watch.reason = 'alarm' then 'alarm' else excluded.reason end;
  get diagnostics v_add = row_count;
  return v_add;
end $fn$;

-- what the five extra jobs call every minute: only inside the two windows, and the minutes the old jobs already run (2, 7, 12 ...) skip the price part
create or replace function public.fast_promote_quick_tick(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public as $fn$
declare
  v_et timestamp := p_now at time zone 'America/New_York';
  v_m int := extract(hour from v_et)::int * 60 + extract(minute from v_et)::int;
  v_add int := 0; v_mov int := 0;
begin
  if extract(isodow from v_et) > 5 then return jsonb_build_object('ran', false); end if;
  if not ((v_m between 15 * 60 + 55 and 20 * 60) or (v_m between 4 * 60 and 9 * 60 + 35)) then return jsonb_build_object('ran', false); end if;
  -- the old jobs already run at minutes 2, 7, 12 ... of every hour (the same minute in New York and UTC): the price part skips those
  if extract(minute from v_et)::int % 5 <> 2 then v_add := public.fast_promote_quick(); end if;
  v_mov := public.fast_promote_movers();
  return jsonb_build_object('ran', true, 'moved', v_add, 'movers', v_mov);
end $fn$;

revoke all on function public.fast_promote_movers(), public.fast_promote_quick(), public.fast_promote_quick_tick(timestamptz) from public, anon, authenticated;
grant execute on function public.fast_promote_movers(), public.fast_promote_quick(), public.fast_promote_quick_tick(timestamptz) to service_role;

-- the clock of the cron jobs is UTC: both daylight-saving and standard time are covered; the function above checks the real New York time and does nothing outside the windows
--   New York 3:55-8:00 PM = UTC 19:55-24:00 and 0:00-1:00 the next day (summer) / 20:55-25:00 (winter);  4:00-9:35 AM = UTC 8:00-13:35 (summer) / 9:00-14:35 (winter)
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('fast-promote-q-am1', '* 8-13 * * 1-5', 'select public.fast_promote_quick_tick()');
    perform cron.schedule('fast-promote-q-am2', '0-35 14 * * 1-5', 'select public.fast_promote_quick_tick()');
    perform cron.schedule('fast-promote-q-pm1', '55-59 19 * * 1-5', 'select public.fast_promote_quick_tick()');
    perform cron.schedule('fast-promote-q-pm2', '* 20-23 * * 1-5', 'select public.fast_promote_quick_tick()');
    perform cron.schedule('fast-promote-q-pm3', '* 0 * * 2-6', 'select public.fast_promote_quick_tick()');   -- 7-8 PM winter time falls after midnight UTC
    perform cron.schedule('fast-promote-q-pm4', '0 1 * * 2-6', 'select public.fast_promote_quick_tick()');   -- 8:00 PM winter time
  end if;
end $$;

-- ── Verification (read-only) — run after applying ─────────────────────────────────────────────────
--    select jobname, schedule from cron.job where jobname like 'fast-promote%' order by jobname;     -- the 2 old jobs + 6 new ones
--    select public.fast_promote_quick_tick();                                                          -- {"ran": false} outside the windows
