-- "Breakout setup" messages for Telegram. NOT applied to the real database until Joachim runs it.
-- A stock that ran hard on one day (run day), then went quiet near its high, is a SETUP. Checked on daily bars (price_history) after the close.
--   A  8:05 PM ET   ⭐⭐⭐ SETUP        the evening the rule matches (once per setup)
--   B  live, regular hours   ⭐⭐⭐ VOLUME UP   (once per setup and day)          -- sent by fast-scan
--   C  live, 4 AM-8 PM       ⭐⭐⭐ GET READY   price within 12% of the top (once) -- sent by fast-scan
--   D  live, 4 AM-8 PM       ⭐⭐⭐ BREAKOUT    price above the top (once)         -- sent by fast-scan
-- A setup stays active for 5 trading days and ends early only when the price falls below 65% of the top.
-- Active setups are kept on fast_watch (through alarm_needed_symbols, which fast_promote() already protects), so fast-scan prices them every minute.
-- Nothing here calls any outside service. Muted tickers (tg_mute) get nothing. Every message is claimed in breakout_sent first, so a job that runs twice sends nothing twice.

-- 1) tables: row level security on, no access for anon or any signed-in user (only the server functions below)
create table if not exists public.breakout_setups (
  id bigint generated always as identity primary key,
  symbol text not null check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  run_day date not null,
  detected_d date not null,
  top numeric not null,
  top_day date not null,
  base_low numeric not null,
  run_close numeric not null,
  run_pct numeric not null,
  close_px numeric not null,
  vol_pct_top numeric,
  needs_pct numeric not null,
  near boolean not null,
  status text not null default 'active' check (status in ('active', 'ended', 'expired')),
  ended_at timestamptz,
  ended_why text,
  created_at timestamptz not null default now(),
  unique (symbol, run_day)
);
create index if not exists breakout_setups_active on public.breakout_setups (status, symbol);

create table if not exists public.breakout_sent (
  setup_id bigint not null references public.breakout_setups(id) on delete cascade,
  kind text not null check (kind in ('A', 'B', 'C', 'D')),
  d date not null,
  px numeric,
  at timestamptz not null default now(),
  primary key (setup_id, kind, d)
);
-- A, C and D go out once per setup; B once per setup and day
create unique index if not exists breakout_sent_once on public.breakout_sent (setup_id, kind) where kind <> 'B';

alter table public.breakout_setups enable row level security;
alter table public.breakout_sent enable row level security;
revoke all on public.breakout_setups from public, anon, authenticated;
revoke all on public.breakout_sent from public, anon, authenticated;

-- 2) the rule, on daily bars, for the evening of p_d. Returns the stocks that match that evening.
create or replace function public.breakout_detect(p_d date)
returns table(symbol text, run_day date, top numeric, top_day date, base_low numeric, run_close numeric, run_pct numeric, close_px numeric,
              vol_today bigint, vol_top bigint, vol_run bigint, days_since int)
language sql stable security definer set search_path = public as $fn$
  with h as (
    select ph.symbol, ph.trading_date d, ph.high, ph.low, ph.close, ph.volume,
           lag(ph.close) over (partition by ph.symbol order by ph.trading_date) prev_close,
           avg(ph.volume) over (partition by ph.symbol order by ph.trading_date rows between 20 preceding and 1 preceding) avg20,
           count(ph.volume) over (partition by ph.symbol order by ph.trading_date rows between 20 preceding and 1 preceding) n20
    from public.price_history ph
    where ph.trading_date between p_d - 70 and p_d and ph.close > 0 and ph.high > 0 and ph.low > 0
  ),
  -- 1. run day: close +40% to +1100% vs the previous close, volume >= 5x the 20-day average, close x volume >= $5M, close $0.30-$20
  runs as (
    select * from h
    where prev_close > 0 and close / prev_close - 1 between 0.40 and 11 and n20 >= 10 and volume >= 5 * avg20
      and close * volume >= 5000000 and close between 0.30 and 20
  ),
  -- 2. a newer run day starts the count again: only the latest run day counts; days 3 to 10 after it
  lastrun as (select distinct on (r.symbol) r.* from runs r order by r.symbol, r.d desc),
  cand as (
    select r.symbol, r.d run_day, r.close run_close, r.volume run_vol, (r.close / r.prev_close - 1) * 100 run_pct,
           (select count(*) from h x where x.symbol = r.symbol and x.d > r.d)::int n
    from lastrun r
    where exists (select 1 from h x where x.symbol = r.symbol and x.d = p_d)
  ),
  since as (
    select c.symbol, c.run_day, c.run_close, c.run_vol, c.run_pct, c.n, x.d, x.high, x.low, x.close, x.volume
    from cand c join h x on x.symbol = c.symbol and x.d >= c.run_day
    where c.n between 3 and 10
  ),
  -- 3. top = highest high since the run day (the first day it happened)
  tops as (select distinct on (s.symbol) s.symbol, s.d top_day, s.high top, s.volume top_vol from since s order by s.symbol, s.high desc, s.d asc),
  agg as (
    select s.symbol, s.run_day, s.run_close, s.run_vol, s.run_pct, s.n, t.top, t.top_day, t.top_vol,
      -- 5. lowest low since the top day; if the run day is the top, start one day later
      min(s.low) filter (where s.d >= t.top_day and (t.top_day <> s.run_day or s.d > s.run_day)) base_low,
      -- 7. average daily range from the run day to yesterday
      avg((s.high - s.low) / s.close) filter (where s.d < p_d) avg_range,
      max(s.high) filter (where s.d = p_d) t_high, max(s.low) filter (where s.d = p_d) t_low,
      max(s.close) filter (where s.d = p_d) t_close, max(s.volume) filter (where s.d = p_d) t_vol
    from since s join tops t using (symbol)
    group by s.symbol, s.run_day, s.run_close, s.run_vol, s.run_pct, s.n, t.top, t.top_day, t.top_vol
  )
  select a.symbol, a.run_day, a.top, a.top_day, a.base_low, a.run_close, a.run_pct, a.t_close, a.t_vol, a.top_vol, a.run_vol, a.n
  from agg a
  where a.t_high < a.top                                   -- 3. today's high is below the top
    and a.t_close >= 0.70 * a.top                          -- 4. close at least 70% of the top ...
    and a.t_close >= a.run_close                           --    ... and at or above the run day's close
    and a.base_low >= 0.65 * a.top                         -- 5. the base never fell below 65% of the top
    and a.t_vol <= 0.40 * a.top_vol and a.t_vol <= 0.10 * a.run_vol     -- 6. quiet volume
    and (a.t_high - a.t_low) / a.t_close <= 0.75 * a.avg_range            -- 7. a tight day
