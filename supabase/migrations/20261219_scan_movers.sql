-- Live scan: big movers must not disappear, junk quotes must not appear, no spike alert on yesterday's move.
--  * After 4 PM "Change" is the day's move again (the after-hours move goes in "ah"); a stock passes if either one passes.
--  * Pre-market only the pre-market price counts. No pre-market trade yet = not listed, not alerted.
--  * No 20-row cap; if a cap ever bites, the biggest % movers stay.
--  * A quote from an earlier day, or with a previous close that is clearly wrong, is left out.

-- Is this quote usable today?
-- Wrong previous close = it is more than 3x away (either way) from our last daily close, while the price itself is within 3x of that close.
-- (The second half keeps real huge movers and reverse splits.)
create or replace function public.sp_quote_ok(p_symbol text, p_state text, p_price numeric, p_prev numeric, p_quote_date date)
returns boolean language sql stable security definer set search_path = public as $fn$
  with t as (select (now() at time zone 'America/New_York')::date d)
  select case
    when p_state = 'PRE' then coalesce(p_quote_date, t.d) >= t.d - 5
    else coalesce(p_quote_date, t.d) = t.d and not coalesce((
      select (p_prev < h.close / 3 or p_prev > h.close * 3) and p_price between h.close / 3 and h.close * 3
      from price_history h
      where h.symbol = p_symbol and h.trading_date < t.d and h.trading_date >= t.d - 10 and h.close > 0
      order by h.trading_date desc limit 1), false)
  end
  from t
$fn$;
revoke all on function public.sp_quote_ok(text, text, numeric, numeric, date) from public, anon, authenticated;

create or replace function public.jr_live_scan(p_n integer default 20, p_syms text[] default null::text[], p_min_px numeric default 0.10,
  p_max_px numeric default 20, p_chg_mode text default 'up'::text, p_chg numeric default 5, p_min_dollars numeric default 500000)
returns table(symbol text, close numeric, chg numeric, split boolean, vol numeric, rv numeric, dollars numeric, cl numeric, runner integer,
  spikes integer, ig_d date, rot numeric, ah numeric, phase text, score numeric, d date, sess text, pre_vol numeric)
