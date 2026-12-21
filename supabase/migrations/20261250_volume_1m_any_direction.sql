-- ANY STOCK WITH 1M+ SHARES TODAY SHOWS UP, UP OR DOWN (STEP 293, 12/21: JUNS -24% pre-market on 3M+ shares was not in the "Up" scan).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. No edge function has to be deployed. The page works before and after.
--
-- 1) pb_settings.scan_vol_shares (1,000,000): the limit, changed with one update. scan_vol_slots (12): places per measuring run kept for flat high-volume stocks.
--      update public.pb_settings set scan_vol_shares = 2000000 where id = 1;
-- 2) jr_live_scan(): on "Up", a stock with that many shares today is listed whatever its % change (same price range, size tier, $ and Shares filters, quote check),
--    marked hv = true, after the movers, by shares. "Down", "Both", "Any" and Scan tickers: unchanged. The return type gains hv, so the function is dropped and re-created.
-- 3) vol_movers_list(): also measures stocks with that many shares and a move under 5% (same signature, same calls per run: fast-scan is unchanged).
-- 4) an index so counting a stock's alerts does not read the whole alert table for every listed row.
-- Unknown volume is never a pass: before the open the quote's volume is yesterday's and is not used; only a saved reading for today counts there.

-- 1)
alter table public.pb_settings add column if not exists scan_vol_shares numeric not null default 1000000;
alter table public.pb_settings add column if not exists scan_vol_slots int not null default 12;

-- 2)
drop function if exists public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric);
create function public.jr_live_scan(p_n integer default 20, p_syms text[] default null::text[], p_min_px numeric default 0.025, p_max_px numeric default 20,
  p_chg_mode text default 'up'::text, p_chg numeric default 5, p_min_dollars numeric default 500000, p_min_shares numeric default null)
returns table(symbol text, close numeric, chg numeric, split boolean, vol numeric, rv numeric, dollars numeric, cl numeric, runner integer, spikes integer,
  ig_d date, rot numeric, ah numeric, phase text, score numeric, d date, sess text, pre_vol numeric, vol_na boolean, hv boolean)
