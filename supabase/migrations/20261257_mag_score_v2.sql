-- MAG 7+ SCORES, VERSION 2 (STEP 320): count the SPIKE UP (the peak above the start price, even if it is given back), add a TODAY score,
-- and give yesterday's real result. Builds on 20261256 (run that one first). NOT applied by Claude: reviewed first, then run in the SQL Editor. Safe to run again.
-- The last line rebuilds the statistics once.
--
-- SPIKE (OPEN 9:30-10:30 and CLOSE 3:45-4:00): spike_up = the window's highest high - the price at the start of the window (the open of its first bar).
--   On days that have 1-minute candles (bars_1m, at least 80% of the window's minutes) the high, the low and the start price come from them, else from the 15-minute bars.
--   A "spike day" is spike_up >= max($0.25, 0.15% of that price). Per bucket: spike_pct = % of days that were spike days, avg_peak_usd = average spike_up on spike days,
--   avg_dip_usd = average (start price - lowest low) over all days (information only), peak_slot = the bar (15 minutes, or 5 minutes once bars_1m holds 20+ days)
--   that held the high most often, peak_minute = the most common minute of the high (from bars_1m on days that have 1-minute data, else the bar).
-- TODAY: how often the stock closes above yesterday's close, and the average $ on up days / down days, from yesterday's direction (close vs the close before),
--   yesterday's shape (where it closed in its day range: high / middle / low third), the after-hours move (4 PM close -> last price before 8 PM: up / flat / down at +/-0.3%),
--   the pre-market move (vs yesterday's close: gap up >= +1%, slight up, slight down, gap down <= -1%) and the group's pre-market strength (the OTHER stocks, +/-0.5%).
--   Buckets, deepest first: all five factors / without the group / after-hours + pre-market / pre-market only.
-- Buckets, the fallback ladder (own bucket with n >= 15 at each depth, then all MAG 7+ pooled at each depth), the 15-day rule and the colours are the same as in 20261256.
--
-- mag_score_stats gets the spike columns and a third window, 'today'. The old columns and the old function mag_open_close_score() keep working.
-- mag_scores_v2(p_now)  ONE call: TODAY, OPEN and CLOSE per stock, plus yesterday's real numbers. Read-only for signed-in users; reads only tables the server already fills.

alter table public.mag_score_stats add column if not exists spike_pct numeric;
alter table public.mag_score_stats add column if not exists avg_peak_usd numeric;
alter table public.mag_score_stats add column if not exists avg_dip_usd numeric;
alter table public.mag_score_stats add column if not exists peak_minute text;
alter table public.mag_score_stats add column if not exists peak_slot text;
alter table public.mag_score_stats drop constraint if exists mag_score_stats_window_check;
alter table public.mag_score_stats add constraint mag_score_stats_window_check check ("window" in ('open', 'close', 'today'));

-- 0) small helpers: minute of the day in New York time, and its text ('9:45', '15:56')
create or replace function public.mag_mod(p_ts timestamptz) returns integer language sql stable as $fn$
  select (extract(hour from p_ts at time zone 'America/New_York') * 60 + extract(minute from p_ts at time zone 'America/New_York'))::int
$fn$;
create or replace function public.mag_hm(p_t integer) returns text language sql immutable as $fn$
  select (p_t / 60)::text || ':' || lpad((p_t % 60)::text, 2, '0')
$fn$;

-- 1) one row per stock and FULL regular session (same rule as before: weekday, a 9:30 bar, a last quarter hour that traded, mid-day volume; half days drop out),
--    from the 15-minute bars: the day's levels, the pre-market and the after-hours (bars_15m runs 4:00 AM - 8:00 PM). p_from limits how far back it reads.
create or replace function public.mag_day_facts(p_from timestamptz default null)
returns table(symbol text, d date, o930 numeric, c345 numeric, hi numeric, lo numeric, o1445 numeric, pm numeric, dclose numeric, rhi numeric, rlo numeric, ah numeric)
language sql stable set search_path = public as $fn$
  with mag as (select distinct s.symbol from public.sp_compare s where s.list = 'mag7'),
  b as (
    select x.symbol, (x.ts at time zone 'America/New_York')::date d, public.mag_mod(x.ts) t,
           round(x.o::numeric, 4) o, round(x.h::numeric, 4) h, round(x.l::numeric, 4) l, round(x.c::numeric, 4) c, coalesce(x.v, 0)::numeric v
    from public.bars_15m x join mag on mag.symbol = x.symbol
    where (p_from is null or x.ts >= p_from) and extract(isodow from x.ts at time zone 'America/New_York') <= 5
  ),
  ok as (
    select b.symbol, b.d from b group by b.symbol, b.d
    having bool_or(b.t = 570) and bool_or(b.t >= 945 and b.t < 960)
       and coalesce(sum(b.v) filter (where b.t >= 600 and b.t < 780), 0) > 0
       and coalesce(sum(b.v) filter (where b.t >= 945 and b.t < 960), 0) >= 0.4 * sum(b.v) filter (where b.t >= 600 and b.t < 780) / 12
  )
  select ok.symbol, ok.d,
    max(b.o) filter (where b.t = 570),
    (array_agg(b.c order by b.t desc) filter (where b.t >= 570 and b.t < 945))[1],
    max(b.h) filter (where b.t >= 570 and b.t < 945),
    min(b.l) filter (where b.t >= 570 and b.t < 945),
    max(b.o) filter (where b.t = 885),
    (array_agg(b.c order by b.t desc) filter (where b.t >= 240 and b.t < 570))[1],
    (array_agg(b.c order by b.t desc) filter (where b.t >= 570 and b.t < 960))[1],
    max(b.h) filter (where b.t >= 570 and b.t < 960),
    min(b.l) filter (where b.t >= 570 and b.t < 960),
    (array_agg(b.c order by b.t desc) filter (where b.t >= 960 and b.t < 1200))[1]
  from ok join b on b.symbol = ok.symbol and b.d = ok.d
  group by ok.symbol, ok.d
