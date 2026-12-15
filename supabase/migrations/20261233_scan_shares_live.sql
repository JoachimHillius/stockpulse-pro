-- SMALL STOCKS LIVE: a shares filter, a $0.025 price floor, faster mover volume, and prices first for the stocks that matter at 4:00 AM.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. Deploy price-scan and fast-scan AFTER this is applied
-- (price-scan reads price_priority_symbols(), fast-scan asks vol_movers_list() for up to 80 symbols).
--
-- 1) jr_live_scan(): new optional p_min_shares = today's shares traded INCLUDING pre-market and after-hours (the same number the REL. VOL "x sh" shows).
--    The price floor goes from $0.10 to $0.025. The tiers (sp_size_tier_at), % change and $ traded filters are unchanged; p_min_shares is ignored for Scan tickers (p_syms).
--    The old 7-argument version is dropped first, otherwise two versions would exist and a call with the old argument names could not choose between them.
-- 2) vol_movers_list(): the stocks whose volume is measured. Price $0.025-$100 (was $0.10-$100), up / down 5%+. A mover of 10%+ is measured again when its
--    reading is older than 60 seconds (so every 2-minute run), the others when older than 5 minutes. 10%+ and never-measured stocks come first. Up to 100 per call.
-- 3) price_priority_symbols(): what price-scan prices FIRST: yesterday's after-hours movers (5%+), the runner alerts of the last 3 days, the phase runners,
--    the fast list and the fast alerts of the last 30 hours.
-- 4) The movers cron: 08:00-23:59 UTC (was 09:00), so 4:00 AM New York is covered in summer time too. Before 4 AM there is nothing fresh, so those runs do nothing.

-- 1)
drop function if exists public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric);
create function public.jr_live_scan(p_n integer default 20, p_syms text[] default null::text[], p_min_px numeric default 0.025, p_max_px numeric default 20,
  p_chg_mode text default 'up'::text, p_chg numeric default 5, p_min_dollars numeric default 500000, p_min_shares numeric default null)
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
        or (m.px >= coalesce(p_min_px, 0.025)
          and m.v * m.px >= coalesce(p_min_dollars, 0)
          and m.v >= coalesce(p_min_shares, 0)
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

revoke all on function public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric) to authenticated, service_role;

-- 2)
create or replace function public.vol_movers_list(p_n integer default 60)
returns table(symbol text)
language sql stable security definer set search_path to 'public'
as $function$
  with lv as (
    select distinct on (l.symbol) l.symbol,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_price is not null then l.ext_price else l.price end px,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_change_pct is not null then l.ext_change_pct else l.change_pct end pct, l.updated_at
    from (select symbol, price, change_pct, ext_price, ext_change_pct, market_state, updated_at from price_live
          union all select symbol, price, change_pct, ext_price, ext_change_pct, market_state, updated_at from market_live) l
    order by l.symbol, l.updated_at desc)
  select lv.symbol from lv
  left join vol_accum va on va.symbol = lv.symbol and va.d = (now() at time zone 'America/New_York')::date
  where lv.updated_at > now() - interval '30 minutes' and lv.px between 0.025 and 100 and abs(lv.pct) >= 5
    and lv.symbol ~ '^[A-Z][A-Z.\-]{0,6}$'
    and (va.updated_at is null or va.updated_at < now() - case when abs(lv.pct) >= 10 then interval '60 seconds' else interval '5 minutes' end)
    and not exists (select 1 from tg_mute m where m.symbol = lv.symbol)
  order by (abs(lv.pct) >= 10) desc, (va.updated_at is null) desc, abs(lv.pct) desc, lv.symbol
  limit greatest(1, least(p_n, 100))
$function$;

revoke all on function public.vol_movers_list(integer) from public, anon, authenticated;
grant execute on function public.vol_movers_list(integer) to service_role;

-- 3)
create or replace function public.price_priority_symbols()
returns table(symbol text)
language sql stable security definer set search_path to 'public'
as $function$
  select distinct x.s from (
    select p.symbol s from price_live p where p.updated_at > now() - interval '30 hours' and abs(coalesce(p.ext_change_pct, 0)) >= 5
    union select r.symbol from runner_alerts r where r.d >= (now() at time zone 'America/New_York')::date - 3
    union select r.symbol from phase_runners r
    union select w.symbol from fast_watch w
    union select a.symbol from fast_alerts a where a.at > now() - interval '30 hours') x
  where x.s ~ '^[A-Z][A-Z.\-]{0,5}$'
$function$;
revoke all on function public.price_priority_symbols() from public, anon, authenticated;
grant execute on function public.price_priority_symbols() to service_role;

-- 4)
select cron.schedule('vol-movers-a', '*/2 8-23 * * 1-5', 'select public.vol_movers_kick()');

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select pg_get_function_identity_arguments(oid) from pg_proc where proname = 'jr_live_scan';       -- exactly one row, ending in p_min_shares numeric
--    select jobname, schedule from cron.job where jobname like 'vol-movers%';                          -- a: */2 8-23 * * 1-5
--    select count(*) from public.price_priority_symbols();                                             -- a few hundred (service role)
