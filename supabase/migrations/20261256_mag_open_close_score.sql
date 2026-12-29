-- MAG 7+ "OPEN / CLOSE SCORE" (STEP 317): a morning score (9:30-10:30) and a closing score (3:45-4:00) per stock, from how the same kind of day went before.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. Safe to run again.  Build the statistics once right after applying:   select public.mag_score_build();
--
-- mag_score_stats       the nightly table. One row per window ('open' | 'close'), stock ('*' = all MAG 7+ pooled), bucket and slot:
--                       n days, up_pct (how often the slot closed above its open), avg_up_usd / avg_dn_usd (average $ move on up / down days, the down one is negative),
--                       best_slot (open: the slot with the largest |up_pct - 50| among slots with n >= 15; close: the same, when there are several).
-- mag_score_build()     rebuilds it from the stored bars of the MAG 7+ list (sp_compare list 'mag7'): bars_15m, or 5-minute bars made from bars_1m once bars_1m holds
--                       20+ full days. Only FULL regular sessions count (a weekday with a 9:30 bar and a last quarter hour that traded at least 40% of a mid-day quarter hour:
--                       half days, holidays and weekends drop out). Cron: weekdays 8:30 PM and 6:30 AM New York (the 15-minute bars of a day arrive overnight).
-- mag_open_close_score() the live score, one row per stock. Read-only for signed-in users; reads only tables the server already fills (no market-data calls).
-- mag_snap              two small prices per stock and day the live table cannot give later: the last pre-market price (9:29 AM) and the price at 2:45 PM.
--
-- CLOSE (state at 3:45 PM = the close of the 15:30 bar; outcome = the 15:45 bar, close vs open):
--   position in the day's range (high >= 0.8 / mid / low <= 0.2)  x  day direction (now vs the 9:30 open)  x  last-hour direction (now vs the 14:45 open)
--   x  group strength (the OTHER MAG 7+ stocks' average day move: strong >= +0.5%, flat, weak <= -0.5%; needs 3 others).
-- OPEN (state at 9:30 AM; outcome = each slot 9:30-9:45, 9:45-10:00, 10:00-10:30, close vs open):
--   pre-market move (last pre-market price vs the previous close: gap up >= +1%, slight up 0..+1%, slight down -1..0%, gap down <= -1%)  x  previous day direction
--   x  group pre-market strength (the other stocks, same +/-0.5% rule).
-- Each bucket exists at three depths: all factors, without the group, and the first factor only. The score uses, in this order, the stock's own bucket with n >= 15 at each
-- depth, then the pooled ('*') bucket at each depth, and says which one it used.

create table if not exists public.mag_score_stats (
  "window" text not null check ("window" in ('open', 'close')),
  symbol text not null,
  bucket text not null,
  slot text not null,
  n integer not null,
  up_pct numeric not null,
  avg_up_usd numeric,
  avg_dn_usd numeric,
  best_slot text,
  updated_at timestamptz not null default now(),
  primary key ("window", symbol, bucket, slot)
);
alter table public.mag_score_stats enable row level security;
revoke all on public.mag_score_stats from public, anon, authenticated;
grant select on public.mag_score_stats to authenticated;
grant all on public.mag_score_stats to service_role;
drop policy if exists mag_score_stats_read on public.mag_score_stats;
create policy mag_score_stats_read on public.mag_score_stats for select to authenticated using (true);

create table if not exists public.mag_snap (
  symbol text not null, d date not null, slot text not null check (slot in ('pre', 'h1445')),
  px numeric not null, taken_at timestamptz not null default now(),
  primary key (symbol, d, slot)
);
alter table public.mag_snap enable row level security;
revoke all on public.mag_snap from public, anon, authenticated;   -- only the server and the security-definer score function read it
grant all on public.mag_snap to service_role;

-- 1) the bars: 15-minute ones as they are, or 5-minute ones made from the 1-minute candles. t = start of the bar in minutes after midnight, New York time.
create or replace function public.mag_score_bars(p_min integer)
returns table(symbol text, d date, t integer, o numeric, h numeric, l numeric, c numeric, v numeric)
language sql stable set search_path = public as $fn$
  with mag as (select distinct s.symbol from public.sp_compare s where s.list = 'mag7')
  select b.symbol, (b.ts at time zone 'America/New_York')::date,
         (extract(hour from b.ts at time zone 'America/New_York') * 60 + extract(minute from b.ts at time zone 'America/New_York'))::int,
         round(b.o::numeric, 4), round(b.h::numeric, 4), round(b.l::numeric, 4), round(b.c::numeric, 4), coalesce(b.v, 0)::numeric
  from public.bars_15m b join mag on mag.symbol = b.symbol where p_min = 15
  union all
  select x.symbol, x.d, x.t, (array_agg(x.o order by x.ts))[1], max(x.h), min(x.l), (array_agg(x.c order by x.ts desc))[1], sum(x.v)
  from (select b.symbol, b.ts, (b.ts at time zone 'America/New_York')::date d,
               (floor((extract(hour from b.ts at time zone 'America/New_York') * 60 + extract(minute from b.ts at time zone 'America/New_York')) / 5) * 5)::int t,
               b.o, b.h, b.l, b.c, b.v::numeric v
        from public.bars_1m b join mag on mag.symbol = b.symbol) x
  where p_min = 5
  group by x.symbol, x.d, x.t