$fn$;

-- 2) every day of every stock as ONE observation per window ('open', 'close', 'today'): its bucket names (deepest first) and what happened.
--    open / close: peak_usd (highest high - start price), dip_usd, spike (peak >= max($0.25, 0.15%)), the bar and the minute of the high.
--    today: up (close above yesterday's close) and usd (the difference).
create or replace function public.mag_spike_obs(p_min integer default 15)
returns table("window" text, symbol text, d date, l0 text, l1 text, l2 text, l3 text, peak_usd numeric, dip_usd numeric, spike boolean, peak_slot text, peak_min text, up boolean, usd numeric)
language sql stable set search_path = public as $fn$
  with mag as (select distinct s.symbol from public.sp_compare s where s.list = 'mag7'),
  st as (
    select f.*, lag(f.dclose) over w pc, lag(f.dclose, 2) over w ppc, lag(f.o930) over w po, lag(f.rhi) over w yhi, lag(f.rlo) over w ylo, lag(f.ah) over w yah
    from public.mag_day_facts(null) f window w as (partition by f.symbol order by f.d)
  ),
  st2 as (
    select st.*, (st.c345 / st.o930 - 1) * 100 daypct,
           case when st.pm is not null and st.pc > 0 then (st.pm / st.pc - 1) * 100 end pmpct,
           case when st.hi > st.lo then (st.c345 - st.lo) / (st.hi - st.lo) else 0.5 end posn
    from st where st.o930 > 0 and st.c345 is not null
  ),
  gr as (   -- the OTHER stocks at the same moment: never the stock itself
    select s.symbol, s.d,
      (select count(*) from st2 x where x.d = s.d and x.symbol <> s.symbol) others,
      (select avg(x.daypct) from st2 x where x.d = s.d and x.symbol <> s.symbol) gday,
      (select count(*) from st2 x where x.d = s.d and x.symbol <> s.symbol and x.pmpct is not null) gpm_n,
      (select avg(x.pmpct) from st2 x where x.d = s.d and x.symbol <> s.symbol and x.pmpct is not null) gpm
    from st2 s
  ),
  lab as (
    select s.symbol, s.d, s.dclose, s.pc,
      case when s.posn >= 0.8 then 'high' when s.posn <= 0.2 then 'low' else 'mid' end pos,
      case when s.c345 > s.o930 then 'day-up' else 'day-dn' end dayd,
      case when s.o1445 > 0 then case when s.c345 > s.o1445 then 'hr-up' else 'hr-dn' end end hourd,
      case when g.others >= 3 then case when g.gday >= 0.5 then 'grp-strong' when g.gday <= -0.5 then 'grp-weak' else 'grp-flat' end end grp,
      case when s.pmpct is null then null when s.pmpct >= 1 then 'gapup' when s.pmpct >= 0 then 'up' when s.pmpct > -1 then 'down' else 'gapdn' end gap,
      case when s.pc is null or s.po is null then null when s.pc > s.po then 'prev-up' else 'prev-dn' end prevd,
      case when g.gpm_n >= 3 then case when g.gpm >= 0.5 then 'grp-strong' when g.gpm <= -0.5 then 'grp-weak' else 'grp-flat' end end pgrp,
      case when s.pc is null or s.ppc is null then null when s.pc > s.ppc then 'y-up' else 'y-dn' end ydir,
      case when s.pc is null or s.yhi is null or s.ylo is null then null
           when s.yhi > s.ylo then case when (s.pc - s.ylo) / (s.yhi - s.ylo) >= 2.0 / 3 then 'ysh-high' when (s.pc - s.ylo) / (s.yhi - s.ylo) <= 1.0 / 3 then 'ysh-low' else 'ysh-mid' end
           else 'ysh-mid' end ysh,
      case when s.pc > 0 and s.yah is not null then case when s.yah / s.pc - 1 >= 0.003 then 'ah-up' when s.yah / s.pc - 1 <= -0.003 then 'ah-dn' else 'ah-flat' end end ah
    from st2 s join gr g on g.symbol = s.symbol and g.d = s.d
  ),
  b as (select * from public.mag_score_bars(p_min) x where extract(isodow from x.d) <= 5),
  oc as (   -- each window as one move: the start price, the highest high (and the bar it was in), the lowest low
    select l.symbol, l.d, sp.w, (array_agg(b.o order by b.t))[1] o, max(b.h) hh, min(b.l) ll, (array_agg(b.t order by b.h desc, b.t))[1] pt
    from lab l cross join (values ('open', 570, 630), ('close', 945, 960)) sp(w, a, e)
    join b on b.symbol = l.symbol and b.d = l.d and b.t >= sp.a and b.t < sp.e
    group by l.symbol, l.d, sp.w
  ),
  m1 as (   -- the 1-minute candles, only on days where at least 80% of the window's minutes exist: the real high, its minute, the lowest low, the start price
    select x.symbol, x.d, x.w, max(x.h) hh, min(x.l) ll, (array_agg(x.o order by x.ts))[1] o, (array_agg(public.mag_hm(x.t) order by x.h desc, x.ts))[1] hm
    from (select c.symbol, (c.ts at time zone 'America/New_York')::date d, sp.w, public.mag_mod(c.ts) t, c.o, c.h, c.l, c.ts, sp.n,
                 count(*) over (partition by c.symbol, (c.ts at time zone 'America/New_York')::date, sp.w) cnt
          from public.bars_1m c join mag on mag.symbol = c.symbol
          cross join (values ('open', 570, 630, 60), ('close', 945, 960, 15)) sp(w, a, e, n)
          where public.mag_mod(c.ts) >= sp.a and public.mag_mod(c.ts) < sp.e) x
    where x.cnt >= 0.8 * x.n
    group by x.symbol, x.d, x.w
  )
  select oc.w, oc.symbol, oc.d,
         case when oc.w = 'close' then case when l.hourd is not null and l.grp is not null then l.pos || '|' || l.dayd || '|' || l.hourd || '|' || l.grp end
              else case when l.prevd is not null and l.pgrp is not null then l.gap || '|' || l.prevd || '|' || l.pgrp end end,
         case when oc.w = 'close' then case when l.hourd is not null then l.pos || '|' || l.dayd || '|' || l.hourd end
              else case when l.prevd is not null then l.gap || '|' || l.prevd end end,
         case when oc.w = 'close' then l.pos || '|' || l.dayd else l.gap end,
         null::text,
         round(coalesce(m1.hh, oc.hh) - coalesce(m1.o, oc.o), 4), round(coalesce(m1.o, oc.o) - coalesce(m1.ll, oc.ll), 4),
         (coalesce(m1.hh, oc.hh) - coalesce(m1.o, oc.o)) >= greatest(0.25, 0.0015 * coalesce(m1.o, oc.o)),
         public.mag_hm(oc.pt) || '-' || public.mag_hm(oc.pt + p_min), m1.hm, null::boolean, null::numeric
  from oc join lab l on l.symbol = oc.symbol and l.d = oc.d left join m1 on m1.symbol = oc.symbol and m1.d = oc.d and m1.w = oc.w
  where case when oc.w = 'close' then true else l.gap is not null end
  union all
  select 'today', l.symbol, l.d,
         l.ydir || '|' || l.ysh || '|' || l.ah || '|' || l.gap || '|' || l.pgrp,
         l.ydir || '|' || l.ysh || '|' || l.ah || '|' || l.gap,
         l.ah || '|' || l.gap,
         l.gap,
         null::numeric, null::numeric, null::boolean, null::text, null::text, l.dclose > l.pc, round(l.dclose - l.pc, 4)
  from lab l where l.gap is not null and l.pc is not null
$fn$;

-- 3) the statistics: every observation counted at all its depths, for its stock and for all stocks together
create or replace function public.mag_spike_rows(p_min integer default 15)
returns table("window" text, symbol text, bucket text, slot text, n integer, up_pct numeric, avg_up_usd numeric, avg_dn_usd numeric,
              spike_pct numeric, avg_peak_usd numeric, avg_dip_usd numeric, peak_minute text, peak_slot text)
