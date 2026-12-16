-- Run references for the Single Pattern pop-up (the blue 2-candle button): a stock's own runner history and the 3 most similar past runs of other stocks.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor.
--
--  * run_history(sym)              the stock's own runner days since 2024-01-01, newest first: date, day number, high %, close %, held half, day-2 %.
--                                  Runner day: previous close $0.20..$10, high >= +50% over the previous close, >= $1M traded (the rule in runner_day_rows,
--                                  plus the $0.20 floor). Day numbers count consecutive runner days. Read from price_history.
--  * run_refs(sym, day, now)       the 3 most similar past runs of OTHER stocks (from runner_runs, which starts 2026-01-01) and a summary line.
--                                  Order: same day number, same float speed group, similar price bucket, then the most similar path so far
--                                  (correlation of the % path from 4:00 to now; after 9:30 the regular-hours path as well). 5-minute bars when both stocks
--                                  have enough of them (bars_5m), otherwise 15-minute bars (bars_15m). "Now" can be given so a past day can be checked.
--  * run_ref_flags(symbols, day)   how many references each stock has (for the small "ref" chip next to a ticker).
--  Float speed groups (from the float): fast < 2M, mid 2M-6M, steady 6M+.
-- All functions are SECURITY DEFINER and readable by signed-in users only; they read runner_runs / bars / price_history that the app user cannot read directly.

create or replace function public.run_speed_group(p_float numeric) returns text
language sql immutable set search_path to 'public' as $$
  select case when p_float is null or p_float <= 0 then null when p_float < 2000000 then 'fast' when p_float < 6000000 then 'mid' else 'steady' end $$;

