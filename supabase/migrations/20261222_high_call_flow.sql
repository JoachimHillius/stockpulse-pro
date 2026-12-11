-- "High call flow": a stock with unusually heavy short-dated CALL buying late in the day, shown in the Scan window until
-- 10:00 AM of the next trading day. Worked out in the background after each OMEN upload, because reading all of omen_flow
-- takes far longer than a page may wait. Admin only, like omen_flow itself.
--
-- YES = that day's short-dated call premium (2:30–4:00 PM New York, expiry within 7 calendar days) is in the top 20% of
-- the stock's own earlier days in omen_flow (at least 20 of them) AND is at least twice the put premium of the same window.

create table if not exists public.call_flow_yes (
  d date not null,
  symbol text not null,
  calls numeric not null,
  puts numeric not null,
  px numeric,       -- that day's close
  chg numeric,      -- that day's change in %
  dollars numeric,  -- that day's close × volume
  hit boolean,      -- next day's high reached +2% above its open (empty until that day is over)
  primary key (d, symbol)
);
create table if not exists public.call_flow_state (
  one boolean primary key default true check (one),
  last_id bigint,
  last_upload timestamptz,
  flow_date date,
  refreshed_at timestamptz not null default now()
);
alter table public.call_flow_yes enable row level security;
alter table public.call_flow_state enable row level security;
revoke all on public.call_flow_yes, public.call_flow_state from public, anon, authenticated;
grant all on public.call_flow_yes, public.call_flow_state to service_role;

-- Rebuilds the list, but only when omen_flow has changed since the last time. Returns the number of YES days, or null.
create or replace function public.call_flow_refresh()
returns integer language plpgsql security definer set search_path = public as $fn$
declare
  v_id bigint;
  v_up timestamptz;
  v_ny timestamp := now() at time zone 'America/New_York';
  v_n integer;
begin
  select max(id) into v_id from omen_flow;
  select max(upload_date) into v_up from omen_flow;
  if exists (select 1 from call_flow_state s where s.last_id is not distinct from v_id and s.last_upload is not distinct from v_up) then
    return null;
  end if;

  delete from call_flow_yes where true;
  insert into call_flow_yes (d, symbol, calls, puts, px, chg, dollars, hit)
  with r as (
    -- the same trade can be in both the OMEN and the smart-money file: count it once
    select distinct o.symbol, o.trading_date, lower(o.cp) cp, o."time", o.time_sort_key, o.strike, o.expiry, o.premium, o.size, o.stocklast
    from omen_flow o where o.symbol is not null and o.trading_date is not null),
  t as (
    select r.symbol, r.trading_date, r.cp,
      case when r.time_sort_key between 52200 and 57600 and r.expiry ~ '^\d\d/\d\d/\d{4}$'
                and to_date(r.expiry, 'MM/DD/YYYY') - r.trading_date between 0 and 7
                and r.premium ~ '^\$?[0-9][0-9,.]*[kKmMbB]?$'
        then replace(replace(rtrim(r.premium, 'kKmMbB'), '$', ''), ',', '')::numeric
             * case lower(right(r.premium, 1)) when 'k' then 1e3 when 'm' then 1e6 when 'b' then 1e9 else 1 end
      end v
    from r),
  f as (
    select t.symbol, t.trading_date,
      coalesce(sum(t.v) filter (where t.cp = 'call'), 0) calls,
      coalesce(sum(t.v) filter (where t.cp = 'put'), 0) puts
    from t group by t.symbol, t.trading_date),
  h as (
    select f.*, array_agg(f.calls) over (partition by f.symbol order by f.trading_date rows between unbounded preceding and 1 preceding) past from f),
  y as (
    select h.symbol, h.trading_date d, h.calls, h.puts from h
    where h.calls > 0 and h.calls >= 2 * h.puts and cardinality(h.past) >= 20
      and (select count(*) from unnest(h.past) p where p >= h.calls) <= 0.2 * cardinality(h.past))
  select y.d, y.symbol, y.calls, y.puts, day.close, round((day.close / nullif(before.close, 0) - 1) * 100, 1), round(day.close * day.volume), nxt.hit
  from y
  left join lateral (select p.close, p.volume, p.trading_date from price_history p
    where p.symbol = y.symbol and p.trading_date <= y.d order by p.trading_date desc limit 1) day on true
  left join lateral (select p.close from price_history p
    where p.symbol = y.symbol and p.trading_date < day.trading_date order by p.trading_date desc limit 1) before on true
  left join lateral (select p.high >= p.open * 1.02 hit from price_history p
    where p.symbol = y.symbol and p.trading_date > y.d and p.trading_date <= y.d + 5 and p.open > 0
      and (p.trading_date < v_ny::date or v_ny::time >= time '16:00')   -- a day still running has no final high
    order by p.trading_date limit 1) nxt on true;
  get diagnostics v_n = row_count;

  insert into call_flow_state (one, last_id, last_upload, flow_date, refreshed_at)
  values (true, v_id, v_up, (select max(trading_date) from omen_flow), now())
  on conflict (one) do update set last_id = excluded.last_id, last_upload = excluded.last_upload, flow_date = excluded.flow_date, refreshed_at = excluded.refreshed_at;
  return v_n;
end
$fn$;
revoke all on function public.call_flow_refresh() from public, anon, authenticated;

-- The newest upload day's YES stocks, until 10:00 AM New York of the next trading day. grp: 'mag' (MAG 7+) or 'large'
-- ($10 and up). hits / days = how often earlier YES days of the same group reached +2% above the next open.
create or replace function public.jr_call_flow(p_now timestamptz default now())
returns table(symbol text, grp text, calls numeric, puts numeric, close numeric, chg numeric, dollars numeric, d date,
  valid_until timestamptz, hits integer, days integer)
language sql stable security definer set search_path = public as $fn$
  with v as (
    select s.flow_date d, ((select g::date from generate_series(s.flow_date + 1, s.flow_date + 10, interval '1 day') g
      where sp_is_trading_day(g::date) order by g limit 1) + time '10:00') at time zone 'America/New_York' until
    from call_flow_state s),
  y as (
    select c.*, case when c.symbol in (select m.symbol from sp_compare m where m.list = 'mag7') then 'mag' when c.px >= 10 then 'large' end grp
    from call_flow_yes c),
  past as (
    select y.grp, count(*) filter (where y.hit)::integer hits, count(*)::integer days from y, v where y.hit is not null and y.d < v.d group by y.grp)
  select y.symbol, y.grp, y.calls, y.puts, y.px, y.chg, y.dollars, y.d, v.until, coalesce(past.hits, 0), coalesce(past.days, 0)
  from v join y on y.d = v.d left join past on past.grp = y.grp
  where sp_is_admin() and y.grp is not null and p_now < v.until
  order by y.calls desc, y.symbol
$fn$;
revoke all on function public.jr_call_flow(timestamptz) from public, anon;
grant execute on function public.jr_call_flow(timestamptz) to authenticated, service_role;

select cron.schedule('call-flow-refresh', '*/2 * * * *', $job$select public.call_flow_refresh()$job$);
select public.call_flow_refresh();