language sql stable set search_path = public as $fn$
  with lv as (
    select o."window" w, s.sym symbol, x.bucket, o.peak_usd, o.dip_usd, o.spike, o.peak_slot, o.peak_min, o.up, o.usd
    from public.mag_spike_obs(p_min) o
    cross join lateral (values (o.symbol), ('*')) s(sym)
    cross join lateral (values (o.l0), (o.l1), (o.l2), (o.l3)) x(bucket)
    where x.bucket is not null
  )
  select lv.w, lv.symbol, lv.bucket, case when lv.w = 'today' then 'day' else 'win' end, count(*)::int,
         case when lv.w = 'today' then round(100.0 * avg(lv.up::int), 1) else round(100.0 * avg(lv.spike::int), 1) end,
         case when lv.w = 'today' then round(avg(lv.usd) filter (where lv.up), 4) end,
         case when lv.w = 'today' then round(avg(lv.usd) filter (where not lv.up), 4) end,
         case when lv.w <> 'today' then round(100.0 * avg(lv.spike::int), 1) end,
         case when lv.w <> 'today' then round(avg(lv.peak_usd) filter (where lv.spike), 4) end,
         case when lv.w <> 'today' then round(avg(lv.dip_usd), 4) end,
         case when lv.w <> 'today' then coalesce(mode() within group (order by lv.peak_min), mode() within group (order by lv.peak_slot)) end,
         case when lv.w <> 'today' then mode() within group (order by lv.peak_slot) end
  from lv group by lv.w, lv.symbol, lv.bucket