$fn$;

-- 2) every day of every stock as ONE observation per slot: its three bucket names (deepest first) and what the slot did.
create or replace function public.mag_score_obs(p_min integer default 15)
returns table("window" text, symbol text, d date, slot text, l0 text, l1 text, l2 text, up boolean, usd numeric)
language sql stable set search_path = public as $fn$
  with b as (select * from public.mag_score_bars(p_min) x where extract(isodow from x.d) <= 5),
  ok as (   -- full regular sessions only
    select b.symbol, b.d from b group by b.symbol, b.d
    having bool_or(b.t = 570) and bool_or(b.t >= 945 and b.t < 960)
       and coalesce(sum(b.v) filter (where b.t >= 600 and b.t < 780), 0) > 0
       and coalesce(sum(b.v) filter (where b.t >= 945 and b.t < 960), 0) >= 0.4 * sum(b.v) filter (where b.t >= 600 and b.t < 780) / 12
  ),
  ds as (
    select ok.symbol, ok.d,
      max(b.o) filter (where b.t = 570) o930,
      (array_agg(b.c order by b.t desc) filter (where b.t >= 570 and b.t < 945))[1] c345,
      max(b.h) filter (where b.t >= 570 and b.t < 945) hi,
      min(b.l) filter (where b.t >= 570 and b.t < 945) lo,
      max(b.o) filter (where b.t = 885) o1445,
      (array_agg(b.c order by b.t desc) filter (where b.t >= 240 and b.t < 570))[1] pm,
      (array_agg(b.c order by b.t desc) filter (where b.t >= 570 and b.t < 960))[1] dclose
    from ok join b on b.symbol = ok.symbol and b.d = ok.d
    group by ok.symbol, ok.d
  ),
  st as (
    select ds.*, lag(ds.dclose) over w as pc, lag(ds.o930) over w as po from ds window w as (partition by ds.symbol order by ds.d)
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
    select s.symbol, s.d,
      case when s.posn >= 0.8 then 'high' when s.posn <= 0.2 then 'low' else 'mid' end pos,
      case when s.c345 > s.o930 then 'day-up' else 'day-dn' end dayd,
      case when s.o1445 > 0 then case when s.c345 > s.o1445 then 'hr-up' else 'hr-dn' end end hourd,
      case when g.others >= 3 then case when g.gday >= 0.5 then 'grp-strong' when g.gday <= -0.5 then 'grp-weak' else 'grp-flat' end end grp,
      case when s.pmpct is null then null when s.pmpct >= 1 then 'gapup' when s.pmpct >= 0 then 'up' when s.pmpct > -1 then 'down' else 'gapdn' end gap,
      case when s.pc is null or s.po is null then null when s.pc > s.po then 'prev-up' else 'prev-dn' end prevd,
      case when g.gpm_n >= 3 then case when g.gpm >= 0.5 then 'grp-strong' when g.gpm <= -0.5 then 'grp-weak' else 'grp-flat' end end pgrp
    from st2 s join gr g on g.symbol = s.symbol and g.d = s.d
  ),
  spans as (
    select 'open'::text w, a, e from (values (570, 585), (585, 600), (600, 630)) v(a, e) where p_min = 15
    union all select 'open', g, g + 5 from generate_series(570, 625, 5) g where p_min = 5
    union all select 'close', 945, 960 where p_min = 15
    union all select 'close', g, g + 5 from generate_series(945, 955, 5) g where p_min = 5
  ),
  oc as (
    select l.symbol, l.d, sp.w, sp.a, sp.e, (array_agg(b.o order by b.t))[1] o, (array_agg(b.c order by b.t desc))[1] c
    from lab l cross join spans sp join b on b.symbol = l.symbol and b.d = l.d and b.t >= sp.a and b.t < sp.e
    group by l.symbol, l.d, sp.w, sp.a, sp.e
  )
  select oc.w, oc.symbol, oc.d,
         (oc.a / 60)::text || ':' || lpad((oc.a % 60)::text, 2, '0') || '-' || (oc.e / 60)::text || ':' || lpad((oc.e % 60)::text, 2, '0'),
         case when oc.w = 'close' then case when l.hourd is not null and l.grp is not null then l.pos || '|' || l.dayd || '|' || l.hourd || '|' || l.grp end
              else case when l.prevd is not null and l.pgrp is not null then l.gap || '|' || l.prevd || '|' || l.pgrp end end,
         case when oc.w = 'close' then case when l.hourd is not null then l.pos || '|' || l.dayd || '|' || l.hourd end
              else case when l.prevd is not null then l.gap || '|' || l.prevd end end,
         case when oc.w = 'close' then l.pos || '|' || l.dayd else l.gap end,
         oc.c > oc.o, round(oc.c - oc.o, 4)
  from oc join lab l on l.symbol = oc.symbol and l.d = oc.d
  where case when oc.w = 'close' then true else l.gap is not null end