$fn$;
revoke all on function public.breakout_detect(date) from public, anon, authenticated;
grant execute on function public.breakout_detect(date) to service_role;

-- 3) active setups keep their stock on fast_watch: the one place that decides what alarm pins exist now also lists them
create or replace function public.alarm_needed_symbols() returns setof text
language sql stable security definer set search_path = public as $fn$
  select distinct s.symbol
  from public.alarm_rules r
  cross join lateral unnest(case when r.type = 5 and r.symbols is null
                                 then (select coalesce(array_agg(c.symbol), '{}') from public.sp_compare c where c.list = 'mag7')
                                 else r.symbols end) as s(symbol)
  where r.active and (r.to_telegram or r.to_computer or r.to_phone)   -- PHONE
  union
  select b.symbol from public.breakout_setups b where b.status = 'active'   -- BREAKOUT SETUP
$fn$;

-- 4) the evening job: close out old setups, find new ones, pin them
create or replace function public.breakout_scan(p_d date default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare v_d date := coalesce(p_d, (now() at time zone 'America/New_York')::date); v_new int; v_exp int; v_end int;
begin
  -- 5 trading days after the evening it was found
  update public.breakout_setups s set status = 'expired', ended_at = now(), ended_why = '5 trading days'
  where s.status = 'active' and s.detected_d < v_d
    and (select count(*) from public.price_history p where p.symbol = s.symbol and p.trading_date > s.detected_d and p.trading_date <= v_d) >= 5;
  get diagnostics v_exp = row_count;
  -- ends early only when the price falls below 65% of the top (a dip under the base low does not end it)
  update public.breakout_setups s set status = 'ended', ended_at = now(), ended_why = 'below 65% of the top'
  where s.status = 'active' and s.detected_d < v_d
    and exists (select 1 from public.price_history p where p.symbol = s.symbol and p.trading_date > s.detected_d and p.trading_date <= v_d and p.low < 0.65 * s.top);
  get diagnostics v_end = row_count;
  insert into public.breakout_setups (symbol, run_day, detected_d, top, top_day, base_low, run_close, run_pct, close_px, vol_pct_top, needs_pct, near)
  select d.symbol, d.run_day, v_d, d.top, d.top_day, d.base_low, d.run_close, d.run_pct, d.close_px,
         case when d.vol_top > 0 then d.vol_today::numeric / d.vol_top * 100 end,
         (d.top / d.close_px - 1) * 100, (d.top / d.close_px - 1) <= 0.12
  from public.breakout_detect(v_d) d
  where d.symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'
  on conflict (symbol, run_day) do nothing;
  get diagnostics v_new = row_count;
  perform public.alarm_pin_sync();
  return jsonb_build_object('d', v_d, 'new', v_new, 'expired', v_exp, 'ended', v_end, 'active', (select count(*) from public.breakout_setups where status = 'active'));
end $fn$;
revoke all on function public.breakout_scan(date) from public, anon, authenticated;
grant execute on function public.breakout_scan(date) to service_role;

-- 5) message A
create or replace function public.breakout_px(p numeric) returns text language sql immutable as $fn$
  select '$' || case when p < 1 then to_char(p, 'FM990.0000') else to_char(p, 'FM999990.00') end