language sql stable security definer set search_path to 'public'
as $function$
  with t as (select (now() at time zone 'America/New_York')::date d),
  cfg as (select s.scan_vol_shares n from pb_settings s where s.id = 1),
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
    select lv.*, t.d,
      -- STEP 283: before the open the quote's volume is yesterday's, so a stock with no reading today (never measured, or the feed gave no answer) has UNKNOWN volume: "volume n/a", not 0
      (va.today_vol is null and lv.market_state = 'PRE') na,
      case when va.today_vol is null and lv.market_state = 'PRE' then null else greatest(coalesce(va.today_vol, 0), lv.qv)::numeric end v,
      va.pre_vol::numeric pv, va.prev_vol::numeric yv,
      -- STEP 293: today's shares reached the limit. A saved reading for today counts in every session; the quote's volume only once today's regular session has
      -- started (REGULAR / POST). Before the open and overnight it is yesterday's, and an unknown volume is never a pass.
      coalesce(va.today_vol >= (select n from cfg), false)
        or coalesce(lv.market_state in ('REGULAR', 'POST', 'POSTPOST') and lv.qv >= (select n from cfg), false) hvol
    from lv cross join t left join vol_accum va on va.symbol = lv.symbol and va.d = t.d
    where lv.px > 0 and lv.pct is not null),
  -- STEP 293: the cheap filters run first (b0, kept apart on purpose), the slow size-tier check only on what is left. With "or 1M+ shares" the database
  -- would otherwise ask the tier of every quoted stock (7.6 s instead of under 3 s, over the app's 8 s limit).
  b0 as materialized (
    select m.* from m
    where (p_syms is not null
        or (m.px >= coalesce(p_min_px, 0.025)
          and (m.na or (m.v * m.px >= coalesce(p_min_dollars, 0) and m.v >= coalesce(p_min_shares, 0)))   -- unknown volume is never filtered out by a Shares or $ filter
          and case coalesce(p_chg_mode, 'any')
                when 'up' then greatest(m.pct, m.ahp) >= coalesce(p_chg, 0) or m.hvol   -- STEP 293: on "Up", 1M+ shares shows whatever the % change
                when 'down' then least(m.pct, m.ahp) <= -coalesce(p_chg, 0)
                when 'both' then greatest(abs(m.pct), abs(m.ahp)) >= coalesce(p_chg, 0)
                else true end))),
  b as (
    select m.* from b0 m
    where (p_syms is not null or exists (select 1 from sp_size_tier_at(m.symbol, m.px) z where z.tier in ('small', 'both')))
      and sp_quote_ok(m.symbol, m.market_state, m.price, m.prev_close, m.quote_date)),
  x as (
    select b.*, b.v / nullif(b.yv, 0) rv0,
      -- STEP 293: hv = listed only because of the volume (the % filter alone would have dropped it)
      coalesce(p_syms is null and p_chg_mode = 'up' and b.hvol and not coalesce(greatest(b.pct, b.ahp) >= coalesce(p_chg, 0), false), false) hv,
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
    x.d, case x.market_state when 'PRE' then 'pre-market' when 'REGULAR' then 'regular' when 'POST' then 'after-hours' when 'POSTPOST' then 'after-hours' else lower(x.market_state) end, x.pv, x.na, x.hv
  from x
  -- STEP 293: the movers first, by % as before; then the high-volume rows, by shares traded
  order by x.hv, case when x.hv then x.v end desc nulls last, case p_chg_mode when 'up' then x.pct when 'down' then -x.pct else abs(x.pct) end desc, x.symbol
  limit greatest(1, least(p_n, 1000))
$function$;

revoke all on function public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric) to authenticated, service_role;

-- 3)
create or replace function public.vol_movers_list(p_n integer default 60)
returns table(symbol text)
language sql stable security definer set search_path to 'public'
as $function$
  with cfg as (select s.scan_vol_shares n, s.scan_vol_slots slots, s.surge_max_px max_px from pb_settings s where s.id = 1),
  lv as (
    select distinct on (l.symbol) l.symbol,
      -- STEP 293: the quote's volume is today's only once the regular session has started
      case when l.market_state in ('REGULAR','POST','POSTPOST') then l.volume end qv,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_price is not null then l.ext_price else l.price end px,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_change_pct is not null then l.ext_change_pct else l.change_pct end pct, l.updated_at
    from (select symbol, price, change_pct, ext_price, ext_change_pct, market_state, updated_at, volume from price_live
          union all select symbol, price, change_pct, ext_price, ext_change_pct, market_state, updated_at, volume from market_live) l
    order by l.symbol, l.updated_at desc),
  pick as (
    select w.symbol, 0 pri, 0::numeric mv from pb_watch w where w.state = 'on'
    union all
    select lv.symbol, case when abs(lv.pct) >= 10 then 1 else 2 end, abs(lv.pct) from lv
    where lv.updated_at > now() - interval '30 minutes' and lv.px between 0.025 and 100 and abs(lv.pct) >= 5
      and not exists (select 1 from pb_watch w where w.symbol = lv.symbol and w.state = 'on')
    union all
    -- STEP 293: 1M+ shares today with a move under 5% (mv = shares traded since the last reading, so a stock trading heavily now comes first)
    select lv.symbol, 3, greatest(coalesce(lv.qv, 0) - coalesce(a.today_vol, 0), 0)::numeric from lv
    cross join cfg
    left join vol_accum a on a.symbol = lv.symbol and a.d = (now() at time zone 'America/New_York')::date
    where lv.updated_at > now() - interval '30 minutes' and lv.px between 0.025 and cfg.max_px and coalesce(abs(lv.pct), 0) < 5
      and (coalesce(a.today_vol >= cfg.n, false) or coalesce(lv.qv >= cfg.n, false))
      and not exists (select 1 from pb_watch w where w.symbol = lv.symbol and w.state = 'on'))
  , due as (
  select p.symbol, p.pri, row_number() over (partition by p.pri = 3 order by p.pri, (va.updated_at is null) desc, p.mv desc, p.symbol) rn from pick p
  left join vol_accum va on va.symbol = p.symbol and va.d = (now() at time zone 'America/New_York')::date
  where p.symbol ~ '^[A-Z][A-Z.\-]{0,6}$'
    and (va.updated_at is null or va.updated_at < now() - case when p.pri in (0, 1, 3) then interval '60 seconds' else interval '5 minutes' end)
    and not exists (select 1 from tg_mute m where m.symbol = p.symbol)
)
  -- watched first; then scan_vol_slots of the run are kept for the flat 1M+ stocks (movers would otherwise fill every run); then the movers; then the rest
  select d.symbol from due d cross join cfg
  order by case when d.pri = 0 then 0 when d.pri = 3 and d.rn <= cfg.slots then 1 when d.pri < 3 then 2 else 3 end, d.pri, d.rn
  limit greatest(1, least(p_n, 100))
$function$;

revoke all on function public.vol_movers_list(integer) from public, anon, authenticated;
grant execute on function public.vol_movers_list(integer) to service_role;

-- 4)
create index if not exists fast_alerts_symbol_at on public.fast_alerts (symbol, at);

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select scan_vol_shares, scan_vol_slots from public.pb_settings;
--    select count(*) filter (where hv) high_volume, count(*) total from public.jr_live_scan(p_n => 1000, p_min_dollars => 0, p_min_shares => 1000000);
--    select count(*) from public.vol_movers_list(48);
