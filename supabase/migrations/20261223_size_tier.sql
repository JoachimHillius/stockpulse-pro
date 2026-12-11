-- ONE size rule for the Scan window tabs "Small stocks" and "Large caps" (Live lists), replacing the price-only split.
--
-- Market cap = price × symbol_float.shares_out. "Over $10 for a week" = the last 5 daily closes (price_history) are all
-- $10 or more; today's live price counts as today's close. No shares_out: price only (under $10 small, $10+ large).
--   price under $10:  market cap $100M+                                  -> both  (a)
--                     was "large" (5 closes at $10+) within the last 5 days -> both  (c)
--                     otherwise                                          -> small
--   price $10+:       market cap under $100M                             -> both  (d)
--                     not yet 5 closes in a row at $10+                  -> both  (b)
--                     otherwise                                          -> large
-- (b) needs a close under $10 on file among the last 5. Many big stocks have no daily history stored at all; "no history"
-- is not "was under $10", so those stay large.
-- The page only reads the answer (and the "why" text); the rule lives here and nowhere else.
-- The "Last close" lists and the Telegram digest use jr_eod_scan, which is NOT changed here.

create or replace function public.sp_fmt_cap(p_cap numeric)
returns text language sql immutable as $fn$
  select case when p_cap >= 1e9 then '$' || round(p_cap / 1e9, 1) || 'B'
              when p_cap >= 1e6 then '$' || round(p_cap / 1e6) || 'M'
              else '$' || round(p_cap / 1e3) || 'K' end
$fn$;

-- Market cap = price × shares outstanding. The ONLY place this is worked out: the size rule, the BOTH chip text and the
-- market cap shown beside tickers (sp_mcap_float) all call it.
create or replace function public.sp_mcap(p_px numeric, p_shares numeric)
returns numeric language sql immutable as $fn$
  select case when p_px > 0 and p_shares > 0 then p_px * p_shares end
$fn$;