$fn$;

-- 3) the statistics: every observation counted at its three depths, for its stock and for all stocks together
create or replace function public.mag_score_rows(p_min integer default 15)
returns table("window" text, symbol text, bucket text, slot text, n integer, up_pct numeric, avg_up_usd numeric, avg_dn_usd numeric, best_slot text)
language sql stable set search_path = public as $fn$
  with lv as (
    select o."window" w, s.sym symbol, x.bucket, o.slot, o.up, o.usd
    from public.mag_score_obs(p_min) o
    cross join lateral (values (o.symbol), ('*')) s(sym)
    cross join lateral (values (o.l0), (o.l1), (o.l2)) x(bucket)
    where x.bucket is not null
  ),
  agg as (
    select lv.w, lv.symbol, lv.bucket, lv.slot, count(*)::int n, round(100.0 * avg(lv.up::int), 1) up_pct,
           round(avg(lv.usd) filter (where lv.up), 4) avg_up, round(avg(lv.usd) filter (where not lv.up), 4) avg_dn
    from lv group by lv.w, lv.symbol, lv.bucket, lv.slot
  ),
  best as (
    select distinct on (a.w, a.symbol, a.bucket) a.w, a.symbol, a.bucket, a.slot
    from agg a where a.n >= 15 order by a.w, a.symbol, a.bucket, abs(a.up_pct - 50) desc, a.n desc, a.slot
  )
  select a.w, a.symbol, a.bucket, a.slot, a.n, a.up_pct, a.avg_up, a.avg_dn, bs.slot
  from agg a left join best bs on bs.w = a.w and bs.symbol = a.symbol and bs.bucket = a.bucket
$fn$;

-- 4) the nightly rebuild. 5-minute bars (from bars_1m) once it holds 20+ full days, else 15-minute bars. An empty result never wipes the old table.
create or replace function public.mag_score_build(p_min integer default null) returns integer
language plpgsql security definer set search_path to 'public' as $fn$
declare v_days integer; v_min integer; v_rows integer;
begin
  select count(distinct q.d) into v_days from (
    select (c.ts at time zone 'America/New_York')::date d from public.bars_1m c
    where extract(hour from c.ts at time zone 'America/New_York') * 60 + extract(minute from c.ts at time zone 'America/New_York') between 570 and 944
    group by c.symbol, (c.ts at time zone 'America/New_York')::date having count(*) >= 300) q;
  v_min := coalesce(p_min, case when v_days >= 20 then 5 else 15 end);
  select count(*) into v_rows from public.mag_score_rows(v_min);
  if v_rows > 0 then
    delete from public.mag_score_stats where true;
    insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, avg_up_usd, avg_dn_usd, best_slot, updated_at)
      select r."window", r.symbol, r.bucket, r.slot, r.n, r.up_pct, r.avg_up_usd, r.avg_dn_usd, r.best_slot, now() from public.mag_score_rows(v_min) r;
  end if;
  return v_rows;
