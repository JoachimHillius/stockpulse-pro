-- Runner Playbook, stage A: every runner gets a "playbook" record, so a live mover can later be matched to the most similar past runs.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. No alerts and no page changes in this stage.
--
--  * bars_5m / bars_5m_state     5-minute bars (4:00 AM - 8:00 PM New York) of runner stocks only, and only the days around a runner day
--                                (1 trading day before to 3 trading days after). Written only by the bars-5m-sync edge function (service role).
--  * runner_runs                 one row per run day (Day 1 = ignition, Day 2, Day 3 ...) with the daily facts, the intraday pattern, the outcome.
--  * runner_day_rows()           THE definition of a runner day (used by everything below).
--  * runner_pattern_of()         pure function: one day's bars -> pattern label, point of control, high time, VWAP share, trigger, outcome.
--  * runner_runs_refresh(from)   builds / updates the runs. Rebuilds every run that STARTS on or after p_from.
--  * runner_match()              the most similar past runs for a live mover, with their outcome.
--  * bars_5m_universe_refresh() / bars_5m_list() / bars_5m_kick()   the nightly bars job, same safeguards as bars_15m (claims, 10-minute retry).
--  Cron (UTC): bars-5m-sync every minute 05:00-06:59 (the New York time check inside the kick keeps only 01:00-01:59, after bars-15m),
--              bars-5m-universe daily 04:50, runner-runs-refresh daily 07:15.
--
-- WHAT COUNTS AS WHAT (my choices, change them here):
--  Runner day : high >= +50% vs the previous trading day's close, close * volume >= $1,000,000, previous close <= $10, listed stock.
--  Run        : Day 1 = first runner day. The next trading day continues the run while it makes a new high above every high of the run so far,
--               OR closes >= 20% above the pre-run close (the close before Day 1). Runs stop after 15 trading days. A day that is itself a runner day
--               while the run is over starts a new run. A missing trading day ends the run.
--  Bars       : 5-minute bars if saved for that day, otherwise 15-minute bars, otherwise none (daily facts only, no pattern).
--               All bars of the day (pre-market, regular, after-hours until 19:55) are used.
--  Patterns (one label per day, tested in this order):
--    SPIKE                   >= 60% of the day's move (high - previous close) happens in the 30 minutes up to the high, and the close gave back
--                            at least 30% of that move.
--    FADE                    the high is before 10:30 and the close is in the lower third of the day's range.
--    CONSOLIDATION BREAKOUT  a tight range (high-low <= 6% of its low) of >= 45 minutes whose low is >= 10% above the previous close, then a bar that
--                            breaks the range high without breaking the range low, on volume >= 1.5x the range's average bar.
--    A-B-C                   zig-zag with 5% swings: up leg A->B (>= +10%), pullback to C that holds above A and retraces 15%-85% of the leg, then a
--                            bar that breaks above B.
--    SMOOTH CLIMB            until the high: at least 3 half-hour blocks, >= 75% of them with a low >= the block before (1% slack), closes at or above
--                            the running VWAP in >= 70% of the bars, deepest pullback from the running high <= 30% of the day's move.
--    OTHER                   none of the above.
--  Trigger    : the pattern's own trigger (range high break, break of B). Otherwise the first bar that reaches +30% vs the previous close
--               (price = the +30% level, or the bar's open if it opened above it). Days with no bars use the daily high / open the same way.
--  Outcome    : max_gain_pct = highest high from the trigger bar on vs trigger price; close_gain_pct = close vs trigger price;
--               next_day_pct = next trading day's close vs this day's close; mins_to_high (in notes) = minutes from the trigger to that high.
--  Point of control: the price (centre of one of 40 equal bins from the day's low to high) where the most volume traded; each bar's volume is put
--               in the bin of its typical price (high+low+close)/3.
--  Float      : symbol_float.float_shares as it is TODAY (not the float on the day of an old run).
--  prev_day_vol_x : the previous trading day's volume divided by the average volume of the 20 trading days before that (needs >= 10 days).

-- ---------------------------------------------------------------- tables
create table if not exists public.bars_5m (
  symbol text not null,
  ts timestamptz not null,   -- start of the 5-minute bar
  o real not null, h real not null, l real not null, c real not null,
  v bigint,
  primary key (symbol, ts)
);

create table if not exists public.bars_5m_state (
  symbol text primary key,
  active boolean not null default true,
  last_ts timestamptz,    -- start of the newest finished bar Yahoo gave us (saved or not)
  last_try timestamptz,   -- last time the stock was handed to a run (the claim)
  last_ok timestamptz,    -- last successful sync
  error text,
  added_at timestamptz default now()
);

create table if not exists public.runner_runs (
  symbol text not null,
  d date not null,                 -- the trading day
  run_id text not null,            -- 'SYMBOL 2026-12-15' = symbol + the date of Day 1
  run_start date not null,         -- date of Day 1
  day_no integer not null,         -- 1 = ignition, 2, 3 ...
  runner_day boolean not null,     -- this day itself is a runner day (+50% / $1M); later days of a run may not be
  prev_close numeric, o numeric, h numeric, l numeric, c numeric,
  hi_pct numeric,                  -- high vs previous close, %
  close_pct numeric,               -- close vs previous close, %
  volume bigint, dollars numeric,
  float_shares numeric, float_bucket text, price_bucket text,
  prev_day_vol_x numeric,          -- the volume build-up the day before
  premkt_vol bigint, premkt_high numeric,
  pattern text,                    -- null when there are no bars for the day
  poc numeric, hi_time timestamptz, vwap_share numeric,
  trigger_time timestamptz, trigger_px numeric,
  max_gain_pct numeric, close_gain_pct numeric, next_day_pct numeric,
  notes jsonb,                     -- bars used ('5m' / '15m' / null), trigger_src, mins_to_high
  updated_at timestamptz not null default now(),
  primary key (symbol, d)
);
create index if not exists runner_runs_d_idx on public.runner_runs (d);
create index if not exists runner_runs_match_idx on public.runner_runs (pattern, day_no, float_bucket);
create index if not exists runner_runs_run_start_idx on public.runner_runs (run_start);

-- Only an admin may read; nobody signed in through the app can write (the edge function and the database functions write with the service role).
alter table public.bars_5m enable row level security;
alter table public.bars_5m_state enable row level security;
alter table public.runner_runs enable row level security;
revoke all on public.bars_5m, public.bars_5m_state, public.runner_runs from public, anon, authenticated;
grant select on public.bars_5m, public.bars_5m_state, public.runner_runs to authenticated;
drop policy if exists admin_read on public.bars_5m;
drop policy if exists admin_read on public.bars_5m_state;
drop policy if exists admin_read on public.runner_runs;
create policy admin_read on public.bars_5m for select to authenticated using (public.sp_is_admin());
create policy admin_read on public.bars_5m_state for select to authenticated using (public.sp_is_admin());
create policy admin_read on public.runner_runs for select to authenticated using (public.sp_is_admin());

-- ---------------------------------------------------------------- buckets
create or replace function public.runner_float_bucket(p_float numeric) returns text
language sql immutable set search_path to 'public' as $$
  select case when p_float is null or p_float <= 0 then 'unknown'
              when p_float < 1000000 then '<1M' when p_float < 5000000 then '1-5M' when p_float < 20000000 then '5-20M' else '20M+' end $$;

create or replace function public.runner_price_bucket(p_px numeric) returns text
language sql immutable set search_path to 'public' as $$
  select case when p_px is null then 'unknown' when p_px < 1 then '<$1' when p_px < 2 then '$1-2' when p_px < 5 then '$2-5' when p_px < 10 then '$5-10' else '$10+' end $$;

-- ---------------------------------------------------------------- the runner-day definition
-- Daily rows with the previous trading day's close (the previous day on the SPY calendar, so a missing day gives no row instead of a wrong gap).
-- p_runner_symbols_only: only the stocks that have at least one runner day in the rows asked for (keeps the run builder small).
create or replace function public.runner_day_rows(p_from date, p_symbol text default null, p_runner_symbols_only boolean default false)
returns table (symbol text, d date, idx integer, prev_close numeric, o numeric, h numeric, l numeric, c numeric, v bigint, dollars numeric,
               hi_pct numeric, close_pct numeric, is_runner boolean)
language sql stable security definer set search_path to 'public' as $$
  with cal as (select trading_date dd, (row_number() over (order by trading_date))::integer i from price_history where symbol = 'SPY'),
  x as (
    select p.symbol sym, p.trading_date dt, c.i ix, pr.close pc, p.open po, p.high ph, p.low pl, p.close pcl, p.volume pv, p.close * p.volume dol
      from price_history p
      join market_symbols m on m.symbol = p.symbol
      join cal c on c.dd = p.trading_date
      join cal cp on cp.i = c.i - 1
      join price_history pr on pr.symbol = p.symbol and pr.trading_date = cp.dd
     where p.trading_date >= p_from and (p_symbol is null or p.symbol = p_symbol)
       and pr.close > 0 and p.high is not null and p.close is not null),
  y as (
    select x.*, round((x.ph / x.pc - 1) * 100, 2) hp, round((x.pcl / x.pc - 1) * 100, 2) cp2,
           (x.ph >= x.pc * 1.5 and x.dol >= 1000000 and x.pc <= 10) runner
      from x)
  select y.sym, y.dt, y.ix, y.pc, y.po, y.ph, y.pl, y.pcl, y.pv, y.dol, y.hp, y.cp2, y.runner from y
   where not p_runner_symbols_only or y.sym in (select sym from y where runner) $$;

-- ---------------------------------------------------------------- one day's bars -> pattern, point of control, trigger, outcome
-- Pure function (reads nothing): the arrays are one day's bars, oldest first. p_width = minutes per bar (5 or 15).
create or replace function public.runner_pattern_of(
  p_prev numeric, p_width integer, p_ts timestamptz[], p_o numeric[], p_h numeric[], p_l numeric[], p_c numeric[], p_v numeric[])
returns jsonb language plpgsql stable set search_path to 'public' as $$
declare
  n integer := coalesce(array_length(p_ts, 1), 0);
  mins integer[] := '{}';
  i integer; j integer; s integer; e integer; k integer; tick integer;
  hi_i integer := 1; hi_p numeric; lo_p numeric; move numeric;
  pv numeric := 0; vv numeric := 0; above integer := 0; counted integer := 0; vshare numeric; tp numeric;
  pre_vol numeric := 0; pre_high numeric;
  bw numeric; bins numeric[] := '{}'; bi integer; best numeric := 0; best_i integer; poc numeric;
  pat text; src text; ti integer; tpx numeric;
  low30 numeric; first30 boolean;
  rh numeric; rl numeric; nh numeric; nl numeric; sumv numeric; cnt integer;
  dir integer := 0; clo numeric; cli integer; chi numeric; chi_i integer; is_low boolean; px numeric;
  pk text[] := '{}'; pp numeric[] := '{}'; pvi integer[] := '{}';
  a_px numeric; b_px numeric; c_px numeric; d_px numeric; brk integer;
  nb integer := 0; cur_b integer; blk integer; bl numeric[] := '{}'; hl integer := 0; runhi numeric; maxdd numeric := 0;
  mx numeric; mx_i integer;
begin
  if n = 0 or p_prev is null or p_prev <= 0 then return jsonb_build_object('pattern', null, 'bars', n); end if;
  hi_p := p_h[1]; lo_p := p_l[1];
  for i in 1..n loop
    mins[i] := (extract(hour from (p_ts[i] at time zone 'America/New_York'))::integer * 60 + extract(minute from (p_ts[i] at time zone 'America/New_York'))::integer);
    if p_h[i] > hi_p then hi_p := p_h[i]; hi_i := i; end if;
    if p_l[i] < lo_p then lo_p := p_l[i]; end if;
    if mins[i] < 570 then pre_vol := pre_vol + coalesce(p_v[i], 0); pre_high := greatest(coalesce(pre_high, p_h[i]), p_h[i]); end if;
  end loop;
  move := hi_p - p_prev;

  -- VWAP share: how many of the bars up to the high closed at or above the running VWAP
  for i in 1..hi_i loop
    tp := (p_h[i] + p_l[i] + p_c[i]) / 3;
    pv := pv + tp * coalesce(p_v[i], 0); vv := vv + coalesce(p_v[i], 0);
    if vv > 0 then counted := counted + 1; if p_c[i] >= pv / vv then above := above + 1; end if; end if;
  end loop;
  vshare := case when counted > 0 then round(above::numeric / counted, 3) end;

  -- point of control
  bw := greatest((hi_p - lo_p) / 40, 0.0001);
  for bi in 1..41 loop bins[bi] := 0; end loop;
  for i in 1..n loop
    bi := least(41, floor((((p_h[i] + p_l[i] + p_c[i]) / 3) - lo_p) / bw)::integer + 1);
    bins[bi] := bins[bi] + coalesce(p_v[i], 0);
  end loop;
  for bi in 1..41 loop if bins[bi] > best then best := bins[bi]; best_i := bi; end if; end loop;
  if best_i is not null then poc := round(lo_p + (best_i - 0.5) * bw, 4); end if;

  -- the pattern (first rule that matches wins); needs at least 4 bars
  if n >= 4 and move > 0 then
    -- SPIKE: most of the move inside the 30 minutes up to the high, then it gave back >= 30%
    low30 := p_l[hi_i];
    for i in 1..hi_i loop if p_ts[i] >= p_ts[hi_i] - interval '30 minutes' then low30 := least(low30, p_l[i]); end if; end loop;
    if p_ts[1] >= p_ts[hi_i] - interval '30 minutes' then low30 := least(low30, p_prev); end if;   -- a gap at the open is part of the spike
    if (hi_p - low30) >= 0.6 * move and (p_c[n] - p_prev) <= 0.7 * move then pat := 'SPIKE';
    -- FADE: high in the first hour (before 10:30), close in the lower third of the day's range
    elsif mins[hi_i] < 630 and p_c[n] <= lo_p + (hi_p - lo_p) / 3 then pat := 'FADE';
    end if;

    -- CONSOLIDATION BREAKOUT
    if pat is null then
      for s in 1..n - 1 loop
        rh := p_h[s]; rl := p_l[s]; sumv := coalesce(p_v[s], 0); e := s;
        while e < n loop
          nh := greatest(rh, p_h[e + 1]); nl := least(rl, p_l[e + 1]);
          exit when nl <= 0 or (nh - nl) / nl > 0.06;
          rh := nh; rl := nl; sumv := sumv + coalesce(p_v[e + 1], 0); e := e + 1;
        end loop;
        cnt := e - s + 1;
        if e < n and rl >= p_prev * 1.10 and extract(epoch from (p_ts[e] - p_ts[s])) / 60 + p_width >= 45 then
          j := e + 1;
          if p_h[j] > rh and p_l[j] >= rl and coalesce(p_v[j], 0) > 0 and coalesce(p_v[j], 0) >= 1.5 * sumv / cnt then
            pat := 'CONSOLIDATION BREAKOUT'; ti := j; tpx := greatest(rh, p_o[j]); src := 'range_break'; exit;
          end if;
        end if;
      end loop;
    end if;

    -- A-B-C: zig-zag with 5% swings
    if pat is null then
      clo := p_l[1]; cli := 1; chi := p_h[1]; chi_i := 1;
      for i in 1..n loop
        for tick in 1..2 loop
          is_low := ((tick = 1) = (p_c[i] >= p_o[i]));   -- a green bar is taken low first, a red bar high first
          px := case when is_low then p_l[i] else p_h[i] end;
          if is_low then
            if dir <> 1 then
              if px < clo then clo := px; cli := i; end if;
            elsif px <= chi * 0.95 then
              pk := array_append(pk, 'H'); pp := array_append(pp, chi); pvi := array_append(pvi, chi_i); dir := -1; clo := px; cli := i;
            end if;
          else
            if dir <> -1 then
              if px > chi then chi := px; chi_i := i; end if;
            elsif px >= clo * 1.05 then
              pk := array_append(pk, 'L'); pp := array_append(pp, clo); pvi := array_append(pvi, cli); dir := 1; chi := px; chi_i := i;
            end if;
          end if;
          if dir = 0 and chi >= clo * 1.05 then
            if cli <= chi_i then pk := array_append(pk, 'L'); pp := array_append(pp, clo); pvi := array_append(pvi, cli); dir := 1;
            else pk := array_append(pk, 'H'); pp := array_append(pp, chi); pvi := array_append(pvi, chi_i); dir := -1; end if;
          end if;
        end loop;
      end loop;
      if dir = 1 then pk := array_append(pk, 'H'); pp := array_append(pp, chi); pvi := array_append(pvi, chi_i);
      elsif dir = -1 then pk := array_append(pk, 'L'); pp := array_append(pp, clo); pvi := array_append(pvi, cli); end if;
      for k in 1..coalesce(array_length(pk, 1), 0) - 3 loop
        if pk[k] = 'L' and pk[k + 1] = 'H' and pk[k + 2] = 'L' and pk[k + 3] = 'H' then
          a_px := pp[k]; b_px := pp[k + 1]; c_px := pp[k + 2]; d_px := pp[k + 3];
          if a_px > 0 and (b_px - a_px) / a_px >= 0.10 and c_px > a_px
             and (b_px - c_px) >= 0.15 * (b_px - a_px) and (b_px - c_px) <= 0.85 * (b_px - a_px) and d_px > b_px then
            brk := null;
            for j in pvi[k + 2] + 1..n loop if p_h[j] > b_px then brk := j; exit; end if; end loop;
            if brk is not null then pat := 'A-B-C'; ti := brk; tpx := greatest(b_px, p_o[brk]); src := 'break_of_b'; exit; end if;
          end if;
        end if;
      end loop;
    end if;

    -- SMOOTH CLIMB
    if pat is null then
      runhi := p_h[1];
      for i in 1..hi_i loop
        runhi := greatest(runhi, p_h[i]);
        maxdd := greatest(maxdd, runhi - p_l[i]);
        blk := mins[i] / 30;
        if cur_b is distinct from blk then nb := nb + 1; bl[nb] := p_l[i]; cur_b := blk;
        else bl[nb] := least(bl[nb], p_l[i]); end if;
      end loop;
      for k in 2..nb loop if bl[k] >= bl[k - 1] * 0.99 then hl := hl + 1; end if; end loop;
      if nb >= 3 and hl::numeric / (nb - 1) >= 0.75 and coalesce(vshare, 0) >= 0.7 and maxdd <= 0.3 * move then pat := 'SMOOTH CLIMB'; end if;
    end if;

    if pat is null then pat := 'OTHER'; end if;
  end if;

  -- the trigger: the pattern's own, otherwise the first bar at +30% vs the previous close, otherwise the first regular-session bar
  if ti is null then
    for i in 1..n loop
      if p_h[i] >= p_prev * 1.3 then ti := i; tpx := greatest(p_prev * 1.3, p_o[i]); src := 'plus30'; exit; end if;
    end loop;
    if ti is null then
      ti := 1;
      for i in 1..n loop if mins[i] >= 570 then ti := i; exit; end if; end loop;
      tpx := p_o[ti]; src := 'open';
    end if;
  end if;

  mx := p_h[ti]; mx_i := ti;
  for i in ti..n loop if p_h[i] > mx then mx := p_h[i]; mx_i := i; end if; end loop;

  return jsonb_build_object(
    'pattern', pat, 'bars', n, 'poc', poc, 'hi_time', p_ts[hi_i], 'hi_px', hi_p, 'vwap_share', vshare,
    'premkt_vol', pre_vol, 'premkt_high', pre_high,
    'trigger_time', p_ts[ti], 'trigger_px', round(tpx, 4), 'trigger_src', src,
    'max_gain_pct', round((mx - tpx) / tpx * 100, 2), 'close_gain_pct', round((p_c[n] - tpx) / tpx * 100, 2),
    'mins_to_high', round(extract(epoch from (p_ts[mx_i] - p_ts[ti])) / 60));
end $$;

-- ---------------------------------------------------------------- the previous day's volume build-up
-- previous trading day's volume / average volume of the 20 trading days before it (null with fewer than 10 days)
create or replace function public.runner_prev_vol_x(p_symbol text, p_d date) returns numeric
language sql stable security definer set search_path to 'public' as $$
  with prior as (select volume, row_number() over (order by trading_date desc) rn from price_history
                  where symbol = p_symbol and trading_date < p_d and trading_date >= p_d - 45 and volume is not null)
  select round((select volume from prior where rn = 1)::numeric
               / nullif((select avg(volume) from prior where rn between 2 and 21 having count(*) >= 10), 0), 1) $$;

-- ---------------------------------------------------------------- build the runs
-- Rebuilds every run that STARTS on or after p_from (it looks 45 days further back only to number the days correctly).
-- Backfill: select public.runner_runs_refresh('2026-01-01');   Nightly: runner_runs_refresh(current_date - 30).
create or replace function public.runner_runs_refresh(p_from date default date '2026-01-01') returns integer
language plpgsql security definer set search_path to 'public' as $$
declare
  r record; v_sym text; v_active boolean := false; v_last integer; v_start date; v_pre numeric; v_hi numeric; v_no integer;
  a_ts timestamptz[]; a_o numeric[]; a_h numeric[]; a_l numeric[]; a_c numeric[]; a_v numeric[];
  v_width integer; v_from timestamptz; v_to timestamptz; j jsonb; v_count integer;
begin
  drop table if exists _rr_days; drop table if exists _rr_out;
  create temp table _rr_days on commit drop as select * from public.runner_day_rows(p_from - 45, null, true);
  create temp table _rr_out (
    symbol text, d date, run_id text, run_start date, day_no integer, runner_day boolean,
    prev_close numeric, o numeric, h numeric, l numeric, c numeric, hi_pct numeric, close_pct numeric, volume bigint, dollars numeric,
    float_shares numeric, float_bucket text, price_bucket text, prev_day_vol_x numeric, premkt_vol bigint, premkt_high numeric,
    pattern text, poc numeric, hi_time timestamptz, vwap_share numeric, trigger_time timestamptz, trigger_px numeric,
    max_gain_pct numeric, close_gain_pct numeric, next_day_pct numeric, notes jsonb) on commit drop;

  -- the run rules: see the top of this file
  for r in select * from _rr_days order by symbol, idx loop
    if r.symbol is distinct from v_sym then v_sym := r.symbol; v_active := false; end if;
    if v_active and r.idx = v_last + 1 and v_no < 15 and (r.h > v_hi or r.c >= v_pre * 1.2) then
      v_no := v_no + 1; v_hi := greatest(v_hi, r.h); v_last := r.idx;
    elsif r.is_runner then
      v_active := true; v_start := r.d; v_pre := r.prev_close; v_hi := r.h; v_no := 1; v_last := r.idx;
    else
      v_active := false; continue;
    end if;
    insert into _rr_out (symbol, d, run_id, run_start, day_no, runner_day, prev_close, o, h, l, c, hi_pct, close_pct, volume, dollars)
    values (r.symbol, r.d, r.symbol || ' ' || v_start, v_start, v_no, r.is_runner, r.prev_close, r.o, r.h, r.l, r.c, r.hi_pct, r.close_pct, r.v, r.dollars);
  end loop;
  delete from _rr_out where run_start < p_from;

  update _rr_out x set float_shares = f.float_shares from symbol_float f where f.symbol = x.symbol;
  update _rr_out set float_bucket = runner_float_bucket(float_shares);
  update _rr_out set prev_day_vol_x = runner_prev_vol_x(symbol, d);
  update _rr_out x set next_day_pct = (select round((n.close / x.c - 1) * 100, 2) from price_history n
                                        where n.symbol = x.symbol and n.trading_date > x.d and x.c > 0 order by n.trading_date limit 1);

  -- intraday: 5-minute bars if there are any for the day, otherwise 15-minute bars
  for r in select symbol, d, prev_close from _rr_out loop
    v_from := r.d::timestamp at time zone 'America/New_York';
    v_to := (r.d + 1)::timestamp at time zone 'America/New_York';
    v_width := 5;
    select array_agg(b.ts order by b.ts), array_agg(b.o::text::numeric order by b.ts), array_agg(b.h::text::numeric order by b.ts),
           array_agg(b.l::text::numeric order by b.ts), array_agg(b.c::text::numeric order by b.ts), array_agg(coalesce(b.v, 0)::numeric order by b.ts)
      into a_ts, a_o, a_h, a_l, a_c, a_v from bars_5m b where b.symbol = r.symbol and b.ts >= v_from and b.ts < v_to;
    if a_ts is null then
      v_width := 15;
      select array_agg(b.ts order by b.ts), array_agg(b.o::text::numeric order by b.ts), array_agg(b.h::text::numeric order by b.ts),
             array_agg(b.l::text::numeric order by b.ts), array_agg(b.c::text::numeric order by b.ts), array_agg(coalesce(b.v, 0)::numeric order by b.ts)
        into a_ts, a_o, a_h, a_l, a_c, a_v from bars_15m b where b.symbol = r.symbol and b.ts >= v_from and b.ts < v_to;
    end if;
    continue when a_ts is null;
    j := runner_pattern_of(r.prev_close, v_width, a_ts, a_o, a_h, a_l, a_c, a_v);
    update _rr_out x set
      pattern = j ->> 'pattern', poc = (j ->> 'poc')::numeric, hi_time = (j ->> 'hi_time')::timestamptz, vwap_share = (j ->> 'vwap_share')::numeric,
      premkt_vol = (j ->> 'premkt_vol')::numeric::bigint, premkt_high = (j ->> 'premkt_high')::numeric,
      trigger_time = (j ->> 'trigger_time')::timestamptz, trigger_px = (j ->> 'trigger_px')::numeric,
      max_gain_pct = (j ->> 'max_gain_pct')::numeric, close_gain_pct = (j ->> 'close_gain_pct')::numeric,
      notes = jsonb_build_object('bars', v_width || 'm', 'trigger_src', j ->> 'trigger_src', 'mins_to_high', j -> 'mins_to_high', 'hi_px', j -> 'hi_px')
     where x.symbol = r.symbol and x.d = r.d;
  end loop;

  -- days without bars: the same trigger idea from the daily high / open (no time, no pattern)
  update _rr_out set trigger_px = round(greatest(prev_close * 1.3, o), 4), notes = jsonb_build_object('bars', null, 'trigger_src', 'daily_plus30')
   where trigger_px is null and h >= prev_close * 1.3;
  update _rr_out set trigger_px = o, notes = jsonb_build_object('bars', null, 'trigger_src', 'daily_open')
   where trigger_px is null and o > 0;
  update _rr_out set max_gain_pct = round((h - trigger_px) / trigger_px * 100, 2), close_gain_pct = round((c - trigger_px) / trigger_px * 100, 2)
   where max_gain_pct is null and trigger_px > 0;
  update _rr_out set price_bucket = runner_price_bucket(coalesce(trigger_px, prev_close));

  delete from runner_runs where run_start >= p_from;
  insert into runner_runs (symbol, d, run_id, run_start, day_no, runner_day, prev_close, o, h, l, c, hi_pct, close_pct, volume, dollars, float_shares, float_bucket, price_bucket,
                           prev_day_vol_x, premkt_vol, premkt_high, pattern, poc, hi_time, vwap_share, trigger_time, trigger_px, max_gain_pct, close_gain_pct, next_day_pct, notes)
  select symbol, d, run_id, run_start, day_no, runner_day, prev_close, o, h, l, c, hi_pct, close_pct, volume, dollars, float_shares, float_bucket, price_bucket,
         prev_day_vol_x, premkt_vol, premkt_high, pattern, poc, hi_time, vwap_share, trigger_time, trigger_px, max_gain_pct, close_gain_pct, next_day_pct, notes
    from _rr_out;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ---------------------------------------------------------------- the match
-- Past runs most like the live mover, best first. Order of importance:
--   1. same day number (Day 3 and later count as one group) AND same pattern     2. same float bucket     3. same price bucket
--   4. closest previous-day volume build-up (ratio)                              5. closest move so far (high % vs previous close)    then newest.
-- Only runs before p_d that have an outcome. The symbol's own recent days are left out.
-- p_move_pct (the live mover's move so far, %) and p_prev_vol_x are worked out from price_live / price_history when not given.
create or replace function public.runner_match(
  p_symbol text, p_d date, p_day_no integer, p_pattern text, p_float numeric, p_px numeric, p_n integer default 3,
  p_move_pct numeric default null, p_prev_vol_x numeric default null)
returns table (symbol text, d date, day_no integer, run_id text, pattern text, float_shares numeric, float_bucket text, price_bucket text,
               prev_day_vol_x numeric, hi_pct numeric, trigger_px numeric, max_gain_pct numeric, close_gain_pct numeric, next_day_pct numeric,
               mins_to_high numeric, same_day_pattern boolean, same_float boolean, same_price boolean, vol_gap numeric, move_gap numeric)
language plpgsql stable security definer set search_path to 'public' as $$
declare v_move numeric := p_move_pct; v_vol numeric := p_prev_vol_x; v_fb text := runner_float_bucket(p_float); v_pb text := runner_price_bucket(p_px);
begin
  if v_move is null then
    select round((l.price / nullif(l.prev_close, 0) - 1) * 100, 2) into v_move from price_live l where l.symbol = p_symbol and l.quote_date = p_d;
  end if;
  if v_vol is null then v_vol := runner_prev_vol_x(p_symbol, p_d); end if;
  return query
  select q.symbol, q.d, q.day_no, q.run_id, q.pattern, q.float_shares, q.float_bucket, q.price_bucket, q.prev_day_vol_x, q.hi_pct, q.trigger_px,
         q.max_gain_pct, q.close_gain_pct, q.next_day_pct, (q.notes ->> 'mins_to_high')::numeric,
         q.sdp, q.sf, q.sp, q.vg, q.mg
    from (
      select rr.*,
             (least(rr.day_no, 3) = least(p_day_no, 3) and p_pattern is not null and rr.pattern = p_pattern) sdp,
             (rr.float_bucket = v_fb) sf, (rr.price_bucket = v_pb) sp,
             case when v_vol is not null and rr.prev_day_vol_x is not null
                  then round(abs(ln(greatest(v_vol, 0.1)) - ln(greatest(rr.prev_day_vol_x, 0.1))), 3) end vg,
             case when v_move is not null then round(abs(v_move - rr.hi_pct), 2) end mg
        from runner_runs rr
       where rr.d < p_d and rr.max_gain_pct is not null
         and not (rr.symbol = p_symbol and rr.d >= p_d - 20)) q
   order by q.sdp desc, q.sf desc, q.sp desc, q.vg asc nulls last, q.mg asc nulls last, q.d desc
   limit p_n;
end $$;

-- ---------------------------------------------------------------- the nightly 5-minute bars job (same safeguards as bars_15m)
-- Which days of a stock are kept: from 1 trading day before to 3 trading days after each runner day of the last 60 days,
-- plus the days of its runner_alerts / fast_alerts of the last 2 days.
create or replace function public.bars_5m_keep_days(p_symbol text, p_now timestamptz default now()) returns date[]
language sql stable security definer set search_path to 'public' as $$
  with cal as (select trading_date dd, (row_number() over (order by trading_date))::integer i from price_history where symbol = 'SPY'),
  rd as (
    select d from runner_day_rows(p_now::date - 60, p_symbol) where is_runner
    union select a.d from runner_alerts a where a.symbol = p_symbol and a.d >= (p_now at time zone 'America/New_York')::date - 1
    union select (f.at at time zone 'America/New_York')::date from fast_alerts f where f.symbol = p_symbol and f.at >= p_now - interval '2 days')
  select coalesce(array_agg(distinct x.dd order by x.dd), '{}'::date[]) from (
    select c2.dd from rd join cal c1 on c1.dd = rd.d join cal c2 on c2.i between c1.i - 1 and c1.i + 3
    union select d from rd) x $$;

create or replace function public.bars_5m_universe_refresh() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare v_active integer;
begin
  drop table if exists _b5_want;
  create temp table _b5_want on commit drop as
    select symbol from runner_day_rows(current_date - 60) where is_runner
    union select a.symbol from runner_alerts a where a.d >= (now() at time zone 'America/New_York')::date - 1
    union select f.symbol from fast_alerts f where f.at >= now() - interval '2 days';
  insert into bars_5m_state (symbol) select symbol from _b5_want on conflict (symbol) do nothing;
  update bars_5m_state s set active = true where not s.active and s.symbol in (select symbol from _b5_want);
  update bars_5m_state s set active = false where s.active and s.symbol not in (select symbol from _b5_want);
  select count(*) into v_active from bars_5m_state where active;
  return v_active;
end $$;

-- Claims up to p_n stocks in one statement (never synced first, then oldest last_ok, then symbol). "Due" is the very same rule as bars_15m_due.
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
    returning s.symbol, s.last_ts, pick.rn)
  select c.symbol, c.last_ts, bars_5m_keep_days(c.symbol, p_now) from claimed c order by c.rn;
end $$;

-- Same start-up as bars_15m_kick(): the key and the address are read from an existing server function, so neither is written here.
-- Only 01:00-01:59 New York (the bars_15m job runs 21:00-00:59).
create or replace function public.bars_5m_kick(p_now timestamptz default now()) returns void
language plpgsql security definer set search_path to 'public' as $$
declare v_et timestamp := p_now at time zone 'America/New_York'; v_def text; v_key text; v_url text;
begin
  if extract(hour from v_et) <> 1 then return; end if;
  if not exists (select 1 from bars_5m_state s   -- read-only: the same rule as bars_5m_list, without claiming
                  where s.active and bars_15m_due(s.last_ts, s.last_ok, s.last_try, p_now)) then return; end if;
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/bars-5m-sync',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
end $$;

-- ---------------------------------------------------------------- nobody but the server may call any of it
revoke all on function public.runner_float_bucket(numeric) from public, anon, authenticated;
revoke all on function public.runner_price_bucket(numeric) from public, anon, authenticated;
revoke all on function public.runner_day_rows(date, text, boolean) from public, anon, authenticated;
revoke all on function public.runner_pattern_of(numeric, integer, timestamptz[], numeric[], numeric[], numeric[], numeric[], numeric[]) from public, anon, authenticated;
revoke all on function public.runner_prev_vol_x(text, date) from public, anon, authenticated;
revoke all on function public.runner_runs_refresh(date) from public, anon, authenticated;
revoke all on function public.runner_match(text, date, integer, text, numeric, numeric, integer, numeric, numeric) from public, anon, authenticated;
revoke all on function public.bars_5m_keep_days(text, timestamptz) from public, anon, authenticated;
revoke all on function public.bars_5m_universe_refresh() from public, anon, authenticated;
revoke all on function public.bars_5m_list(integer, timestamptz) from public, anon, authenticated;
revoke all on function public.bars_5m_kick(timestamptz) from public, anon, authenticated;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('bars-5m-sync', 'bars-5m-universe', 'runner-runs-refresh');
  perform cron.schedule('bars-5m-sync', '* 5-6 * * *', 'select public.bars_5m_kick()');
  perform cron.schedule('bars-5m-universe', '50 4 * * *', 'select public.bars_5m_universe_refresh()');
  perform cron.schedule('runner-runs-refresh', '15 7 * * *', 'select public.runner_runs_refresh(current_date - 30)');
end $$;

-- tonight's list (the backfill of the runs is a separate step after the bars job has run once: select public.runner_runs_refresh('2026-01-01');)
select public.bars_5m_universe_refresh();