language sql stable security definer set search_path to 'public'
as $function$
  with t as (select (now() at time zone 'America/New_York')::date d),
  q as (
    select distinct on (l.symbol) l.*
    from (select symbol, price, change_pct, prev_close, volume, ext_price, ext_change_pct, market_state, updated_at, quote_date from price_live
          union all
          select symbol, price, change_pct, prev_close, volume, ext_price, ext_change_pct, market_state, updated_at, null::date from market_live) l
    where l.updated_at > now() - interval '30 minutes' and (p_syms is null or l.symbol = any(p_syms))
    order by l.symbol, l.updated_at desc),
  lv as (
    select q.symbol, q.market_state, q.price, q.prev_close, q.quote_date,
      case when q.market_state = 'PRE' then q.ext_price
           when q.market_state in ('POST', 'POSTPOST') then coalesce(q.ext_price, q.price) else q.price end px,
      case when q.market_state = 'PRE' then q.ext_change_pct else q.change_pct end pct,
      case when q.market_state in ('POST', 'POSTPOST') then q.ext_change_pct end ahp,
      -- pre-market the quote's volume is still yesterday's
      case when q.market_state = 'PRE' then 0 else coalesce(q.volume, 0) end qv
    from q where q.price > 0),
  m as (
    select lv.*, t.d, greatest(coalesce(va.today_vol, 0), lv.qv)::numeric v, va.pre_vol::numeric pv, va.prev_vol::numeric yv
    from lv cross join t left join vol_accum va on va.symbol = lv.symbol and va.d = t.d
    where lv.px > 0 and lv.pct is not null),
  b as (
    select m.* from m
    where (p_syms is not null
        or (m.px between coalesce(p_min_px, 0) and coalesce(p_max_px, 1e9)
          and m.v * m.px >= coalesce(p_min_dollars, 0)
          and case coalesce(p_chg_mode, 'any')
                when 'up' then greatest(m.pct, m.ahp) >= coalesce(p_chg, 0)
                when 'down' then least(m.pct, m.ahp) <= -coalesce(p_chg, 0)
                when 'both' then greatest(abs(m.pct), abs(m.ahp)) >= coalesce(p_chg, 0)
                else true end))
      and sp_quote_ok(m.symbol, m.market_state, m.price, m.prev_close, m.quote_date)),
  x as (
    select b.*, b.v / nullif(b.yv, 0) rv0,
      (select greatest(0, least(1, (b.px - min(fs.lo)) / nullif(max(fs.hi) - min(fs.lo), 0))) from fast_session fs where fs.symbol = b.symbol and fs.d = b.d) cl0,
      (select count(*)::int from runner_alerts a where a.symbol = b.symbol and a.d = b.d) ra,
      (select count(*)::int from fast_alerts f where f.symbol = b.symbol and f.at >= b.d::timestamp at time zone 'America/New_York' and f.kind in ('1m', '5m', 'hi')) ups,
      (select r.ig_d from phase_runners r where r.symbol = b.symbol) igd,
      (select b.v / greatest(coalesce(s.float_shares, 0), coalesce(s.shares_out, 0)) from symbol_float s
         where s.symbol = b.symbol and greatest(coalesce(s.float_shares, 0), coalesce(s.shares_out, 0)) > 0) rot0,
      (select c.line from phase_cache c where c.symbol = b.symbol) pl
    from b)
  select x.symbol, x.px, round(x.pct, 1), false, x.v, round(x.rv0, 1), round(x.px * x.v), round(x.cl0, 2), x.ra, x.ups, x.igd, round(x.rot0, 1), round(x.ahp, 1), x.pl,
    round(least(case when p_chg_mode = 'down' then greatest(-coalesce(x.pct, 0), 0) else greatest(coalesce(x.pct, 0), 0) end, 100) * 0.4 + least(coalesce(x.rv0, 0), 50)
      + case when p_chg_mode = 'down' then 0 when x.cl0 >= 0.8 then 15 when x.cl0 <= 0.2 then -10 else 0 end
      + least(x.ra, 3) * 8 + least(x.ups, 10) + case when x.igd is not null then 10 else 0 end + least(coalesce(x.rot0, 0), 10) * 2, 1),
    x.d, case x.market_state when 'PRE' then 'pre-market' when 'REGULAR' then 'regular' when 'POST' then 'after-hours' when 'POSTPOST' then 'after-hours' else lower(x.market_state) end, x.pv
  from x
  order by case p_chg_mode when 'up' then x.pct when 'down' then -x.pct else abs(x.pct) end desc, x.symbol
  limit greatest(1, least(p_n, 1000))
$function$;

create or replace function public.jr_big_live_scan(p_list text default 'large'::text, p_n integer default 20, p_min_px numeric default 10,
  p_max_px numeric default null::numeric, p_chg_mode text default 'both'::text, p_chg numeric default 2, p_min_dollars numeric default 5000000)
returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, level integer,
  step numeric, odds integer, runner integer, d date)