end $fn$;

-- the cron gate: weekdays 8:30 PM and 6:30 AM New York (both clock changes are in the cron entries; the hour check keeps the right one)
create or replace function public.mag_score_build_gate(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path to 'public' as $fn$
declare v_et timestamp := p_now at time zone 'America/New_York';
begin
  if extract(isodow from v_et) > 5 or extract(hour from v_et) not in (6, 20) then return 0; end if;
  return public.mag_score_build();
end $fn$;

-- 5) the two prices live data cannot give later in the day (copied from price_live, which the existing jobs fill; no market-data call)
create or replace function public.mag_snap_take(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path to 'public' as $fn$
declare v_et timestamp := p_now at time zone 'America/New_York'; v_m integer; v_slot text; n integer;
begin
  if extract(isodow from v_et) > 5 then return 0; end if;
  v_m := extract(hour from v_et) * 60 + extract(minute from v_et);
  v_slot := case when v_m between 569 and 573 then 'pre' when v_m between 885 and 889 then 'h1445' end;
  if v_slot is null then return 0; end if;
  insert into public.mag_snap (symbol, d, slot, px)
    select p.symbol, v_et::date, v_slot, case when v_slot = 'pre' then coalesce(p.ext_price, p.price) else p.price end
    from public.price_live p
    where p.symbol in (select s.symbol from public.sp_compare s where s.list = 'mag7') and p.price > 0 and p.updated_at > p_now - interval '15 minutes'
      and p.market_state = case when v_slot = 'pre' then 'PRE' else 'REGULAR' end
    on conflict (symbol, d, slot) do nothing;
  get diagnostics n = row_count;
  return n;
end $fn$;

-- 6) which row of the table a live state uses: own bucket at n >= 15 (all factors, then without the group, then the first factor), then the pooled one, same order.
create or replace function public.mag_score_pick(p_win text, p_symbol text, p_l0 text, p_l1 text, p_l2 text)
returns table(level_used text, bucket text, n integer, up_pct numeric, avg_up_usd numeric, avg_dn_usd numeric, best_slot text, slot text, updated_at timestamptz)
language sql stable security definer set search_path to 'public' as $fn$
  select c.lvl, c.bucket, c.n, c.up_pct, c.avg_up_usd, c.avg_dn_usd, c.best_slot, c.slot, c.updated_at
  from (
    select 1 ord, 'stock' lvl, t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = p_symbol and t.bucket = p_l0
    union all select 2, 'stock-coarse', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = p_symbol and t.bucket = p_l1
    union all select 3, 'stock-coarse', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = p_symbol and t.bucket = p_l2
    union all select 4, 'all MAG 7+', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = '*' and t.bucket = p_l0
    union all select 5, 'all MAG 7+', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = '*' and t.bucket = p_l1
    union all select 6, 'all MAG 7+', t.* from public.mag_score_stats t where t."window" = p_win and t.symbol = '*' and t.bucket = p_l2
  ) c
  where c.n >= 15 and c.best_slot is not null and c.slot = c.best_slot
  order by c.ord limit 1
$fn$;

-- 7) the live score
create or replace function public.mag_open_close_score(p_now timestamptz default now())
returns table(symbol text, "window" text, up_pct numeric, n_days integer, level_used text, best_slot text, avg_up_usd numeric, avg_dn_usd numeric,
              state_words text, sector text, sector_pct numeric, bucket_used text, stats_at timestamptz)
language plpgsql stable security definer set search_path to 'public' as $fn$
declare
  v_et timestamp := p_now at time zone 'America/New_York'; v_m integer; v_win text;
  r record; pk record;
  v_gday numeric; v_gpm numeric; v_gd_n integer; v_gp_n integer;
  v_pos text; v_dayd text; v_hourd text; v_grp text; v_gap text; v_prevd text; v_pgrp text; v_pm numeric; v_snap numeric; v_hist_o numeric; v_hist_c numeric;
  v_l0 text; v_l1 text; v_l2 text; v_words text; v_posn numeric; v_sector text; v_secpct numeric;
