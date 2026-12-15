-- ETF scanner tab: leveraged and inverse ETFs (single-stock + index), separate from the stock lists.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor.
--
--  * etf_symbols        the universe: leveraged / inverse ETFs read from the Nasdaq Trader directory by the etf-universe-sync edge function (service role).
--                       Rows are never deleted; a fund that is gone gets active = false.
--  * etf_live           live quotes of the priced ETFs, written by price-scan. A SEPARATE table on purpose: price_live feeds the stock scans, the runner /
--                       spike alerts, the meters and the alarms, so an ETF row there could show up in all of them. Same columns as price_live.
--  * etf_priced_symbols()   which ETFs are priced: active, average traded >= $1M a day over the last 20 trading days; a new fund without 20 days
--                       of history is included for its first 30 days. price-scan reads it; get_sync_universe() adds it, so the daily price_history
--                       sync (sync-price-history) loads their history. ETFs are NOT put in market_symbols: Single Pattern, bars_15m / bars_5m,
--                       the runner playbook and the symbol directory refresh read market_symbols and never see them.
--  * etf_live_scan() / etf_eod_scan()   the ETFs tab: Live (etf_live) and Last close (price_history). Sorted by % change, highest first; each row carries
--                       the leverage, direction and the underlying with ITS % change from price_live (for an index / sector fund: a priced stand-in
--                       such as SPY, QQQ, SMH when the name maps to one).
--  * jr_eod_scan()      the stock Last-close scan, unchanged except that ETFs in price_history are left out (a "Scan tickers" list still finds them).
--  * jr_eod_snaps       the saved-scan table accepts tab = 'etf'.
--  * etf_universe_kick()  starts etf-universe-sync. Cron (UTC): etf-universe-sync Monday 05:30. After deploying the function, run it once:
--                       select public.etf_universe_kick();