$fn$;

-- 4) the rebuild: the old rows (close-to-close per slot, kept so nothing breaks) plus the new spike / TODAY rows. An empty result never wipes the old table.
create or replace function public.mag_score_build(p_min integer default null) returns integer
language plpgsql security definer set search_path to 'public' as $fn$
declare v_days integer; v_min integer; v_rows integer;
begin
  select count(distinct q.d) into v_days from (
    select (c.ts at time zone 'America/New_York')::date d from public.bars_1m c
    where extract(hour from c.ts at time zone 'America/New_York') * 60 + extract(minute from c.ts at time zone 'America/New_York') between 570 and 944
    group by c.symbol, (c.ts at time zone 'America/New_York')::date having count(*) >= 300) q;
  v_min := coalesce(p_min, case when v_days >= 20 then 5 else 15 end);
  drop table if exists pg_temp.mag_build_tmp;
  create temp table mag_build_tmp on commit drop as select * from public.mag_score_stats where false;
  insert into mag_build_tmp ("window", symbol, bucket, slot, n, up_pct, avg_up_usd, avg_dn_usd, best_slot, updated_at)
    select r."window", r.symbol, r.bucket, r.slot, r.n, r.up_pct, r.avg_up_usd, r.avg_dn_usd, r.best_slot, now() from public.mag_score_rows(v_min) r;
  insert into mag_build_tmp ("window", symbol, bucket, slot, n, up_pct, avg_up_usd, avg_dn_usd, spike_pct, avg_peak_usd, avg_dip_usd, peak_minute, peak_slot, updated_at)
    select r."window", r.symbol, r.bucket, r.slot, r.n, r.up_pct, r.avg_up_usd, r.avg_dn_usd, r.spike_pct, r.avg_peak_usd, r.avg_dip_usd, r.peak_minute, r.peak_slot, now() from public.mag_spike_rows(v_min) r;
  select count(*) into v_rows from mag_build_tmp;
  if v_rows > 0 then
    delete from public.mag_score_stats where true;
    insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, avg_up_usd, avg_dn_usd, best_slot, spike_pct, avg_peak_usd, avg_dip_usd, peak_minute, peak_slot, updated_at)
      select t."window", t.symbol, t.bucket, t.slot, t.n, t.up_pct, t.avg_up_usd, t.avg_dn_usd, t.best_slot, t.spike_pct, t.avg_peak_usd, t.avg_dip_usd, t.peak_minute, t.peak_slot, t.updated_at from mag_build_tmp t;
  end if;
  drop table if exists pg_temp.mag_build_tmp;
  return v_rows;