$fn$;
create or replace function public.breakout_text_a(s public.breakout_setups) returns text language sql immutable as $fn$
  select '⭐⭐⭐ SETUP ' || s.symbol || ' · ' || public.breakout_px(s.close_px) || ' · breakout above ' || public.breakout_px(s.top) || E'\n'
      || 'Ran +' || round(s.run_pct) || '% on ' || to_char(s.run_day, 'MM/DD') || ', now quiet: volume '
      || coalesce(round(s.vol_pct_top)::text || '% of the top day', 'n/a') || E'\n'
      || 'Base ' || public.breakout_px(s.base_low) || '-' || public.breakout_px(s.top) || ' · needs +' || round(s.needs_pct) || '% to break out' || E'\n'
      || 'History: ' || case when s.near then '60% broke out within 3 days, 33% fell 10%+' else '26% broke out within 3 days, 59% fell 10%+' end || E'\n'
      || 'STOP ' || s.symbol || ' to mute'
$fn$;

create or replace function public.breakout_queue_a(p_at timestamptz default now())
returns int language plpgsql security definer set search_path = public as $fn$
declare v_et timestamp := p_at at time zone 'America/New_York'; v_d date := (p_at at time zone 'America/New_York')::date; v_n int := 0; v_got int; r public.breakout_setups;
begin
  if extract(isodow from v_d) > 5 or v_et::time < time '20:05' then return 0; end if;   -- trading days, 8:05 PM ET or later (the job runs at 00:05 and 01:05 UTC so it holds in summer and winter time)
  if (select count(*) from public.price_history where trading_date = v_d) < 500 then return 0; end if;   -- a holiday, or today's bars are not in yet
  perform public.breakout_scan(v_d);
  for r in select * from public.breakout_setups s
           where s.status = 'active' and s.detected_d = v_d
             and not exists (select 1 from public.tg_mute m where m.symbol = s.symbol)
           order by s.symbol
  loop
    insert into public.breakout_sent (setup_id, kind, d, px) values (r.id, 'A', v_d, r.close_px) on conflict do nothing;   -- claimed first: a second run finds it taken
    get diagnostics v_got = row_count;
    if v_got = 1 then insert into public.telegram_outbox (text) values (public.breakout_text_a(r)); v_n := v_n + 1; end if;
  end loop;
  if v_n > 0 then perform public.sp_tg_flush(); end if;
  return v_n;
end $fn$;
revoke all on function public.breakout_queue_a(timestamptz) from public, anon, authenticated;
grant execute on function public.breakout_queue_a(timestamptz) to service_role;

-- 6) what fast-scan needs every minute: the active setups of stocks that are not muted, and which messages already went out
create or replace function public.breakout_live()
returns table(id bigint, symbol text, top numeric, base_low numeric, detected_d date, run_day date, c_done boolean, d_done boolean, b_today boolean)
language sql stable security definer set search_path = public as $fn$
  select s.id, s.symbol, s.top, s.base_low, s.detected_d, s.run_day,
    exists (select 1 from public.breakout_sent x where x.setup_id = s.id and x.kind = 'C'),
    exists (select 1 from public.breakout_sent x where x.setup_id = s.id and x.kind = 'D'),
    exists (select 1 from public.breakout_sent x where x.setup_id = s.id and x.kind = 'B' and x.d = (now() at time zone 'America/New_York')::date)
  from public.breakout_setups s
  where s.status = 'active' and s.detected_d < (now() at time zone 'America/New_York')::date
    and not exists (select 1 from public.tg_mute m where m.symbol = s.symbol)
$fn$;
create or replace function public.breakout_claim(p_id bigint, p_kind text, p_px numeric default null)
returns boolean language plpgsql security definer set search_path = public as $fn$
declare v_got int;
begin
  if p_kind not in ('B', 'C', 'D') then return false; end if;
  insert into public.breakout_sent (setup_id, kind, d, px) values (p_id, p_kind, (now() at time zone 'America/New_York')::date, p_px) on conflict do nothing;
  get diagnostics v_got = row_count;
  return v_got = 1;
end $fn$;
create or replace function public.breakout_end(p_id bigint, p_why text default 'below 65% of the top')
returns void language sql security definer set search_path = public as $fn$
  update public.breakout_setups set status = 'ended', ended_at = now(), ended_why = left(p_why, 60) where id = p_id and status = 'active'
$fn$;
revoke all on function public.breakout_live() from public, anon, authenticated;
revoke all on function public.breakout_claim(bigint, text, numeric) from public, anon, authenticated;
revoke all on function public.breakout_end(bigint, text) from public, anon, authenticated;
grant execute on function public.breakout_live() to service_role;
grant execute on function public.breakout_claim(bigint, text, numeric) to service_role;
grant execute on function public.breakout_end(bigint, text) to service_role;

-- 7) the evening job (UTC; the function itself waits for 8:05 PM New York time)
select cron.schedule('breakout-setup-eve', '5 0,1 * * 2-6', 'select public.breakout_queue_a()');