create table if not exists public.etf_symbols (
  symbol text primary key,
  name text,
  exchange text,
  issuer text,
  leverage numeric,                                         -- signed: 2, 3, 1.5 for bull funds, -1, -2, -3 for bear funds; null = the name does not say
  direction text check (direction in ('bull', 'bear')),
  underlying text,                                          -- a ticker for a single stock, otherwise an index / sector stand-in ticker or its name
  kind text check (kind in ('single', 'index', 'sector')),
  active boolean not null default true,
  added_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.etf_live (
  symbol text primary key,
  price numeric, change numeric, change_pct numeric, prev_close numeric, volume bigint,
  market_state text, ext_price numeric, ext_change numeric, ext_change_pct numeric,
  day_open numeric, day_high numeric, day_low numeric, quote_date date, quote_time timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists etf_live_updated_idx on public.etf_live (updated_at);

-- Signed-in users may read; nobody signed in through the app can write (the edge functions write with the service role).
alter table public.etf_symbols enable row level security;
alter table public.etf_live enable row level security;
revoke all on public.etf_symbols, public.etf_live from public, anon, authenticated;
grant select on public.etf_symbols, public.etf_live to authenticated;
drop policy if exists signed_in_read on public.etf_symbols;
drop policy if exists signed_in_read on public.etf_live;
create policy signed_in_read on public.etf_symbols for select to authenticated using (true);
create policy signed_in_read on public.etf_live for select to authenticated using (true);
grant all on public.etf_symbols, public.etf_live to service_role;

-- saved scans: the new tab
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.jr_eod_snaps'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%small%large%mag%' loop
    execute format('alter table public.jr_eod_snaps drop constraint %I', c);
  end loop;
  alter table public.jr_eod_snaps add constraint jr_eod_snaps_tab_check check (tab in ('small', 'large', 'mag', 'etf'));
end $$;

-- which ETFs are priced (live from 4 AM, and in the daily history sync)
create or replace function public.etf_priced_symbols() returns table(symbol text)
language sql stable security definer set search_path to 'public' as $$
  select e.symbol from etf_symbols e
   where e.active and e.symbol ~ '^[A-Z]{1,5}$' and (
     ((select count(*) from price_history h where h.symbol = e.symbol and h.trading_date >= current_date - 45) < 20 and e.added_at > now() - interval '30 days')
     or coalesce((select avg(z.close * z.volume) from (select h.close, h.volume from price_history h where h.symbol = e.symbol order by h.trading_date desc limit 20) z), 0) >= 1000000)
$$;
revoke all on function public.etf_priced_symbols() from public, anon, authenticated;
grant execute on function public.etf_priced_symbols() to service_role;

-- the daily price_history sync: the same list as before (copy of 20261213) plus the priced ETFs
create or replace function public.get_sync_universe(p_omen_days integer default 30)
returns table(symbol text) language sql stable as $function$
  select distinct s from (
    select symbol from scanner_watchlist
    union select symbol from user_watchlist
    union select symbol from sp_user_watchlist
    union select symbol from swing_watchlist
    union select symbol from trade_sales
    union select symbol from sp_compare
    union select symbol from omen_daily_summary where trading_date >= current_date - p_omen_days
    union select symbol from public.coverage_symbols
    union select symbol from public.etf_priced_symbols()
    union select unnest(array['SPY','QQQ','IWM','DIA'])
  ) t(s)
  where s is not null and s ~ '^[A-Z]{1,6}$' and s not in (select symbol from public.sync_blocklist);
$function$;

-- the stock Last-close scan without ETFs (a copy of 20261207 with one added line)
create or replace function public.jr_eod_scan(p_kind text default 'penny', p_n integer default 20, p_syms text[] default null, p_d date default null)
 returns table(symbol text, close numeric, chg numeric, split boolean, vol numeric, rv numeric, dollars numeric, cl numeric, runner integer, spikes integer, ig_d date, rot numeric, ah numeric, phase text, score numeric, d date)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with t as (select max(trading_date) d,
      coalesce(p_d < (now() at time zone 'America/New_York')::date, false) past   -- true = rebuilding an earlier day
    from price_history where trading_date <= coalesce(p_d, (now() at time zone 'America/New_York')::date)),
  ph as (
    select p.symbol, p.high, p.low, p.close, p.volume::numeric volume, t.d, t.past,
      (select q.close from price_history q where q.symbol = p.symbol and q.trading_date < t.d order by q.trading_date desc limit 1) pc,
      (select avg(z.volume) from (select q.volume from price_history q where q.symbol = p.symbol and q.trading_date < t.d order by q.trading_date desc limit 20) z) av
    from price_history p cross join t
    where p.trading_date = t.d and p.close > 0
      and (p_syms is not null or not exists (select 1 from etf_symbols e where e.symbol = p.symbol))   -- ETFs have their own tab
      and (case when p_syms is not null then p.symbol = any(p_syms)
                when p_kind = 'large' then p.close >= 10 and p.volume * p.close >= 5e7
                else p.close >= 0.10 and p.close < 20 and p.volume * p.close >= 1e6 end)),
  live as (
    select distinct on (l.symbol) l.symbol, l.change_pct, l.ext_change_pct, l.market_state, l.updated_at
    from (select symbol, change_pct, ext_change_pct, market_state, updated_at from price_live
          union all select symbol, change_pct, ext_change_pct, market_state, updated_at from market_live) l
    where l.symbol in (select ph.symbol from ph) order by l.symbol, l.updated_at desc),
  x as (
    select ph.*, lv.change_pct lchg, lv.ext_change_pct, lv.market_state, lv.updated_at lat,
      (ph.close / nullif(ph.pc, 0) - 1) * 100 dchg, ph.volume / nullif(ph.av, 0) rv0,
      (ph.close - ph.low) / nullif(ph.high - ph.low, 0) cl0,
      (select count(*)::int from runner_alerts a where a.symbol = ph.symbol and a.d = ph.d) ra,
      (select count(*)::int from fast_alerts f where f.symbol = ph.symbol and f.at >= ph.d::timestamp at time zone 'America/New_York'
         and f.at < (ph.d + 1)::timestamp at time zone 'America/New_York' and f.kind in ('1m', '5m', 'hi')) ups,
      case when not ph.past then (select r.ig_d from phase_runners r where r.symbol = ph.symbol) end igd,
      case when not ph.past then (select ph.volume / greatest(coalesce(s.float_shares, 0), coalesce(s.shares_out, 0)) from symbol_float s
         where s.symbol = ph.symbol and greatest(coalesce(s.float_shares, 0), coalesce(s.shares_out, 0)) > 0) end rot0,
      case when not ph.past then (select c.line from phase_cache c where c.symbol = ph.symbol) end pl
    from ph left join live lv on lv.symbol = ph.symbol),
  y as (
    select x.*,
      x.lchg is not null and (x.lat at time zone 'America/New_York')::date = x.d sameday,
      ((x.lchg is not null and (x.lat at time zone 'America/New_York')::date = x.d and abs(coalesce(x.dchg, 0) - x.lchg) > 50)
        or x.pc > x.high * 2.5 or x.pc < x.low / 2.5) spl,
      case when not x.past and x.market_state in ('POST', 'POSTPOST', 'CLOSED') and (x.lat at time zone 'America/New_York')::date = x.d then x.ext_change_pct end ah0
    from x),
  z as (select y.*, case when not y.spl then y.dchg when y.sameday then y.lchg end c, case when y.spl then null else y.rv0 end rvv from y)
  select z.symbol, z.close, round(z.c, 1), z.spl, z.volume, round(z.rvv, 1), round(z.close * z.volume), round(z.cl0, 2),
    z.ra, z.ups, z.igd, round(z.rot0, 1), round(z.ah0, 1), z.pl,
    round(case when p_kind = 'large' then
        least(abs(coalesce(z.c, 0)), 15) * 3 + least(coalesce(z.rvv, 0), 10) * 4
      + case when z.cl0 >= 0.8 or z.cl0 <= 0.2 then 10 else 0 end + least(z.ups, 10) * 2 + least(abs(coalesce(z.ah0, 0)), 10) * 2
      else
        least(greatest(coalesce(z.c, 0), 0), 100) * 0.4 + least(coalesce(z.rvv, 0), 20) * 2
      + case when z.cl0 >= 0.8 then 15 when z.cl0 <= 0.2 then -10 else 0 end
      + least(z.ra, 3) * 8 + least(z.ups, 10) + case when z.igd is not null then 10 else 0 end
      + least(coalesce(z.rot0, 0), 10) * 2 + least(greatest(coalesce(z.ah0, 0), -20), 30) * 0.5 end, 1) sc,
    z.d
  from z order by sc desc nulls last limit greatest(1, least(p_n, 50))
$function$;

-- ── the ETFs tab ─────────────────────────────────────────────────────────────────────────────────
-- Live. Same rules as the Large caps live scan: pre-market only the pre-market move counts, otherwise the day's move; a quote from an earlier day or
-- with a wrong previous close is left out (sp_quote_ok); Change up / down / both / any and $ traded filters. p_syms (Scan tickers) skips the filters.
create or replace function public.etf_live_scan(p_n integer default 500, p_chg_mode text default 'both', p_chg numeric default 2,
  p_min_dollars numeric default 1000000, p_syms text[] default null)
returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, d date,
  name text, leverage numeric, direction text, underlying text, kind text, und_px numeric, und_chg numeric)
language sql stable security definer set search_path to 'public'
as $function$
  with t as (select (now() at time zone 'America/New_York')::date d, sp_vol_frac(now()) f),
  q as (
    select l.symbol, l.price, l.prev_close, l.quote_date, l.volume::numeric v, l.market_state,
      case when l.market_state in ('PRE', 'POST', 'POSTPOST') and l.ext_price is not null then l.ext_price else l.price end px,
      case when l.market_state = 'PRE' then case when l.ext_price is not null then l.ext_change_pct end else l.change_pct end pct
    from etf_live l join etf_symbols e on e.symbol = l.symbol and e.active
    where l.updated_at > now() - interval '30 minutes' and l.price > 0 and (p_syms is null or l.symbol = any(p_syms))),
  lv as (
    select q.* from q
    where p_syms is not null
      or (q.pct is not null and q.v * q.px >= coalesce(p_min_dollars, 0)
        and case coalesce(p_chg_mode, 'any') when 'up' then q.pct >= coalesce(p_chg, 0) when 'down' then q.pct <= -coalesce(p_chg, 0)
              when 'both' then abs(q.pct) >= coalesce(p_chg, 0) else true end
        and sp_quote_ok(q.symbol, q.market_state, q.price, q.prev_close, q.quote_date))),
  x as (select lv.*, e.name, e.leverage, e.direction, e.underlying, e.kind, sp_avgvol20(lv.symbol) av,
          u.px und_px, u.pct und_chg
        from lv join etf_symbols e on e.symbol = lv.symbol
        left join lateral (
          select case when p.market_state in ('PRE', 'POST', 'POSTPOST') and p.ext_price is not null then p.ext_price else p.price end px,
                 case when p.market_state = 'PRE' then case when p.ext_price is not null then p.ext_change_pct end else p.change_pct end pct
            from price_live p where p.symbol = e.underlying and p.updated_at > now() - interval '30 minutes' and p.price > 0) u on true),
  y as (select x.*, case when x.market_state in ('PRE', 'PREPRE', 'CLOSED') then null when x.av > 0 then x.v / (x.av * (select f from t)) end pace from x)
  select y.symbol, y.px, round(y.pct, 1), y.v, round(y.pace, 1), round(y.px * y.v),
    round(least(abs(coalesce(y.pct, 0)), 30) * 2 + least(coalesce(y.pace, 0), 10) * 4, 1),
    case y.market_state when 'PRE' then 'pre-market' when 'REGULAR' then 'regular' when 'POST' then 'after-hours' when 'POSTPOST' then 'after-hours' else lower(y.market_state) end,
    (select d from t), y.name, y.leverage, y.direction, y.underlying, y.kind, y.und_px, round(y.und_chg, 1)
  from y
  order by y.pct desc nulls last, y.symbol
  limit greatest(1, least(p_n, 1000))
$function$;

-- Last close: the newest day in price_history (or p_d / the latest day before it); ETFs with at least $1M traded that day.
create or replace function public.etf_eod_scan(p_n integer default 500, p_d date default null, p_syms text[] default null)
returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, d date,
  name text, leverage numeric, direction text, underlying text, kind text, und_px numeric, und_chg numeric)