end $fn$;

-- 5) which row of the table a live state uses (new rows only: slot 'win' / 'day'): own bucket with n >= 15 at each depth, then the pooled one, same order
create or replace function public.mag_score_pick2(p_win text, p_symbol text, p_l0 text, p_l1 text, p_l2 text, p_l3 text default null)
returns table(level_used text, bucket text, n integer, up_pct numeric, avg_up_usd numeric, avg_dn_usd numeric, spike_pct numeric, avg_peak_usd numeric, avg_dip_usd numeric,
              peak_minute text, peak_slot text, updated_at timestamptz)
language sql stable security definer set search_path to 'public' as $fn$
  select c.lvl, c.bucket, c.n, c.up_pct, c.avg_up_usd, c.avg_dn_usd, c.spike_pct, c.avg_peak_usd, c.avg_dip_usd, c.peak_minute, c.peak_slot, c.updated_at
  from (
    select 1 ord, 'stock' lvl, t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = p_symbol and t.bucket = p_l0
    union all select 2, 'stock-coarse', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = p_symbol and t.bucket = p_l1
    union all select 3, 'stock-coarse', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = p_symbol and t.bucket = p_l2
    union all select 4, 'stock-coarse', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = p_symbol and t.bucket = p_l3
    union all select 5, 'all MAG 7+', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = '*' and t.bucket = p_l0
    union all select 6, 'all MAG 7+', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = '*' and t.bucket = p_l1
    union all select 7, 'all MAG 7+', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = '*' and t.bucket = p_l2
    union all select 8, 'all MAG 7+', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = '*' and t.bucket = p_l3
  ) c
  where c.n >= 15 and c.slot in ('win', 'day')
  order by c.ord limit 1
$fn$;

-- 6) the live scores: ONE call, one row per stock: TODAY, OPEN and CLOSE, and what yesterday really did.
--    "Today" is the New York date of p_now (the last weekday on a weekend). The pre-market move is the live pre-market price until the open, then the 9:29 snapshot (mag_snap)
--    for the rest of the day, so the TODAY and OPEN scores stay fixed after 9:30. The CLOSE score uses the live price against today's range (so far, until 3:45).
--    Yesterday = the last full session before today.
create or replace function public.mag_scores_v2(p_now timestamptz default now())
returns table(symbol text,
  today_pct numeric, today_n integer, today_level text, today_words text, today_avg_up_usd numeric, today_avg_dn_usd numeric,
  open_pct numeric, open_n integer, open_level text, open_words text, open_avg_peak_usd numeric, open_avg_dip_usd numeric, open_slot text, open_minute text,
  close_pct numeric, close_n integer, close_level text, close_words text, close_avg_peak_usd numeric, close_avg_dip_usd numeric, close_minute text,
  stats_at timestamptz, sector text, sector_pct numeric,
  yday_date date, yday_chg_usd numeric, yday_chg_pct numeric,
  yday_open_peak_usd numeric, yday_open_peak_time text, yday_open_close_usd numeric,
  yday_close_peak_usd numeric, yday_close_peak_time text, yday_close_close_usd numeric)