-- The rule itself, on plain numbers. p_prior = the daily closes before today, oldest first.
create or replace function public.sp_size_tier_calc(p_px numeric, p_shares numeric, p_prior numeric[])
returns table(tier text, why text) language sql immutable as $fn$
  with s as (select coalesce(p_prior, '{}'::numeric[]) || p_px as a),
  n as (select a, cardinality(a) as n from s),
  f as (
    select a, n, sp_mcap(p_px, p_shares) as cap,
      -- of the last 5 closes on file (today included): how many are $10 or more, and how many are under $10
      (select count(*) from generate_series(greatest(1, n - 4), n) k where a[k] >= 10)::integer as over5,
      (select count(*) from generate_series(greatest(1, n - 4), n) k where a[k] < 10)::integer as under5,
      -- 1..5 = it had 5 closes in a row at $10+ as of that many trading days ago (1 = yesterday's close)
      (select min(j) from generate_series(1, 5) j
        where n - j >= 5 and not exists (select 1 from generate_series(n - j - 4, n - j) k where a[k] < 10)) as ago
    from n),
  t as (
    select f.*,
      case when p_px is null or p_px <= 0 then null
           when p_shares is null or p_shares <= 0 then case when p_px < 10 then 'small' else 'large' end
           when p_px < 10 then case when cap >= 1e8 or ago is not null then 'both' else 'small' end
           else case when cap < 1e8 or under5 > 0 then 'both' else 'large' end end as tier
    from f)
  select t.tier,
    case when t.tier is null then null
         when p_shares is null or p_shares <= 0 then 'no share count: price only'
         when p_px < 10 and cap >= 1e8 then sp_fmt_cap(cap) || ' market cap, under $10'
         when p_px < 10 and ago is not null then 'was over $10 for 5 days in a row, ' || ago || ' trading day' || case when ago = 1 then '' else 's' end || ' ago'
         when p_px < 10 then 'under $10 and ' || sp_fmt_cap(cap) || ' market cap'
         when cap < 1e8 then 'over $10, but only ' || sp_fmt_cap(cap) || ' market cap (under $100M)'
         when under5 > 0 then 'over $10 for ' || over5 || ' of 5 days'
         else 'over $10 for 5 days in a row, ' || sp_fmt_cap(cap) || ' market cap' end as why
  from t
$fn$;

-- The newest quote of a symbol (pre-market and after-hours price while those are open).
create or replace function public.sp_live_px(p_symbol text)
returns numeric language sql stable security definer set search_path = public as $fn$
  select case when l.market_state = 'PRE' and l.ext_price > 0 then l.ext_price
              when l.market_state in ('POST', 'POSTPOST') and l.ext_price > 0 then l.ext_price else l.price end
  from (select price, ext_price, market_state, updated_at from price_live where symbol = p_symbol
        union all select price, ext_price, market_state, updated_at from market_live where symbol = p_symbol) l
  where l.price > 0 order by l.updated_at desc limit 1
$fn$;

-- One stock at a price: reads its share count and earlier closes. p_asof = work it out as of that day's close.
create or replace function public.sp_size_tier_at(p_symbol text, p_px numeric, p_asof date default null)
returns table(tier text, why text) language sql stable security definer set search_path = public cost 500 as $fn$
  with c as (
    -- the day the price belongs to: today, or on a weekend / holiday the last trading day (its close is the "live" price)
    select coalesce(p_asof, case when sp_is_trading_day(z.t) then z.t
        else (select g::date from generate_series(z.t - 7, z.t - 1, interval '1 day') g where sp_is_trading_day(g::date) order by g desc limit 1) end) as cut
    from (select (now() at time zone 'America/New_York')::date as t) z)
  select r.tier, r.why from c, sp_size_tier_calc(p_px,
    (select f.shares_out from symbol_float f where f.symbol = p_symbol),
    (select array_agg(h.close order by h.trading_date) from (
       select x.close, x.trading_date from price_history x where x.symbol = p_symbol and x.trading_date < c.cut and x.close > 0
       order by x.trading_date desc limit 9) h)) r
$fn$;

-- 'small' | 'large' | 'both' for one symbol, right now.
create or replace function public.sp_size_tier(p_symbol text)
returns text language sql stable security definer set search_path = public as $fn$
  select (select t.tier from sp_size_tier_at(p_symbol, coalesce(sp_live_px(p_symbol),
    (select h.close from price_history h where h.symbol = p_symbol and h.close > 0 order by h.trading_date desc limit 1))) t)
$fn$;

-- Many symbols at once (the page asks for the ones it lists): tier, why, price and market cap.
-- p_syms null = every symbol with a quote. p_asof = as of that day's close instead of now.
create or replace function public.sp_size_tiers(p_syms text[] default null, p_asof date default null)
returns table(symbol text, tier text, why text, px numeric, mcap numeric)
language sql stable security definer set search_path = public as $fn$
  with s as (
    select u.symbol,
      case when p_asof is null then sp_live_px(u.symbol)
           else (select h.close from price_history h where h.symbol = u.symbol and h.trading_date = p_asof) end as px
    from (select distinct x as symbol from unnest(p_syms) x
          union select q.symbol from (select symbol from price_live union select symbol from market_live) q where p_syms is null) u)
  select s.symbol, t.tier, t.why, s.px, sp_mcap(s.px, (select f.shares_out from symbol_float f where f.symbol = s.symbol))
  from s, sp_size_tier_at(s.symbol, s.px, p_asof) t
$fn$;

-- Market cap and float for a list of tickers, for the small grey line beside the News / Pattern icons. One call per list.
-- Price = newest quote, else the last stored close. A value that is not known comes back null (the page then shows nothing).
create or replace function public.sp_mcap_float(p_syms text[])
returns table(symbol text, mcap numeric, float_shares numeric)
language sql stable security definer set search_path = public as $fn$
  select u.symbol,
    sp_mcap(coalesce(sp_live_px(u.symbol), (select h.close from price_history h where h.symbol = u.symbol and h.close > 0 order by h.trading_date desc limit 1)),
            f.shares_out),
    case when f.float_shares > 0 then f.float_shares end
  from (select distinct x as symbol from unnest(p_syms) x) u
  left join symbol_float f on f.symbol = u.symbol
$fn$;

revoke all on function public.sp_mcap(numeric, numeric), public.sp_mcap_float(text[]) from public, anon;
grant execute on function public.sp_mcap_float(text[]) to authenticated, service_role;
grant execute on function public.sp_mcap(numeric, numeric) to service_role;

revoke all on function public.sp_fmt_cap(numeric), public.sp_size_tier_calc(numeric, numeric, numeric[]), public.sp_live_px(text),
  public.sp_size_tier_at(text, numeric, date), public.sp_size_tier(text), public.sp_size_tiers(text[], date) from public, anon;
grant execute on function public.sp_size_tiers(text[], date), public.sp_size_tier(text) to authenticated, service_role;
grant execute on function public.sp_fmt_cap(numeric), public.sp_size_tier_calc(numeric, numeric, numeric[]), public.sp_live_px(text),
  public.sp_size_tier_at(text, numeric, date) to service_role;

-- ── Small stocks (Live): small + both. The price band is gone; p_min_px stays as a floor of $0.10 (and p_max_px is accepted but
-- ignored) so an older open page can still call it. % change and $ traded filters are unchanged.
create or replace function public.jr_live_scan(p_n integer default 20, p_syms text[] default null::text[], p_min_px numeric default 0.10, p_max_px numeric default 20,
  p_chg_mode text default 'up'::text, p_chg numeric default 5, p_min_dollars numeric default 500000)
returns table(symbol text, close numeric, chg numeric, split boolean, vol numeric, rv numeric, dollars numeric, cl numeric, runner integer, spikes integer,
  ig_d date, rot numeric, ah numeric, phase text, score numeric, d date, sess text, pre_vol numeric)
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
        or (m.px >= coalesce(p_min_px, 0.10)
          and m.v * m.px >= coalesce(p_min_dollars, 0)
          and case coalesce(p_chg_mode, 'any')
                when 'up' then greatest(m.pct, m.ahp) >= coalesce(p_chg, 0)
                when 'down' then least(m.pct, m.ahp) <= -coalesce(p_chg, 0)
                when 'both' then greatest(abs(m.pct), abs(m.ahp)) >= coalesce(p_chg, 0)
                else true end
          and exists (select 1 from sp_size_tier_at(m.symbol, m.px) z where z.tier in ('small', 'both'))))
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

-- ── Large caps (Live): large + both. MAG 7+ (p_list = 'mag') is untouched.
create or replace function public.jr_big_live_scan(p_list text default 'large'::text, p_n integer default 20, p_min_px numeric default 0.10, p_max_px numeric default null::numeric,
  p_chg_mode text default 'both'::text, p_chg numeric default 2, p_min_dollars numeric default 5000000)
returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, level integer, step numeric, odds integer, runner integer, d date)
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
      or (q.pct is not null and q.px >= coalesce(p_min_px, 0.10) and q.v * q.px >= coalesce(p_min_dollars, 0)
        and case coalesce(p_chg_mode, 'any') when 'up' then q.pct >= coalesce(p_chg, 0) when 'down' then q.pct <= -coalesce(p_chg, 0)
              when 'both' then abs(q.pct) >= coalesce(p_chg, 0) else true end
        and sp_quote_ok(q.symbol, q.market_state, q.price, q.prev_close, q.quote_date)
        and exists (select 1 from sp_size_tier_at(q.symbol, q.px) z where z.tier in ('large', 'both')))),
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