begin
  v_m := extract(hour from v_et) * 60 + extract(minute from v_et);
  -- shown 9:00-10:30 (open) and 15:30-16:00 (close); in between the open one stays, before 9:00 and after 16:00 the close one
  v_win := case when v_m >= 540 and v_m <= 630 then 'open' when v_m >= 930 and v_m <= 960 then 'close' when v_m > 630 and v_m < 930 then 'open' else 'close' end;

  for r in
    with live as (
      select p.symbol, p.quote_date qd, p.price px, p.day_open dopen, p.day_high dhigh, p.day_low dlow,
             case when p.day_open > 0 and p.price > 0 then (p.price / p.day_open - 1) * 100 end daypct,
             case when p.market_state = 'PRE' then coalesce(p.ext_change_pct, case when p.prev_close > 0 and p.ext_price > 0 then (p.ext_price / p.prev_close - 1) * 100 end)
                  else (select (sn.px / p.prev_close - 1) * 100 from public.mag_snap sn where sn.symbol = p.symbol and sn.d = p.quote_date and sn.slot = 'pre' and p.prev_close > 0) end pmpct
      from public.price_live p where p.symbol in (select c.symbol from public.sp_compare c where c.list = 'mag7') and p.price > 0
    )
    select l.*,
      (select count(*) from live o where o.symbol <> l.symbol and o.daypct is not null)::int gd_n, (select avg(o.daypct) from live o where o.symbol <> l.symbol and o.daypct is not null) gday,
      (select count(*) from live o where o.symbol <> l.symbol and o.pmpct is not null)::int gp_n, (select avg(o.pmpct) from live o where o.symbol <> l.symbol and o.pmpct is not null) gpm
    from live l order by l.symbol
  loop
    v_gd_n := r.gd_n; v_gday := r.gday; v_gp_n := r.gp_n; v_gpm := r.gpm;
    v_l0 := null; v_l1 := null; v_l2 := null; v_words := null;
    if v_win = 'close' then
      if r.dhigh > r.dlow and r.dopen > 0 then
        v_posn := (r.px - r.dlow) / (r.dhigh - r.dlow);
        v_pos := case when v_posn >= 0.8 then 'high' when v_posn <= 0.2 then 'low' else 'mid' end;
        v_dayd := case when r.px > r.dopen then 'day-up' else 'day-dn' end;
        select s.px into v_snap from public.mag_snap s where s.symbol = r.symbol and s.d = r.qd and s.slot = 'h1445';
        v_hourd := case when v_snap > 0 then case when r.px > v_snap then 'hr-up' else 'hr-dn' end end;
        v_grp := case when v_gd_n >= 3 then case when v_gday >= 0.5 then 'grp-strong' when v_gday <= -0.5 then 'grp-weak' else 'grp-flat' end end;
        v_l2 := v_pos || '|' || v_dayd;
        v_l1 := case when v_hourd is not null then v_l2 || '|' || v_hourd end;
        v_l0 := case when v_l1 is not null and v_grp is not null then v_l1 || '|' || v_grp end;
        v_words := concat_ws(' · ', case v_pos when 'high' then 'near the day''s high' when 'low' then 'near the day''s low' else 'middle of range' end,
          case v_dayd when 'day-up' then 'day ↑' else 'day ↓' end, case v_hourd when 'hr-up' then 'last hr ↑' when 'hr-dn' then 'last hr ↓' end,
          case v_grp when 'grp-strong' then 'group strong' when 'grp-flat' then 'group flat' when 'grp-weak' then 'group weak' end);
      end if;
    else
      v_pm := r.pmpct;
      if v_pm is not null then
        v_gap := case when v_pm >= 1 then 'gapup' when v_pm >= 0 then 'up' when v_pm > -1 then 'down' else 'gapdn' end;
        select h.open, h.close into v_hist_o, v_hist_c from public.price_history h where h.symbol = r.symbol and h.trading_date < r.qd and h.open > 0 and h.close > 0 order by h.trading_date desc limit 1;
        v_prevd := case when v_hist_o is null then null when v_hist_c > v_hist_o then 'prev-up' else 'prev-dn' end;
        v_pgrp := case when v_gp_n >= 3 then case when v_gpm >= 0.5 then 'grp-strong' when v_gpm <= -0.5 then 'grp-weak' else 'grp-flat' end end;
        v_l2 := v_gap;
        v_l1 := case when v_prevd is not null then v_gap || '|' || v_prevd end;
        v_l0 := case when v_l1 is not null and v_pgrp is not null then v_l1 || '|' || v_pgrp end;
        v_words := concat_ws(' · ', (case v_gap when 'gapup' then 'gap up ' when 'up' then 'slight up ' when 'down' then 'slight down ' else 'gap down ' end) || case when v_pm >= 0 then '+' else '' end || round(v_pm, 1) || '%',
          case v_prevd when 'prev-up' then 'prev day ↑' when 'prev-dn' then 'prev day ↓' end,
          case v_pgrp when 'grp-strong' then 'group strong' when 'grp-flat' then 'group flat' when 'grp-weak' then 'group weak' end);
      end if;
    end if;

    -- the stock's own sector move (display only): the average change of the other stocks of its sector in symbol_sectors, if it has 3 or more
    select ss.sector into v_sector from public.symbol_sectors ss where ss.symbol = r.symbol;
    v_secpct := null;
    if v_sector is not null then
      select case when count(*) >= 3 then round(avg(m.change_pct), 2) end into v_secpct
      from public.symbol_sectors s2 join public.market_live m on m.symbol = s2.symbol where s2.sector = v_sector and s2.symbol <> r.symbol and m.change_pct is not null;
    end if;

    select * into pk from public.mag_score_pick(v_win, r.symbol, v_l0, v_l1, v_l2);
    symbol := r.symbol; "window" := v_win; state_words := v_words; sector := v_sector; sector_pct := v_secpct;
    if found and pk.n is not null then
      up_pct := pk.up_pct; n_days := pk.n; level_used := pk.level_used; best_slot := case when v_win = 'open' then pk.best_slot end;
      avg_up_usd := pk.avg_up_usd; avg_dn_usd := pk.avg_dn_usd; bucket_used := pk.bucket; stats_at := pk.updated_at;
    else
      up_pct := null; n_days := null; level_used := null; best_slot := null; avg_up_usd := null; avg_dn_usd := null; bucket_used := null; stats_at := null;
    end if;
    return next;
  end loop;