-- the shape label shown next to a reference (the names the playbook already uses for the day's pattern, in plain words)
create or replace function public.run_shape_label(p_pattern text) returns text
language sql immutable set search_path to 'public' as $$
  select case p_pattern
    when 'SMOOTH CLIMB' then 'steady climb'
    when 'A-B-C' then 'A-B-C-D (spike, pullback, base, grind)'
    when 'CONSOLIDATION BREAKOUT' then 'base, then breakout'
    when 'FADE' then 'high early, then fades'
    when 'SPIKE' then 'spike, then gives it back'
    when null then null
    else 'mixed' end $$;

-- ── own history ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.run_history(p_symbol text)
returns table(d date, day_no integer, hi_pct numeric, close_pct numeric, held_half boolean, day2_pct numeric)
language sql stable security definer set search_path to 'public' as $function$
  with r as (select x.* from public.runner_day_rows(date '2024-01-01', upper(p_symbol)) x),
  run_days as (select r.*, r.idx - (row_number() over (order by r.idx))::integer grp from r where r.is_runner and r.prev_close >= 0.20)
  select a.d,
         (row_number() over (partition by a.grp order by a.idx))::integer,   -- Day 1, 2, 3 ... of consecutive runner days
         a.hi_pct, a.close_pct,
         a.close_pct >= a.hi_pct / 2,                                         -- closed with at least half of the day's high gain still on
         round((n.c / nullif(a.c, 0) - 1) * 100, 2)                           -- the next trading day's close vs this day's close
    from run_days a left join r n on n.idx = a.idx + 1
   order by a.d desc
$function$;
revoke all on function public.run_history(text) from public, anon;
grant execute on function public.run_history(text) to authenticated, service_role;

-- ── how alike two days' paths are ─────────────────────────────────────────────────────────────────────────────────────────────
-- Correlation of the two % paths (close vs the previous close) over the bars that were finished inside [p_lo, p_hi) minutes of New York time.
create or replace function public.run_path_corr(p_width integer, p_sym text, p_d date, p_pc numeric, p_c_sym text, p_c_d date, p_c_pc numeric, p_lo integer, p_hi integer,
  out n integer, out r numeric)
language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if p_width not in (5, 15) or p_hi <= p_lo then n := 0; return; end if;
  execute format($f$
    with a as (select m, (c / $1 - 1) * 100 pct from (select (extract(hour from ts at time zone 'America/New_York') * 60 + extract(minute from ts at time zone 'America/New_York'))::integer m, c
                 from public.bars_%sm where symbol = $2 and (ts at time zone 'America/New_York')::date = $3) x where m >= $4 and m + $5 <= $6),
         b as (select m, (c / $7 - 1) * 100 pct from (select (extract(hour from ts at time zone 'America/New_York') * 60 + extract(minute from ts at time zone 'America/New_York'))::integer m, c
                 from public.bars_%sm where symbol = $8 and (ts at time zone 'America/New_York')::date = $9) y where m >= $4 and m + $5 <= $6)
    select count(*)::integer, corr(a.pct::numeric, b.pct::numeric) from a join b using (m)$f$, p_width, p_width)
  into n, r using p_pc, p_sym, p_d, p_lo, p_width, p_hi, p_c_pc, p_c_sym, p_c_d;
end $function$;
revoke all on function public.run_path_corr(integer, text, date, numeric, text, date, numeric, integer, integer) from public, anon, authenticated;

-- similarity of two days so far: the average of the pre-market and the regular-hours correlation (each needs 3 shared bars); null = no bars to compare
create or replace function public.run_path_sim(p_sym text, p_d date, p_c_sym text, p_c_d date, p_cutoff integer)
returns numeric language plpgsql stable security definer set search_path to 'public' as $function$
declare pc numeric; cpc numeric; w integer; pre record; reg record; vals numeric[]; best numeric;
begin
  select close into pc from price_history where symbol = p_sym and trading_date < p_d and close > 0 order by trading_date desc limit 1;
  select close into cpc from price_history where symbol = p_c_sym and trading_date < p_c_d and close > 0 order by trading_date desc limit 1;
  if pc is null or cpc is null then return null; end if;
  foreach w in array array[5, 15] loop
    select * into pre from public.run_path_corr(w, p_sym, p_d, pc, p_c_sym, p_c_d, cpc, 240, least(p_cutoff, 570));
    select * into reg from public.run_path_corr(w, p_sym, p_d, pc, p_c_sym, p_c_d, cpc, 570, p_cutoff);
    -- 5-minute bars only when there are enough of them to compare (6 shared bars in all); otherwise the 15-minute bars
    if w = 5 and coalesce(pre.n, 0) + coalesce(reg.n, 0) < 6 then continue; end if;
    vals := '{}';
    if coalesce(pre.n, 0) >= 3 and pre.r is not null then vals := vals || pre.r; end if;
    if coalesce(reg.n, 0) >= 3 and reg.r is not null then vals := vals || reg.r; end if;
    if array_length(vals, 1) > 0 then select avg(v) into best from unnest(vals) v; return round(best, 3); end if;
  end loop;
  return null;
end $function$;
revoke all on function public.run_path_sim(text, date, text, date, integer) from public, anon, authenticated;

-- the day number of a stock on a day: the run's own number if there is one, else the day after a run day, else 1
create or replace function public.run_day_no(p_symbol text, p_d date) returns integer
language sql stable security definer set search_path to 'public' as $$
  select coalesce(
    (select day_no from runner_runs where symbol = p_symbol and d = p_d),
    (select rr.day_no + 1 from runner_runs rr where rr.symbol = p_symbol
        and rr.d = (select max(trading_date) from price_history where symbol = p_symbol and trading_date < p_d)),
    1) $$;
revoke all on function public.run_day_no(text, date) from public, anon, authenticated;

-- ── the references ────────────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.run_refs(p_symbol text, p_d date default null, p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare
  v_sym text := upper(p_symbol); v_d date := coalesce(p_d, (p_now at time zone 'America/New_York')::date);
  v_prev_close numeric; v_float numeric; v_grp text; v_pbk text; v_day integer; v_cut integer;
  v_buckets text[] := array['<$1', '$1-2', '$2-5', '$5-10', '$10+'];
  v_refs jsonb; v_n integer; v_held integer; v_d2n integer; v_d2up integer; v_before integer; v_after integer; v_peak text; v_text text;
begin
  select close into v_prev_close from price_history where symbol = v_sym and trading_date < v_d and close > 0 order by trading_date desc limit 1;
  select float_shares into v_float from symbol_float where symbol = v_sym;
  v_grp := public.run_speed_group(v_float); v_pbk := public.runner_price_bucket(v_prev_close); v_day := public.run_day_no(v_sym, v_d);
  -- how far the day has got: the time now when it is today (4:00 AM at the earliest), the whole day for an earlier day
  v_cut := case when v_d = (p_now at time zone 'America/New_York')::date
             then greatest(240, (extract(hour from p_now at time zone 'America/New_York') * 60 + extract(minute from p_now at time zone 'America/New_York'))::integer) else 1200 end;
  with pool as (
    select rr.*, (rr.day_no = v_day) dm, (v_grp is not null and public.run_speed_group(rr.float_shares) = v_grp) fm,
           (v_pbk is not null and abs(coalesce(array_position(v_buckets, rr.price_bucket), 99) - coalesce(array_position(v_buckets, v_pbk), -99)) <= 1) pm
      from runner_runs rr where rr.symbol <> v_sym and rr.d < v_d
     order by (rr.day_no = v_day) desc, (v_grp is not null and public.run_speed_group(rr.float_shares) = v_grp) desc, rr.d desc
     limit 150),   -- the path is compared for the 150 best matches on day number and float, the rest cannot beat them
  scored as (select p.*, public.run_path_sim(v_sym, v_d, p.symbol, p.d, v_cut) sim from pool p),
  top3 as (select * from scored order by dm desc, fm desc, pm desc, sim desc nulls last, d desc, symbol limit 3)
  select coalesce(jsonb_agg(jsonb_build_object(
      'symbol', t.symbol, 'd', t.d, 'day_no', t.day_no, 'float', t.float_shares, 'speed', public.run_speed_group(t.float_shares),
      'shape', public.run_shape_label(t.pattern), 'hi_pct', t.hi_pct, 'close_pct', t.close_pct,
      'held_half', t.close_pct >= t.hi_pct / 2, 'day2_pct', t.next_day_pct,
      'hi_time', to_char(t.hi_time at time zone 'America/New_York', 'HH24:MI'), 'peak_before_11', (t.hi_time at time zone 'America/New_York')::time < time '11:00',
      'sim', t.sim, 'same_day_no', t.dm, 'same_float_group', t.fm, 'similar_price', t.pm) order by t.dm desc, t.fm desc, t.pm desc, t.sim desc nulls last, t.d desc, t.symbol), '[]'::jsonb),
    count(*)::integer, count(*) filter (where t.close_pct >= t.hi_pct / 2)::integer,
    count(*) filter (where t.next_day_pct is not null)::integer, count(*) filter (where t.next_day_pct > 0)::integer,
    count(*) filter (where t.hi_time is not null and (t.hi_time at time zone 'America/New_York')::time < time '11:00')::integer,
    count(*) filter (where t.hi_time is not null and (t.hi_time at time zone 'America/New_York')::time >= time '11:00')::integer
  into v_refs, v_n, v_held, v_d2n, v_d2up, v_before, v_after from top3 t;
  v_peak := case when v_before + v_after = 0 then null when v_before > v_after then 'before' when v_after > v_before then 'after' else 'around' end;
  v_text := case when v_n = 0 then null else format('held half %s of %s · day 2 up %s of %s · peak usually %s',
      v_held, v_n, v_d2up, v_d2n, case v_peak when 'before' then 'before 11:00' when 'after' then 'after 11:00' when 'around' then 'around 11:00' else 'unknown' end) end;
  return jsonb_build_object('symbol', v_sym, 'd', v_d, 'day_no', v_day, 'float', v_float, 'speed', v_grp,
    'speed_label', case v_grp when 'fast' then '⚡ fast mover' when 'steady' then 'steady climber' end,
    'refs', v_refs, 'n', v_n, 'held_half', v_held, 'day2_up', v_d2up, 'day2_n', v_d2n, 'peak', v_peak, 'summary', v_text);
end $function$;
revoke all on function public.run_refs(text, date, timestamptz) from public, anon;
grant execute on function public.run_refs(text, date, timestamptz) to authenticated, service_role;

-- ── the "ref" chip: how many references each stock has (same day number as the stock today, runs of other stocks) ─────────────────────
create or replace function public.run_ref_flags(p_symbols text[], p_d date default null)
returns table(symbol text, n_refs integer)
language sql stable security definer set search_path to 'public' as $function$
  with s as (select distinct upper(x) sym from unnest(p_symbols[1:60]) x where x ~ '^[A-Za-z]{1,6}$'),
  dn as (select s.sym, public.run_day_no(s.sym, coalesce(p_d, (now() at time zone 'America/New_York')::date)) day_no from s)
  select dn.sym, (select count(*)::integer from runner_runs rr where rr.symbol <> dn.sym and rr.day_no = dn.day_no and rr.d < coalesce(p_d, (now() at time zone 'America/New_York')::date)) from dn
$function$;
revoke all on function public.run_ref_flags(text[], date) from public, anon;
grant execute on function public.run_ref_flags(text[], date) to authenticated, service_role;