language sql stable security definer set search_path to 'public'
as $function$
  with t as (select (now() at time zone 'America/New_York')::date d, sp_vol_frac(now()) f),
  m as (select distinct c.symbol from sp_compare c where c.list = 'mag7'),
  q as (
    select l.symbol, l.price, l.prev_close, l.quote_date, l.volume::numeric v, l.market_state,
      case when l.market_state in ('PRE', 'POST', 'POSTPOST') and l.ext_price is not null then l.ext_price else l.price end px,
      -- MAG 7+ always lists all of them; the large-cap list uses the pre-market move only, and the day's move otherwise
      case when p_list = 'mag' then case when l.market_state in ('PRE', 'POST', 'POSTPOST') and l.ext_change_pct is not null then l.ext_change_pct else l.change_pct end
           when l.market_state = 'PRE' then case when l.ext_price is not null then l.ext_change_pct end
           else l.change_pct end pct
    from price_live l
    where l.updated_at > now() - interval '30 minutes' and l.price > 0
      and (p_list <> 'mag' or l.symbol in (select symbol from m))),
  lv as (
    select q.symbol, q.px, q.pct, q.v, q.market_state from q
    where p_list = 'mag'
      or (q.pct is not null and q.px >= coalesce(p_min_px, 10) and q.px <= coalesce(p_max_px, 1e9) and q.v * q.px >= coalesce(p_min_dollars, 0)
        and case coalesce(p_chg_mode, 'any') when 'up' then q.pct >= coalesce(p_chg, 0) when 'down' then q.pct <= -coalesce(p_chg, 0)
              when 'both' then abs(q.pct) >= coalesce(p_chg, 0) else true end
        and sp_quote_ok(q.symbol, q.market_state, q.price, q.prev_close, q.quote_date))),
  x as (select lv.*, sp_avgvol20(lv.symbol) av, s.step st, ms.level lvl,
          (select count(*)::int from runner_alerts a, t where a.symbol = lv.symbol and a.d = t.d) ra from lv
        left join mag_steps s on s.symbol = lv.symbol
        left join meter_state ms on ms.symbol = lv.symbol and ms.kind = 'mag' and ms.d = (select d from t)),
  y as (select x.*, case when x.market_state in ('PRE', 'PREPRE', 'CLOSED') then null when x.av > 0 then x.v / (x.av * (select f from t)) end pace from x)
  select y.symbol, y.px, round(y.pct, 1), y.v, round(y.pace, 1), round(y.px * y.v),
    round(case when p_list = 'mag' then coalesce(abs(y.pct) / nullif(y.st, 0), 0) * 10 + least(coalesce(y.pace, 0), 5) * 4
               else least(abs(coalesce(y.pct, 0)), 30) * 2 + least(coalesce(y.pace, 0), 10) * 4 + least(y.ra, 3) * 8 end, 1),
    case y.market_state when 'PRE' then 'pre-market' when 'REGULAR' then 'regular' when 'POST' then 'after-hours' when 'POSTPOST' then 'after-hours' else lower(y.market_state) end,
    coalesce(y.lvl, case when y.st > 0 then least(greatest(trunc(y.pct / y.st)::int, -6), 6) end), y.st,
    case when y.st > 0 and abs(coalesce(y.lvl, trunc(y.pct / y.st)::int)) between 1 and 5 then sp_meter_odds('mag', abs(coalesce(y.lvl, trunc(y.pct / y.st)::int)), coalesce(y.pace, 0)) end,
    y.ra, (select d from t)
  from y
  order by case when p_list = 'mag' then 0 else abs(y.pct) end desc, 7 desc nulls last, y.symbol
  limit greatest(1, least(p_n, 1000))
$function$;

-- Spike alerts: patched in place so everything else in the live function stays exactly as it is.
do $patch$
declare
  def text := pg_get_functiondef('public.check_spike_alerts()'::regprocedure);
  old_px constant text := $a$case when p.market_state in ('PRE','POST','POSTPOST') and p.ext_price is not null then p.ext_price else p.price end px$a$;
  old_pct constant text := $a$case when p.market_state in ('PRE','POST','POSTPOST') and p.ext_change_pct is not null then p.ext_change_pct else p.change_pct end pct$a$;
  old_where constant text := $a$where p.updated_at > now() - interval '15 minutes'$a$;
begin
  if position('sp_quote_ok' in def) > 0 then return; end if;
  if position(old_px in def) = 0 or position(old_pct in def) = 0 or position(old_where in def) = 0 then
    raise exception 'check_spike_alerts has changed since this migration was written - nothing was applied';
  end if;
  def := replace(def, old_px, $b$case when p.market_state in ('PRE','POST','POSTPOST') then p.ext_price else p.price end px$b$);
  def := replace(def, old_pct, $b$case when p.market_state in ('PRE','POST','POSTPOST') then case when p.ext_price is not null then p.ext_change_pct end else p.change_pct end pct$b$);
  def := replace(def, old_where, old_where || $b$
      and coalesce(p.market_state, '') not in ('PREPRE','CLOSED')
      and public.sp_quote_ok(p.symbol, p.market_state, p.price, p.prev_close, p.quote_date)$b$);
  execute def;
end
$patch$;