end $fn$;

-- the nightly / daily jobs
create or replace function public.mag_snap_gate() returns integer language sql security definer set search_path to 'public' as $fn$ select public.mag_snap_take(now()) $fn$;

revoke all on function public.mag_score_bars(integer), public.mag_score_obs(integer), public.mag_score_rows(integer), public.mag_score_build(integer), public.mag_score_build_gate(timestamptz),
  public.mag_snap_take(timestamptz), public.mag_snap_gate(), public.mag_score_pick(text, text, text, text, text), public.mag_open_close_score(timestamptz) from public, anon, authenticated;
grant execute on function public.mag_score_bars(integer), public.mag_score_obs(integer), public.mag_score_rows(integer), public.mag_score_build(integer), public.mag_score_build_gate(timestamptz),
  public.mag_snap_take(timestamptz), public.mag_snap_gate(), public.mag_score_pick(text, text, text, text, text) to service_role;
grant execute on function public.mag_open_close_score(timestamptz) to authenticated, service_role;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('mag-score-build-pm', 'mag-score-build-am', 'mag-snap-pre', 'mag-snap-hr');
  perform cron.schedule('mag-score-build-pm', '30 0,1 * * 2-6', 'select public.mag_score_build_gate()');    -- weekdays 8:30 PM New York
  perform cron.schedule('mag-score-build-am', '30 10,11 * * 1-5', 'select public.mag_score_build_gate()');  -- weekdays 6:30 AM New York (yesterday's 15-minute bars are in by then)
  perform cron.schedule('mag-snap-pre', '29 13,14 * * 1-5', 'select public.mag_snap_gate()');               -- 9:29 AM New York
  perform cron.schedule('mag-snap-hr', '45 18,19 * * 1-5', 'select public.mag_snap_gate()');                -- 2:45 PM New York
end $$;

-- ── Verification (read-only) — run after applying and after  select public.mag_score_build();  ───────
--    select jobname, schedule from cron.job where jobname like 'mag-s%';                                          -- four rows
--    select "window", count(*), max(updated_at) from public.mag_score_stats group by 1;
--    select * from public.mag_open_close_score();                                                                 -- 14 rows