language sql stable security definer set search_path to 'public' as $fn$
  with et as (select p_now at time zone 'America/New_York' t),
  td as (select (case extract(isodow from et.t) when 6 then et.t::date - 1 when 7 then et.t::date - 2 else et.t::date end) d from et),
  mag as (select distinct s.symbol from public.sp_compare s where s.list = 'mag7'),
  live as (
    select p.symbol, p.quote_date qd, p.price px, p.day_open dopen, p.day_high dhigh, p.day_low dlow,
      case when p.quote_date = td.d and p.day_open > 0 then ((p.price / p.day_open - 1) * 100)::numeric end daypct,
      (case when p.market_state = 'PRE' then coalesce(p.ext_change_pct, case when p.price > 0 and p.ext_price > 0 then (p.ext_price / p.price - 1) * 100 end)
            else (select (sn.px / p.prev_close - 1) * 100 from public.mag_snap sn where sn.symbol = p.symbol and sn.d = td.d and sn.slot = 'pre' and p.prev_close > 0) end)::numeric pmpct,
      (select sn.px from public.mag_snap sn where sn.symbol = p.symbol and sn.d = td.d and sn.slot = 'h1445') s1445
    from public.price_live p join mag on mag.symbol = p.symbol cross join td where p.price > 0
  ),
  grp as (
    select l.symbol,
      (select count(*) from live o where o.symbol <> l.symbol and o.daypct is not null)::int gd_n, (select avg(o.daypct) from live o where o.symbol <> l.symbol and o.daypct is not null) gday,
      (select count(*) from live o where o.symbol <> l.symbol and o.pmpct is not null)::int gp_n, (select avg(o.pmpct) from live o where o.symbol <> l.symbol and o.pmpct is not null) gpm
    from live l
  ),
  yf as (
    select f.symbol, f.d, f.o930, f.dclose, f.rhi, f.rlo, f.ah, row_number() over (partition by f.symbol order by f.d desc) rn
    from public.mag_day_facts(p_now - interval '25 days') f cross join td where f.d < td.d
  ),
  y1 as (select * from yf where rn = 1),
  y2 as (select * from yf where rn = 2),
  s as (
    select l.symbol, l.qd, l.px, l.dopen, l.dhigh, l.dlow, l.pmpct, l.s1445, g.gd_n, g.gday, g.gp_n, g.gpm, td.d tdate,
           y1.d yd, y1.dclose pc, y1.o930 po, y1.rhi yhi, y1.rlo ylo, y1.ah yah, y2.dclose ppc
    from live l join grp g on g.symbol = l.symbol cross join td left join y1 on y1.symbol = l.symbol left join y2 on y2.symbol = l.symbol
  ),
  lab as (
    select s.*,
      case when s.pmpct is null then null when s.pmpct >= 1 then 'gapup' when s.pmpct >= 0 then 'up' when s.pmpct > -1 then 'down' else 'gapdn' end gap,
      case when s.pc is null or s.po is null then null when s.pc > s.po then 'prev-up' else 'prev-dn' end prevd,
      case when s.gp_n >= 3 then case when s.gpm >= 0.5 then 'grp-strong' when s.gpm <= -0.5 then 'grp-weak' else 'grp-flat' end end pgrp,
      case when s.qd = s.tdate and s.dhigh > s.dlow and s.dopen > 0 then case when (s.px - s.dlow) / (s.dhigh - s.dlow) >= 0.8 then 'high' when (s.px - s.dlow) / (s.dhigh - s.dlow) <= 0.2 then 'low' else 'mid' end end pos,
      case when s.qd = s.tdate and s.dopen > 0 then case when s.px > s.dopen then 'day-up' else 'day-dn' end end dayd,
      case when s.qd = s.tdate and s.s1445 > 0 then case when s.px > s.s1445 then 'hr-up' else 'hr-dn' end end hourd,
      case when s.qd = s.tdate and s.gd_n >= 3 then case when s.gday >= 0.5 then 'grp-strong' when s.gday <= -0.5 then 'grp-weak' else 'grp-flat' end end grp,
      case when s.pc is null or s.ppc is null then null when s.pc > s.ppc then 'y-up' else 'y-dn' end ydir,
      case when s.pc is null or s.yhi is null or s.ylo is null then null
           when s.yhi > s.ylo then case when (s.pc - s.ylo) / (s.yhi - s.ylo) >= 2.0 / 3 then 'ysh-high' when (s.pc - s.ylo) / (s.yhi - s.ylo) <= 1.0 / 3 then 'ysh-low' else 'ysh-mid' end
           else 'ysh-mid' end ysh,
      case when s.pc > 0 and s.yah is not null then case when s.yah / s.pc - 1 >= 0.003 then 'ah-up' when s.yah / s.pc - 1 <= -0.003 then 'ah-dn' else 'ah-flat' end end ah
    from s
  ),
  bk as (
    select lab.*,
      lab.gap || '|' || lab.prevd || '|' || lab.pgrp o0, lab.gap || '|' || lab.prevd o1, lab.gap o2,
      lab.pos || '|' || lab.dayd || '|' || lab.hourd || '|' || lab.grp c0, lab.pos || '|' || lab.dayd || '|' || lab.hourd c1, lab.pos || '|' || lab.dayd c2,
      lab.ydir || '|' || lab.ysh || '|' || lab.ah || '|' || lab.gap || '|' || lab.pgrp t0, lab.ydir || '|' || lab.ysh || '|' || lab.ah || '|' || lab.gap t1, lab.ah || '|' || lab.gap t2, lab.gap t3,
      case when lab.pmpct is null then null else (case lab.gap when 'gapup' then 'gap up ' when 'up' then 'slight up ' when 'down' then 'slight down ' else 'gap down ' end)
           || case when lab.pmpct >= 0 then '+' else '' end || round(lab.pmpct, 1) || '%' end gapw,
      case lab.pgrp when 'grp-strong' then 'group strong' when 'grp-flat' then 'group flat' when 'grp-weak' then 'group weak' end pgrpw
    from lab
  ),
  yb as (
    select x.symbol, public.mag_mod(x.ts) t, x.o::numeric o, x.h::numeric h, x.c::numeric c
    from public.bars_15m x join y1 on y1.symbol = x.symbol and (x.ts at time zone 'America/New_York')::date = y1.d
    where x.ts >= p_now - interval '25 days'
  ),
  yw as (
    select y.symbol, sp.w, (array_agg(y.o order by y.t))[1] o, max(y.h) hh, (array_agg(y.c order by y.t desc))[1] c, (array_agg(y.t order by y.h desc, y.t))[1] pt
    from yb y cross join (values ('open', 570, 630), ('close', 945, 960)) sp(w, a, e) where y.t >= sp.a and y.t < sp.e
    group by y.symbol, sp.w
  ),
  ym as (   -- yesterday's 1-minute candles (if the day has them): the real high and its minute, the start price, the last close
    select x.symbol, x.w, max(x.h) hh, (array_agg(x.o order by x.ts))[1] o, (array_agg(x.c order by x.ts desc))[1] c, (array_agg(public.mag_hm(x.t) order by x.h desc, x.ts))[1] hm
    from (select c.symbol, sp.w, public.mag_mod(c.ts) t, c.o, c.h, c.c, c.ts, sp.n, count(*) over (partition by c.symbol, sp.w) cnt
          from public.bars_1m c join y1 on y1.symbol = c.symbol and (c.ts at time zone 'America/New_York')::date = y1.d
          cross join (values ('open', 570, 630, 60), ('close', 945, 960, 15)) sp(w, a, e, n)
          where public.mag_mod(c.ts) >= sp.a and public.mag_mod(c.ts) < sp.e) x
    where x.cnt >= 0.8 * x.n
    group by x.symbol, x.w
  ),
  sec as (
    select ss.symbol, ss.sector,
      (select case when count(*) >= 3 then round(avg(m.change_pct), 2) end
       from public.symbol_sectors s2 join public.market_live m on m.symbol = s2.symbol where s2.sector = ss.sector and s2.symbol <> ss.symbol and m.change_pct is not null) pct
    from public.symbol_sectors ss join mag on mag.symbol = ss.symbol
  )
  select b.symbol,
    tp.up_pct, tp.n, tp.level_used,
    case when b.gap is not null then concat_ws(' · ', case b.ydir when 'y-up' then 'yesterday ↑' when 'y-dn' then 'yesterday ↓' end,
        case b.ysh when 'ysh-high' then 'closed in the top third' when 'ysh-low' then 'closed in the bottom third' when 'ysh-mid' then 'closed in the middle' end,
        case b.ah when 'ah-up' then 'after-hours up' when 'ah-dn' then 'after-hours down' when 'ah-flat' then 'after-hours flat' end, b.gapw, b.pgrpw) end,
    tp.avg_up_usd, tp.avg_dn_usd,
    op.spike_pct, op.n, op.level_used,
    case when b.gap is not null then concat_ws(' · ', b.gapw, case b.prevd when 'prev-up' then 'prev day ↑' when 'prev-dn' then 'prev day ↓' end, b.pgrpw) end,
    op.avg_peak_usd, op.avg_dip_usd, op.peak_slot, op.peak_minute,
    cp.spike_pct, cp.n, cp.level_used,
    case when b.pos is not null then concat_ws(' · ', case b.pos when 'high' then 'near the day''s high' when 'low' then 'near the day''s low' else 'middle of range' end,
        case b.dayd when 'day-up' then 'day ↑' else 'day ↓' end, case b.hourd when 'hr-up' then 'last hr ↑' when 'hr-dn' then 'last hr ↓' end,
        case b.grp when 'grp-strong' then 'group strong' when 'grp-flat' then 'group flat' when 'grp-weak' then 'group weak' end) end,
    cp.avg_peak_usd, cp.avg_dip_usd, cp.peak_minute,
    coalesce(tp.updated_at, op.updated_at, cp.updated_at), sc.sector, sc.pct,
    b.yd, round(b.pc - b.ppc, 2), case when b.ppc > 0 then round((b.pc / b.ppc - 1) * 100, 2) end,
    round(coalesce(ymo.hh, yo.hh) - coalesce(ymo.o, yo.o), 2), coalesce(ymo.hm, case when yo.pt is not null then public.mag_hm(yo.pt) || '-' || public.mag_hm(yo.pt + 15) end), round(coalesce(ymo.c, yo.c) - coalesce(ymo.o, yo.o), 2),
    round(coalesce(ymc.hh, yc.hh) - coalesce(ymc.o, yc.o), 2), coalesce(ymc.hm, case when yc.pt is not null then public.mag_hm(yc.pt) || '-' || public.mag_hm(yc.pt + 15) end), round(coalesce(ymc.c, yc.c) - coalesce(ymc.o, yc.o), 2)
  from bk b
  left join lateral public.mag_score_pick2('today', b.symbol, b.t0, b.t1, b.t2, b.t3) tp on true
  left join lateral public.mag_score_pick2('open', b.symbol, b.o0, b.o1, b.o2) op on true
  left join lateral public.mag_score_pick2('close', b.symbol, b.c0, b.c1, b.c2) cp on true
  left join sec sc on sc.symbol = b.symbol
  left join yw yo on yo.symbol = b.symbol and yo.w = 'open' left join yw yc on yc.symbol = b.symbol and yc.w = 'close'
  left join ym ymo on ymo.symbol = b.symbol and ymo.w = 'open' left join ym ymc on ymc.symbol = b.symbol and ymc.w = 'close'
  order by b.symbol
$fn$;

revoke all on function public.mag_mod(timestamptz), public.mag_hm(integer), public.mag_day_facts(timestamptz), public.mag_spike_obs(integer), public.mag_spike_rows(integer),
  public.mag_score_build(integer), public.mag_score_pick2(text, text, text, text, text, text), public.mag_scores_v2(timestamptz) from public, anon, authenticated;
grant execute on function public.mag_mod(timestamptz), public.mag_hm(integer), public.mag_day_facts(timestamptz), public.mag_spike_obs(integer), public.mag_spike_rows(integer),
  public.mag_score_build(integer), public.mag_score_pick2(text, text, text, text, text, text) to service_role;
grant execute on function public.mag_scores_v2(timestamptz) to authenticated, service_role;

-- the one-time rebuild (the nightly jobs from 20261256 keep doing it every weekday at 8:30 PM and 6:30 AM New York)
select public.mag_score_build();

-- ── Verification (read-only) ───────
--    select "window", count(*), max(updated_at) from public.mag_score_stats group by 1;                                   -- open, close, today
--    select * from public.mag_scores_v2();                                                                               -- 14 rows