language sql stable security definer set search_path to 'public'
as $function$
  with t as (select max(h.trading_date) d from price_history h join etf_symbols e on e.symbol = h.symbol
              where h.trading_date <= coalesce(p_d, (now() at time zone 'America/New_York')::date)),
  ph as (
    select p.symbol, p.close, p.volume::numeric volume, t.d,
      (select q.close from price_history q where q.symbol = p.symbol and q.trading_date < t.d and q.close > 0 order by q.trading_date desc limit 1) pc,
      (select avg(z.volume) from (select q.volume from price_history q where q.symbol = p.symbol and q.trading_date < t.d order by q.trading_date desc limit 20) z) av
    from price_history p join etf_symbols e on e.symbol = p.symbol and e.active cross join t
    where p.trading_date = t.d and p.close > 0 and (p_syms is null and p.close * p.volume >= 1000000 or p.symbol = any(p_syms))),
  x as (
    select ph.*, e.name, e.leverage, e.direction, e.underlying, e.kind,
      (ph.close / nullif(ph.pc, 0) - 1) * 100 dchg,
      u.close uclose, (u.close / nullif((select q.close from price_history q where q.symbol = e.underlying and q.trading_date < ph.d and q.close > 0
                                           order by q.trading_date desc limit 1), 0) - 1) * 100 uchg
    from ph join etf_symbols e on e.symbol = ph.symbol
    left join price_history u on u.symbol = e.underlying and u.trading_date = ph.d)
  select x.symbol, x.close, round(x.dchg, 1), x.volume, round(x.volume / nullif(x.av, 0), 1), round(x.close * x.volume),
    round(least(abs(coalesce(x.dchg, 0)), 30) * 2 + least(coalesce(x.volume / nullif(x.av, 0), 0), 10) * 4, 1),
    null::text, x.d, x.name, x.leverage, x.direction, x.underlying, x.kind, x.uclose, round(x.uchg, 1)
  from x
  order by x.dchg desc nulls last, x.symbol
  limit greatest(1, least(p_n, 1000))
$function$;

revoke all on function public.etf_live_scan(integer, text, numeric, numeric, text[]) from public, anon;
revoke all on function public.etf_eod_scan(integer, date, text[]) from public, anon;
grant execute on function public.etf_live_scan(integer, text, numeric, numeric, text[]) to authenticated, service_role;
grant execute on function public.etf_eod_scan(integer, date, text[]) to authenticated, service_role;

-- ── the weekly start-up (same pattern as bars_15m_kick: the key and the address are read from an existing server function, never written here)
create or replace function public.etf_universe_kick() returns void
language plpgsql security definer set search_path to 'public' as $$
declare v_def text; v_key text; v_url text;
begin
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/etf-universe-sync',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
end $$;
revoke all on function public.etf_universe_kick() from public, anon, authenticated;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'etf-universe-sync';
  perform cron.schedule('etf-universe-sync', '30 5 * * 1', 'select public.etf_universe_kick()');
end $$;
