-- THE VOLUME FEED CAN FAIL WITHOUT HIDING THE MOVERS (STEP 283, 12/17: Nasdaq answered slowly, every pre-market volume was saved as 0, the Live scan with Shares = 1M was empty).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. Deploy fast-scan AFTER this is applied (it calls vol_feed_note()). The page works before and after.
--
-- 1) vol_accum: a reading that could not be measured is NULL (unknown), a real 0 is only saved when Nasdaq answered and reported no trades. Today's rows that were saved
--    as 0 by the failure (all three sessions 0) become unknown again, so the movers run measures them again.
-- 2) jr_live_scan(): a stock whose volume is unknown (pre-market, no reading today) is listed with vol_na = true and is NOT removed by the Shares or $ filters; the % filter,
--    price, tier and quote checks still apply. The old 8-argument version is dropped first (the new one returns one more column).
-- 3) vol_feed_status + vol_feed_note(): the monitor. Each movers run reports how many Nasdaq calls worked. Two bad runs in a row (every call failed) = down: the function
--    returns 'down' ONCE (fast-scan sends one Telegram message); the first good run afterwards returns 'up' ONCE. vol_feed_state(): what the Scan window shows.
-- 4) vol_movers_kick(): the cron call waits at most 20 s (was 90 s) - a slow function can no longer hold the shared request queue. The address and key are read at run
--    time (as bars_15m_kick does); nothing is written here.

-- 1)
update public.vol_accum set pre_vol = null, reg_vol = null, post_vol = null, today_vol = null
where d >= date '2026-12-17' and coalesce(today_vol, 0) = 0 and coalesce(pre_vol, 0) = 0 and coalesce(reg_vol, 0) = 0 and coalesce(post_vol, 0) = 0;

-- 2)
drop function if exists public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric);
create function public.jr_live_scan(p_n integer default 20, p_syms text[] default null::text[], p_min_px numeric default 0.025, p_max_px numeric default 20,
  p_chg_mode text default 'up'::text, p_chg numeric default 5, p_min_dollars numeric default 500000, p_min_shares numeric default null)
returns table(symbol text, close numeric, chg numeric, split boolean, vol numeric, rv numeric, dollars numeric, cl numeric, runner integer, spikes integer,
  ig_d date, rot numeric, ah numeric, phase text, score numeric, d date, sess text, pre_vol numeric, vol_na boolean)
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
    select lv.*, t.d,
      -- STEP 283: before the open the quote's volume is yesterday's, so a stock with no reading today (never measured, or the feed gave no answer) has UNKNOWN volume: "volume n/a", not 0
      (va.today_vol is null and lv.market_state = 'PRE') na,
      case when va.today_vol is null and lv.market_state = 'PRE' then null else greatest(coalesce(va.today_vol, 0), lv.qv)::numeric end v,
      va.pre_vol::numeric pv, va.prev_vol::numeric yv
    from lv cross join t left join vol_accum va on va.symbol = lv.symbol and va.d = t.d
    where lv.px > 0 and lv.pct is not null),
  b as (
    select m.* from m
    where (p_syms is not null
        or (m.px >= coalesce(p_min_px, 0.025)
          and (m.na or (m.v * m.px >= coalesce(p_min_dollars, 0) and m.v >= coalesce(p_min_shares, 0)))   -- unknown volume is never filtered out by a Shares or $ filter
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
    x.d, case x.market_state when 'PRE' then 'pre-market' when 'REGULAR' then 'regular' when 'POST' then 'after-hours' when 'POSTPOST' then 'after-hours' else lower(x.market_state) end, x.pv, x.na
  from x
  order by case p_chg_mode when 'up' then x.pct when 'down' then -x.pct else abs(x.pct) end desc, x.symbol
  limit greatest(1, least(p_n, 1000))
$function$;

revoke all on function public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.jr_live_scan(integer, text[], numeric, numeric, text, numeric, numeric, numeric) to authenticated, service_role;

-- 3)
create table if not exists public.vol_feed_status (
  id int primary key default 1 check (id = 1),
  down boolean not null default false, down_since timestamptz, bad_runs int not null default 0,
  last_ok_at timestamptz, last_run_at timestamptz, detail text, updated_at timestamptz not null default now());
insert into public.vol_feed_status (id) values (1) on conflict (id) do nothing;
alter table public.vol_feed_status enable row level security;
revoke all on public.vol_feed_status from public, anon, authenticated;

create or replace function public.vol_feed_note(p_ok int, p_fail int, p_why text default null, p_ms int default null)
returns text language plpgsql security definer set search_path to 'public' as $fn$
declare s public.vol_feed_status%rowtype; v text := null;
begin
  insert into public.vol_feed_status (id) values (1) on conflict (id) do nothing;
  select * into s from public.vol_feed_status where id = 1 for update;
  if coalesce(p_ok, 0) + coalesce(p_fail, 0) < 3 then return null; end if;   -- too few calls to say anything
  if coalesce(p_ok, 0) = 0 then   -- every call failed
    s.bad_runs := s.bad_runs + 1;
    if s.bad_runs >= 2 and not s.down then s.down := true; s.down_since := now(); v := 'down'; end if;
    s.detail := left(coalesce(p_why, 'no answer'), 120);
  else
    s.bad_runs := 0; s.last_ok_at := now(); s.detail := case when p_ms is not null then 'answers in about ' || p_ms || ' ms' else null end;
    if s.down then s.down := false; s.down_since := null; v := 'up'; end if;
  end if;
  update public.vol_feed_status set down = s.down, down_since = s.down_since, bad_runs = s.bad_runs, last_ok_at = s.last_ok_at, last_run_at = now(), detail = s.detail, updated_at = now() where id = 1;
  return v;
end $fn$;
revoke all on function public.vol_feed_note(int, int, text, int) from public, anon, authenticated;
grant execute on function public.vol_feed_note(int, int, text, int) to service_role;

create or replace function public.vol_feed_state()
returns table(down boolean, down_since timestamptz, last_ok_at timestamptz, detail text)
language sql stable security definer set search_path to 'public' as $fn$
  select f.down, f.down_since, f.last_ok_at, f.detail from public.vol_feed_status f where f.id = 1
$fn$;
revoke all on function public.vol_feed_state() from public, anon;
grant execute on function public.vol_feed_state() to authenticated, service_role;

-- 4)
create or replace function public.vol_movers_kick() returns void
language plpgsql security definer set search_path to 'public' as $fn$
declare v_def text; v_key text; v_url text;
begin
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/fast-scan',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{"mode":"movers"}'::jsonb, timeout_milliseconds := 20000);
end $fn$;
revoke all on function public.vol_movers_kick() from public, anon, authenticated;
