-- "Breakout setup" messages for Telegram. NOT applied to the real database until Joachim runs it.
-- A stock that ran hard on one day (run day), then went quiet near its high, is a SETUP. Checked on daily bars (price_history) after the close.
--   A  8:05 PM ET   ⭐⭐⭐ SETUP        the evening the rule matches (once per setup)
--   B  live, regular hours   ⭐⭐⭐ VOLUME UP   (once per setup and day)          -- sent by fast-scan
--   C  live, 4 AM-8 PM       ⭐⭐⭐ GET READY   price within 12% of the top (once) -- sent by fast-scan
--   D  live, 4 AM-8 PM       ⭐⭐⭐ BREAKOUT    price above the top (once)         -- sent by fast-scan
-- Each setup also gets a CHECKLIST of 5 boxes (previous runner, small float, strong sector, similar stocks ran, news) and a RED FLAG (share sale / offering in the last 30 days).
-- The boxes are worked out in SQL when the setup is found and refreshed every evening; every box is saved with its value and date (breakout_boxes) so we can test later which boxes work.
-- The red flag comes from the official SEC EDGAR files, read by fast-scan (mode breakout_flags) at 8:01 PM ET, a few calls with an identifying User-Agent. If EDGAR does not answer it says "not checked", never "none".
-- ALSO in this file (section 9): the same-day pattern "jump, sideways, breakout" (SETUP TODAY / BREAKOUT TODAY) with its price memory.
-- A setup stays active for 5 trading days and ends early only when the price falls below 65% of the top.
-- Active setups are kept on fast_watch (through alarm_needed_symbols, which fast_promote() already protects), so fast-scan prices them every minute.
-- Nothing here calls any outside service. Muted tickers (tg_mute) get nothing. Every message is claimed in breakout_sent first, so a job that runs twice sends nothing twice.

-- 1) tables: row level security on, no access for anon or any signed-in user (only the server functions below)
create table if not exists public.breakout_setups (
  id bigint generated always as identity primary key,
  symbol text not null check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  run_day date not null,
  detected_d date not null,
  top numeric not null,
  top_day date not null,
  base_low numeric not null,
  run_close numeric not null,
  run_pct numeric not null,
  close_px numeric not null,
  vol_pct_top numeric,
  needs_pct numeric not null,
  near boolean not null,
  status text not null default 'active' check (status in ('active', 'ended', 'expired')),
  ended_at timestamptz,
  ended_why text,
  created_at timestamptz not null default now(),
  unique (symbol, run_day)
);
create index if not exists breakout_setups_active on public.breakout_setups (status, symbol);

create table if not exists public.breakout_sent (
  setup_id bigint not null references public.breakout_setups(id) on delete cascade,
  kind text not null check (kind in ('A', 'B', 'C', 'D')),
  d date not null,
  px numeric,
  at timestamptz not null default now(),
  primary key (setup_id, kind, d)
);
-- A, C and D go out once per setup; B once per setup and day
create unique index if not exists breakout_sent_once on public.breakout_sent (setup_id, kind) where kind <> 'B';

alter table public.breakout_setups enable row level security;
alter table public.breakout_sent enable row level security;
revoke all on public.breakout_setups from public, anon, authenticated;
revoke all on public.breakout_sent from public, anon, authenticated;

-- the red flag per stock (latest check). state: flag = a share sale / offering / warrants / reverse split in the last 30 days, none = looked and found nothing, not checked = the source did not answer
create table if not exists public.breakout_flags (
  symbol text primary key check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  checked_at timestamptz not null default now(),
  state text not null check (state in ('flag', 'none', 'not checked')),
  kind text check (kind in ('sold', 'offering', 'warrants', 'reverse split')),
  event_date date,
  shares numeric,
  px numeric,
  form text,
  source text
);
-- every box, with its value and date, for every setup and evening
create table if not exists public.breakout_boxes (
  setup_id bigint not null references public.breakout_setups(id) on delete cascade,
  d date not null,
  prev_n int, prev_ok boolean not null default false,
  float_shares numeric, float_at date, float_outdated boolean not null default false, float_ok boolean not null default false,
  sector text, industry text, sector_chg numeric, sector_rank int, sector_ok boolean not null default false,
  sim jsonb, sim_ok boolean not null default false,
  news_state text not null default 'not checked' check (news_state in ('found', 'none', 'not checked')),
  news_head text, news_at timestamptz, news_ok boolean not null default false,
  boxes int not null default 0,
  flag_state text not null default 'not checked' check (flag_state in ('flag', 'none', 'not checked')),
  flag_text text, flag_date date, flag_px numeric,
  checked_at timestamptz not null default now(),
  primary key (setup_id, d)
);
alter table public.breakout_flags enable row level security;
alter table public.breakout_boxes enable row level security;
revoke all on public.breakout_flags from public, anon, authenticated;
revoke all on public.breakout_boxes from public, anon, authenticated;

-- 2) the rule, on daily bars, for the evening of p_d. Returns the stocks that match that evening.
create or replace function public.breakout_detect(p_d date)
returns table(symbol text, run_day date, top numeric, top_day date, base_low numeric, run_close numeric, run_pct numeric, close_px numeric,
              vol_today bigint, vol_top bigint, vol_run bigint, days_since int)
language sql stable security definer set search_path = public as $fn$
  with h as (
    select ph.symbol, ph.trading_date d, ph.high, ph.low, ph.close, ph.volume,
           lag(ph.close) over (partition by ph.symbol order by ph.trading_date) prev_close,
           avg(ph.volume) over (partition by ph.symbol order by ph.trading_date rows between 20 preceding and 1 preceding) avg20,
           count(ph.volume) over (partition by ph.symbol order by ph.trading_date rows between 20 preceding and 1 preceding) n20,
           -- days after this one (newest = 0) and the stock's last day: worked out once here, not by a scan of this list for every candidate
           (row_number() over (partition by ph.symbol order by ph.trading_date desc) - 1)::int n_after,
           max(ph.trading_date) over (partition by ph.symbol) last_d
    from public.price_history ph
    where ph.trading_date between p_d - 70 and p_d and ph.close > 0 and ph.high > 0 and ph.low > 0
  ),
  -- 1. run day: close +40% to +1100% vs the previous close, volume >= 5x the 20-day average, close x volume >= $5M, close $0.30-$20
  runs as (
    select * from h
    where prev_close > 0 and close / prev_close - 1 between 0.40 and 11 and n20 >= 10 and volume >= 5 * avg20
      and close * volume >= 5000000 and close between 0.30 and 20
      -- ignore an unadjusted reverse split: the price jumps by a whole number (2x to 50x, within 3%) on a flat day (range 12% or less)
      and not (round(close / prev_close) between 2 and 50 and abs(close / prev_close / round(close / prev_close) - 1) <= 0.03 and (high - low) / close <= 0.12)
  ),
  -- 2. a newer run day starts the count again: only the latest run day counts; days 3 to 10 after it
  lastrun as (select distinct on (r.symbol) r.* from runs r order by r.symbol, r.d desc),
  cand as (
    select r.symbol, r.d run_day, r.close run_close, r.volume run_vol, (r.close / r.prev_close - 1) * 100 run_pct,
           r.n_after n
    from lastrun r
    where r.last_d = p_d
  ),
  since as (
    select c.symbol, c.run_day, c.run_close, c.run_vol, c.run_pct, c.n, x.d, x.high, x.low, x.close, x.volume
    from cand c join h x on x.symbol = c.symbol and x.d >= c.run_day
    where c.n between 3 and 10
  ),
  -- 3. top = highest high since the run day (the first day it happened)
  tops as (select distinct on (s.symbol) s.symbol, s.d top_day, s.high top, s.volume top_vol from since s order by s.symbol, s.high desc, s.d asc),
  agg as (
    select s.symbol, s.run_day, s.run_close, s.run_vol, s.run_pct, s.n, t.top, t.top_day, t.top_vol,
      -- 5. lowest low since the top day; if the run day is the top, start one day later
      min(s.low) filter (where s.d >= t.top_day and (t.top_day <> s.run_day or s.d > s.run_day)) base_low,
      -- 7. average daily range from the run day to yesterday
      avg((s.high - s.low) / s.close) filter (where s.d < p_d) avg_range,
      max(s.high) filter (where s.d = p_d) t_high, max(s.low) filter (where s.d = p_d) t_low,
      max(s.close) filter (where s.d = p_d) t_close, max(s.volume) filter (where s.d = p_d) t_vol
    from since s join tops t using (symbol)
    group by s.symbol, s.run_day, s.run_close, s.run_vol, s.run_pct, s.n, t.top, t.top_day, t.top_vol
  )
  select a.symbol, a.run_day, a.top, a.top_day, a.base_low, a.run_close, a.run_pct, a.t_close, a.t_vol, a.top_vol, a.run_vol, a.n
  from agg a
  where a.t_high < a.top                                   -- 3. today's high is below the top
    and a.t_close >= 0.70 * a.top                          -- 4. close at least 70% of the top ...
    and a.t_close >= a.run_close                           --    ... and at or above the run day's close
    and a.base_low >= 0.65 * a.top                         -- 5. the base never fell below 65% of the top
    and a.t_vol <= 0.40 * a.top_vol and a.t_vol <= 0.10 * a.run_vol     -- 6. quiet volume
    and (a.t_high - a.t_low) / a.t_close <= 0.75 * a.avg_range            -- 7. a tight day
$fn$;
revoke all on function public.breakout_detect(date) from public, anon, authenticated;
grant execute on function public.breakout_detect(date) to service_role;

-- 3) active setups keep their stock on fast_watch: the one place that decides what alarm pins exist now also lists them
create or replace function public.alarm_needed_symbols() returns setof text
language sql stable security definer set search_path = public as $fn$
  select distinct s.symbol
  from public.alarm_rules r
  cross join lateral unnest(case when r.type = 5 and r.symbols is null
                                 then (select coalesce(array_agg(c.symbol), '{}') from public.sp_compare c where c.list = 'mag7')
                                 else r.symbols end) as s(symbol)
  where r.active and (r.to_telegram or r.to_computer or r.to_phone)   -- PHONE
  union
  select b.symbol from public.breakout_setups b where b.status = 'active'   -- BREAKOUT SETUP
$fn$;

-- 4) the evening job: close out old setups, find new ones, pin them
create or replace function public.breakout_scan(p_d date default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare v_d date := coalesce(p_d, (now() at time zone 'America/New_York')::date); v_new int; v_exp int; v_end int;
begin
  -- 5 trading days after the evening it was found
  update public.breakout_setups s set status = 'expired', ended_at = now(), ended_why = '5 trading days'
  where s.status = 'active' and s.detected_d < v_d
    and (select count(*) from public.price_history p where p.symbol = s.symbol and p.trading_date > s.detected_d and p.trading_date <= v_d) >= 5;
  get diagnostics v_exp = row_count;
  -- ends early only when the price falls below 65% of the top (a dip under the base low does not end it)
  update public.breakout_setups s set status = 'ended', ended_at = now(), ended_why = 'below 65% of the top'
  where s.status = 'active' and s.detected_d < v_d
    and exists (select 1 from public.price_history p where p.symbol = s.symbol and p.trading_date > s.detected_d and p.trading_date <= v_d and p.low < 0.65 * s.top);
  get diagnostics v_end = row_count;
  insert into public.breakout_setups (symbol, run_day, detected_d, top, top_day, base_low, run_close, run_pct, close_px, vol_pct_top, needs_pct, near)
  select d.symbol, d.run_day, v_d, d.top, d.top_day, d.base_low, d.run_close, d.run_pct, d.close_px,
         case when d.vol_top > 0 then d.vol_today::numeric / d.vol_top * 100 end,
         (d.top / d.close_px - 1) * 100, (d.top / d.close_px - 1) <= 0.12
  from public.breakout_detect(v_d) d
  where d.symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'
  on conflict (symbol, run_day) do nothing;
  get diagnostics v_new = row_count;
  perform public.alarm_pin_sync();
  return jsonb_build_object('d', v_d, 'new', v_new, 'expired', v_exp, 'ended', v_end, 'active', (select count(*) from public.breakout_setups where status = 'active'));
end $fn$;
revoke all on function public.breakout_scan(date) from public, anon, authenticated;
grant execute on function public.breakout_scan(date) to service_role;

-- 5) the checklist
create or replace function public.breakout_px(p numeric) returns text language sql immutable as $fn$
  select '$' || case when p < 1 then to_char(p, 'FM990.0000') else to_char(p, 'FM999990.00') end
$fn$;
-- sectors with 60+ stocks ranked by the MIDDLE stock's 5-day change (a few big movers do not decide it)
create or replace function public.breakout_sector_rank(p_d date)
returns table(sector text, med numeric, n int, rnk int)
language sql stable security definer set search_path = public as $fn$
  with dts as (select distinct trading_date d from public.price_history where trading_date between p_d - 14 and p_d order by 1 desc limit 6),
  d_now as (select max(d) d from dts), d_then as (select min(d) d from dts),
  chg as (
    select m.sector, (a.close / b.close - 1) * 100 pct
    from public.market_symbols m
    join public.price_history a on a.symbol = m.symbol and a.trading_date = (select d from d_now)
    join public.price_history b on b.symbol = m.symbol and b.trading_date = (select d from d_then)
    where m.sector is not null and a.close > 0 and b.close > 0
  ),
  per as (select c.sector, percentile_cont(0.5) within group (order by c.pct)::numeric med, count(*)::int n from chg c group by c.sector)
  select p.sector, p.med, p.n, (rank() over (order by p.med desc))::int from per p where (select count(*) from public.market_symbols x where x.sector = p.sector) >= 60
$fn$;

-- a small price as written in a sale: $0.135 (not $0.1350)
create or replace function public.breakout_sale_px(p numeric) returns text language sql immutable as $fn$
  select '$' || case when p < 1 then regexp_replace(to_char(p, 'FM990.0000'), '0{1,2}$', '') else to_char(p, 'FM999990.00') end
$fn$;

-- the red flag text for one stock, from the saved EDGAR check (fresh = checked within the last 12 hours)
create or replace function public.breakout_flag_text(p_symbol text)
returns table(state text, txt text, ev date, px numeric, sold boolean)
language sql stable security definer set search_path = public as $fn$
  with f as (select * from public.breakout_flags where symbol = p_symbol and checked_at > now() - interval '12 hours'),
  dil as (   -- second source: the dilution check (SEC filings), used only if EDGAR did not answer
    select (i->>'d')::date d, i->>'form' form from public.sp_dilution x, jsonb_array_elements(coalesce(x.items, '[]'::jsonb)) i
    where x.symbol = p_symbol and x.checked_at > now() - interval '3 days' and i->>'kind' = 'high' and (i->>'d')::date >= (now() at time zone 'America/New_York')::date - 30
    order by (i->>'d')::date desc limit 1)
  select case when f.state = 'flag' then 'flag' when f.state = 'none' then 'none' when dil.d is not null then 'flag' else 'not checked' end,
         case when f.state = 'flag' then
                case f.kind when 'sold' then 'New shares sold ' || to_char(f.event_date, 'MM/DD') || coalesce(' at ' || public.breakout_sale_px(f.px), '')
                            when 'reverse split' then 'Reverse split ' || to_char(f.event_date, 'MM/DD')
                            when 'warrants' then 'Warrants ' || to_char(f.event_date, 'MM/DD') || coalesce(' at ' || public.breakout_sale_px(f.px), '')
                            else 'Share offering ' || to_char(f.event_date, 'MM/DD') || coalesce(' at ' || public.breakout_sale_px(f.px), '') end
              when f.state = 'none' then 'No share sale or offering found in 30 days'
              when dil.d is not null then 'Offering filing ' || to_char(dil.d, 'MM/DD') || ' (' || dil.form || ')'
              else 'Share sale check: not checked' end,
         case when f.state = 'flag' then f.event_date else dil.d end, case when f.state = 'flag' then f.px end,
         coalesce(f.state = 'flag' and f.kind = 'sold', false)
  from (select 1) o left join f on true left join dil on true
$fn$;


-- the five boxes and the red flag for one stock (no saving): used for the evening setups (breakout_boxes_one) and for the same-day pattern (intraday_boxes)
create or replace function public.breakout_boxes_calc(p_symbol text, p_run_day date, p_d date)
returns public.breakout_boxes language plpgsql security definer set search_path = public as $fn$
declare s public.breakout_setups; b public.breakout_boxes; v_prev int; v_float numeric; v_fat date; v_out boolean := false; v_sector text; v_ind text; v_chg numeric; v_rank int;
  v_sim jsonb; v_news text; v_nat timestamptz; v_nstate text; v_fs text; v_ft text; v_fd date; v_fp numeric; v_sold boolean; v_fresh boolean;
  v_ok1 boolean; v_ok2 boolean; v_ok3 boolean; v_ok4 boolean; v_ok5 boolean;
begin
  s.symbol := p_symbol; s.run_day := p_run_day;
  -- 1. previous runner: big days (high at least 1.3x the open) in the year before the run day
  select count(*)::int into v_prev from public.price_history
  where symbol = s.symbol and trading_date >= s.run_day - 365 and trading_date < s.run_day and open > 0 and high >= 1.3 * open;
  -- 5. red flag first: it decides "float outdated"
  select f.state, f.txt, f.ev, f.px, f.sold into v_fs, v_ft, v_fd, v_fp, v_sold from public.breakout_flag_text(s.symbol) f;
  -- 2. float
  select f.float_shares, (f.updated_at at time zone 'America/New_York')::date into v_float, v_fat from public.symbol_float f where f.symbol = s.symbol and f.float_shares > 0;
  v_out := v_float is not null and coalesce(v_sold, false) and v_fd is not null and v_fd > v_fat;   -- shares were issued after the float date
  -- 3. sector
  select m.sector, m.industry into v_sector, v_ind from public.market_symbols m where m.symbol = s.symbol;
  select r.med, r.rnk into v_chg, v_rank from public.breakout_sector_rank(p_d) r where r.sector = v_sector;
  -- 4. similar stocks: same industry, another ticker, +25% in one day within the last 7 days
  select coalesce(jsonb_agg(jsonb_build_object('s', x.symbol, 'p', round(x.pct)) order by x.pct desc), '[]'::jsonb) into v_sim from (
    select h.symbol, max((h.close / h.pc - 1) * 100) pct from (
      select p.symbol, p.trading_date, p.close, lag(p.close) over (partition by p.symbol order by p.trading_date) pc
      from public.price_history p join public.market_symbols m2 on m2.symbol = p.symbol
      where m2.industry = v_ind and v_ind is not null and p.symbol <> s.symbol and p.trading_date between p_d - 14 and p_d) h
    where h.trading_date > p_d - 7 and h.pc > 0 and h.close / h.pc - 1 >= 0.25 group by h.symbol order by 2 desc limit 3) x;   -- one line per ticker (its biggest day)
  -- 6. news: company news in the last 5 days, not "stocks moving today" lists. If the news feed is not current, say "not checked".
  select n.headline, n.published_at into v_news, v_nat from public.market_news n
  where s.symbol = any(n.tickers) and cardinality(n.tickers) <= 5 and n.published_at >= (p_d::timestamp at time zone 'America/New_York') - interval '5 days' and n.published_at < ((p_d + 1)::timestamp at time zone 'America/New_York')
    and n.headline !~* '(stocks? (moving|making|to watch|hitting)|most active|top (gainers|losers)|movers|pre-?market|after-?hours|mid-?day|biggest|shares are trading|why is .* stock)'
  order by n.published_at desc limit 1;
  v_fresh := exists (select 1 from public.market_news where published_at > (p_d::timestamp at time zone 'America/New_York') - interval '2 days');
  v_nstate := case when v_news is not null then 'found' when v_fresh then 'none' else 'not checked' end;
  v_ok1 := coalesce(v_prev, 0) >= 4;
  v_ok2 := v_float is not null and v_float < 5000000;
  v_ok3 := v_rank is not null and v_rank <= 3;
  v_ok4 := jsonb_array_length(v_sim) >= 1;
  v_ok5 := v_nstate = 'found';
  b.d := p_d; b.prev_n := v_prev; b.prev_ok := v_ok1; b.float_shares := v_float; b.float_at := v_fat; b.float_outdated := v_out; b.float_ok := v_ok2;
  b.sector := v_sector; b.industry := v_ind; b.sector_chg := v_chg; b.sector_rank := v_rank; b.sector_ok := v_ok3; b.sim := v_sim; b.sim_ok := v_ok4;
  b.news_state := v_nstate; b.news_head := left(v_news, 120); b.news_at := v_nat; b.news_ok := v_ok5; b.boxes := v_ok1::int + v_ok2::int + v_ok3::int + v_ok4::int + v_ok5::int;
  b.flag_state := v_fs; b.flag_text := v_ft; b.flag_date := v_fd; b.flag_px := v_fp; b.checked_at := now();
  return b;
end $fn$;

-- work out and SAVE the five boxes and the red flag for one setup and evening
create or replace function public.breakout_boxes_one(p_id bigint, p_d date)
returns void language plpgsql security definer set search_path = public as $fn$
declare s public.breakout_setups; b public.breakout_boxes;
begin
  select * into s from public.breakout_setups where id = p_id;
  if not found then return; end if;
  b := public.breakout_boxes_calc(s.symbol, s.run_day, p_d);
  insert into public.breakout_boxes (setup_id, d, prev_n, prev_ok, float_shares, float_at, float_outdated, float_ok, sector, industry, sector_chg, sector_rank, sector_ok,
                                     sim, sim_ok, news_state, news_head, news_at, news_ok, boxes, flag_state, flag_text, flag_date, flag_px)
  values (p_id, p_d, b.prev_n, b.prev_ok, b.float_shares, b.float_at, b.float_outdated, b.float_ok, b.sector, b.industry, b.sector_chg, b.sector_rank, b.sector_ok,
          b.sim, b.sim_ok, b.news_state, b.news_head, b.news_at, b.news_ok, b.boxes, b.flag_state, b.flag_text, b.flag_date, b.flag_px)
  on conflict (setup_id, d) do update set prev_n = excluded.prev_n, prev_ok = excluded.prev_ok, float_shares = excluded.float_shares, float_at = excluded.float_at,
    float_outdated = excluded.float_outdated, float_ok = excluded.float_ok, sector = excluded.sector, industry = excluded.industry, sector_chg = excluded.sector_chg,
    sector_rank = excluded.sector_rank, sector_ok = excluded.sector_ok, sim = excluded.sim, sim_ok = excluded.sim_ok, news_state = excluded.news_state,
    news_head = excluded.news_head, news_at = excluded.news_at, news_ok = excluded.news_ok, boxes = excluded.boxes, flag_state = excluded.flag_state,
    flag_text = excluded.flag_text, flag_date = excluded.flag_date, flag_px = excluded.flag_px, checked_at = now();
end $fn$;


-- every active setup, for the evening p_d
create or replace function public.breakout_boxes_refresh(p_d date)
returns int language plpgsql security definer set search_path = public as $fn$
declare r record; v_n int := 0;
begin
  for r in select id from public.breakout_setups where status = 'active' order by id loop
    begin perform public.breakout_boxes_one(r.id, p_d); v_n := v_n + 1;
    exception when others then raise warning 'breakout boxes % failed: %', r.id, sqlerrm; end;   -- one bad stock never blocks the others
  end loop;
  return v_n;
end $fn$;

-- who the EDGAR check should look at at 8:01 PM: the active setups and the stocks that match tonight
create or replace function public.breakout_candidates(p_d date default null)
returns table(symbol text)
language sql stable security definer set search_path = public as $fn$
  select b.symbol from public.breakout_setups b where b.status = 'active'
  union
  select d.symbol from public.breakout_detect(coalesce(p_d, (now() at time zone 'America/New_York')::date)) d where d.symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'
$fn$;
create or replace function public.breakout_flag_save(p_symbol text, p_state text, p_kind text default null, p_event date default null, p_shares numeric default null,
                                                     p_px numeric default null, p_form text default null, p_source text default null)
returns void language sql security definer set search_path = public as $fn$
  insert into public.breakout_flags (symbol, checked_at, state, kind, event_date, shares, px, form, source)
  values (p_symbol, now(), p_state, p_kind, p_event, p_shares, p_px, p_form, left(p_source, 200))
  on conflict (symbol) do update set checked_at = now(), state = excluded.state, kind = excluded.kind, event_date = excluded.event_date, shares = excluded.shares,
    px = excluded.px, form = excluded.form, source = excluded.source
$fn$;

-- message A
create or replace function public.breakout_box_line(p_ok boolean, p_txt text) returns text language sql immutable as $fn$
  select case when p_ok then '✅ ' else '⬜ ' end || p_txt
$fn$;
create or replace function public.breakout_text_a(s public.breakout_setups, b public.breakout_boxes) returns text language sql stable as $fn$
  select '⭐⭐⭐ SETUP ' || s.symbol || ' · ' || public.breakout_px(s.close_px) || ' · breakout above ' || public.breakout_px(s.top) || E'\n'
      || 'Ran +' || round(s.run_pct) || '% on ' || to_char(s.run_day, 'MM/DD') || ', now quiet: volume '
      || coalesce(round(s.vol_pct_top)::text || '% of the top day', 'n/a') || E'\n'
      || 'Base ' || public.breakout_px(s.base_low) || '-' || public.breakout_px(s.top) || ' · needs +' || round(s.needs_pct) || '% to break out' || E'\n'
      || case when b.setup_id is null then 'Boxes: n/a' else
           'Boxes: ' || b.boxes || ' of 5' || E'\n'
        || public.breakout_box_line(b.prev_ok, 'Previous runner: ' || coalesce(b.prev_n, 0) || ' big ' || case when b.prev_n = 1 then 'day' else 'days' end || ' in a year') || E'\n'
        || public.breakout_box_line(b.float_ok, case when b.float_shares is null then 'Float n/a' else 'Float ' || to_char(b.float_shares / 1e6, 'FM990.0') || 'M' end
                                                 || case when b.float_outdated then ' (outdated)' else '' end) || E'\n'
        || public.breakout_box_line(b.sector_ok, case when b.sector_chg is null then 'Sector ' || coalesce(b.sector, 'n/a') || ' (not ranked)'
                                                      else 'Sector ' || b.sector || ' ' || to_char(b.sector_chg, 'FMS990.0') || '% in 5 days' end) || E'\n'
        || public.breakout_box_line(b.sim_ok, case when b.sim_ok then 'Similar ran: ' || (select string_agg(e->>'s' || ' +' || (e->>'p') || '%', ', ') from jsonb_array_elements(b.sim) e)
                                                   else 'Similar ran: none' end) || E'\n'
        || public.breakout_box_line(b.news_ok, case b.news_state when 'found' then 'News: ' || b.news_head when 'none' then 'News: none found' else 'News: not checked' end)
        || case when b.flag_state = 'flag' then E'\n🚩 ' || b.flag_text when b.flag_state = 'none' then E'\n' || b.flag_text else E'\n🚩 Share sale check: not checked' end
         end || E'\n'
      || 'History: ' || case when s.near then '60% broke out within 3 days, 33% fell 10%+' else '26% broke out within 3 days, 59% fell 10%+' end || E'\n'
      || 'STOP ' || s.symbol || ' to mute'
$fn$;

create or replace function public.breakout_queue_a(p_at timestamptz default now())
returns int language plpgsql security definer set search_path = public as $fn$
declare v_et timestamp := p_at at time zone 'America/New_York'; v_d date := (p_at at time zone 'America/New_York')::date; v_n int := 0; v_got int; r public.breakout_setups; b public.breakout_boxes;
begin
  if extract(isodow from v_d) > 5 or v_et::time < time '20:05' then return 0; end if;   -- trading days, 8:05 PM ET or later (the job runs at 00:05 and 01:05 UTC so it holds in summer and winter time)
  if (select count(*) from public.price_history where trading_date = v_d) < 500 then return 0; end if;   -- a holiday, or today's bars are not in yet
  perform public.breakout_scan(v_d);
  perform public.breakout_boxes_refresh(v_d);   -- every active setup: the boxes are saved with tonight's date
  for r in select * from public.breakout_setups s
           where s.status = 'active' and s.detected_d = v_d
             and not exists (select 1 from public.tg_mute m where m.symbol = s.symbol)
           order by s.symbol
  loop
    insert into public.breakout_sent (setup_id, kind, d, px) values (r.id, 'A', v_d, r.close_px) on conflict do nothing;   -- claimed first: a second run finds it taken
    get diagnostics v_got = row_count;
    if v_got = 1 then
      select * into b from public.breakout_boxes x where x.setup_id = r.id and x.d = v_d;
      insert into public.telegram_outbox (text) values (public.breakout_text_a(r, b)); v_n := v_n + 1;
    end if;
  end loop;
  if v_n > 0 then perform public.sp_tg_flush(); end if;
  return v_n;
end $fn$;
revoke all on function public.breakout_queue_a(timestamptz) from public, anon, authenticated;
grant execute on function public.breakout_queue_a(timestamptz) to service_role;
revoke all on function public.breakout_sector_rank(date), public.breakout_flag_text(text), public.breakout_boxes_one(bigint, date), public.breakout_boxes_refresh(date),
  public.breakout_candidates(date), public.breakout_flag_save(text, text, text, date, numeric, numeric, text, text) from public, anon, authenticated;
grant execute on function public.breakout_sector_rank(date), public.breakout_flag_text(text), public.breakout_boxes_one(bigint, date), public.breakout_boxes_refresh(date),
  public.breakout_candidates(date), public.breakout_flag_save(text, text, text, date, numeric, numeric, text, text) to service_role;

-- The helpers below were left open (public could call them with the public key); breakout_boxes_calc is security definer and reads private tables.
revoke all on function public.breakout_boxes_calc(text, date, date), public.breakout_text_a(public.breakout_setups, public.breakout_boxes),
  public.breakout_box_line(boolean, text), public.breakout_px(numeric), public.breakout_sale_px(numeric) from public, anon, authenticated;
grant execute on function public.breakout_boxes_calc(text, date, date), public.breakout_text_a(public.breakout_setups, public.breakout_boxes),
  public.breakout_box_line(boolean, text), public.breakout_px(numeric), public.breakout_sale_px(numeric) to service_role;

-- 6) what fast-scan needs every minute: the active setups of stocks that are not muted, and which messages already went out
drop function if exists public.breakout_live();
create or replace function public.breakout_live()
returns table(id bigint, symbol text, top numeric, base_low numeric, detected_d date, run_day date, c_done boolean, d_done boolean, b_today boolean, boxes int, flag boolean, flag_text text)
language sql stable security definer set search_path = public as $fn$
  select s.id, s.symbol, s.top, s.base_low, s.detected_d, s.run_day,
    exists (select 1 from public.breakout_sent x where x.setup_id = s.id and x.kind = 'C'),
    exists (select 1 from public.breakout_sent x where x.setup_id = s.id and x.kind = 'D'),
    exists (select 1 from public.breakout_sent x where x.setup_id = s.id and x.kind = 'B' and x.d = (now() at time zone 'America/New_York')::date),
    bx.boxes, coalesce(bx.flag_state = 'flag', false), bx.flag_text
  from public.breakout_setups s
  left join lateral (select y.boxes, y.flag_state, y.flag_text from public.breakout_boxes y where y.setup_id = s.id order by y.d desc limit 1) bx on true
  where s.status = 'active' and s.detected_d < (now() at time zone 'America/New_York')::date
    and not exists (select 1 from public.tg_mute m where m.symbol = s.symbol)
$fn$;
create or replace function public.breakout_claim(p_id bigint, p_kind text, p_px numeric default null)
returns boolean language plpgsql security definer set search_path = public as $fn$
declare v_got int;
begin
  if p_kind not in ('B', 'C', 'D') then return false; end if;
  insert into public.breakout_sent (setup_id, kind, d, px) values (p_id, p_kind, (now() at time zone 'America/New_York')::date, p_px) on conflict do nothing;
  get diagnostics v_got = row_count;
  return v_got = 1;
end $fn$;
create or replace function public.breakout_end(p_id bigint, p_why text default 'below 65% of the top')
returns void language sql security definer set search_path = public as $fn$
  update public.breakout_setups set status = 'ended', ended_at = now(), ended_why = left(p_why, 60) where id = p_id and status = 'active'
$fn$;
revoke all on function public.breakout_live() from public, anon, authenticated;
revoke all on function public.breakout_claim(bigint, text, numeric) from public, anon, authenticated;
revoke all on function public.breakout_end(bigint, text) from public, anon, authenticated;
grant execute on function public.breakout_live() to service_role;
grant execute on function public.breakout_claim(bigint, text, numeric) to service_role;
grant execute on function public.breakout_end(bigint, text) to service_role;

-- 7) the evening job (UTC; the function itself waits for 8:05 PM New York time)
select cron.schedule('breakout-setup-eve', '5 0,1 * * 2-6', 'select public.breakout_queue_a()');

-- 8) the red-flag check: fast-scan mode breakout_flags reads EDGAR for tonight's candidates at 8:01 PM ET (a few calls, identifying User-Agent). Address and key are read at run time, nothing is stored here.
create or replace function public.breakout_flags_kick() returns void
language plpgsql security definer set search_path to 'public' as $fn$
declare v_def text; v_key text; v_url text; v_et timestamp := now() at time zone 'America/New_York';
begin
  if extract(isodow from v_et) > 5 or v_et::time < time '20:01' or v_et::time > time '20:04' then return; end if;
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/fast-scan',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{"mode":"breakout_flags"}'::jsonb, timeout_milliseconds := 20000);
end $fn$;
revoke all on function public.breakout_flags_kick() from public, anon, authenticated;
grant execute on function public.breakout_flags_kick() to service_role;
select cron.schedule('breakout-flags-eve', '1 0,1 * * 2-6', 'select public.breakout_flags_kick()');

-- 9) SAME-DAY PATTERN "jump, sideways, breakout" (TKLF 12/18). The rules are in supabase/functions/_shared/intraday.ts (fast-scan runs them every minute).
--    Messages: ⭐⭐⭐ SETUP TODAY (sideways found) and ⭐⭐⭐ BREAKOUT TODAY, each once per stock and day. They REPLACE the normal A-B-C-D (abcd-scan) message for that stock.
--    Price memory: one price per minute, only for stocks on fast_watch that are up 20% or more today, kept 1 day. Nothing is fetched for it: fast-scan already has the prices.
create table if not exists public.intraday_px (
  symbol text not null check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  d date not null,
  at timestamptz not null,
  px numeric not null,
  day_low numeric,          -- the session low at that minute (the jump may start before the memory does)
  primary key (symbol, at)
);
create index if not exists intraday_px_day on public.intraday_px (d, symbol);
create table if not exists public.intraday_sent (
  symbol text not null check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  d date not null,
  kind text not null check (kind in ('S', 'B')),   -- S = setup, B = breakout
  px numeric,
  at timestamptz not null default now(),
  primary key (symbol, d, kind)
);
alter table public.intraday_px enable row level security;
alter table public.intraday_sent enable row level security;
revoke all on public.intraday_px from public, anon, authenticated;
revoke all on public.intraday_sent from public, anon, authenticated;

-- today's prices as 5-minute points (one row per stock: a JSON list), so a long day is still one short answer
create or replace function public.intraday_series(p_symbols text[])
returns table(symbol text, pts jsonb) language sql stable security definer set search_path = public as $fn$
  select x.symbol, jsonb_agg(jsonb_build_object('t', x.b, 'hi', x.hi, 'lo', x.lo, 'low0', x.dl) order by x.b)
  from (select p.symbol, floor(extract(epoch from p.at) / 300)::bigint * 300 b, max(p.px) hi, min(p.px) lo, min(p.day_low) dl
        from public.intraday_px p
        where p.d = (now() at time zone 'America/New_York')::date and p.symbol = any(p_symbols)
        group by 1, 2) x
  group by x.symbol
$fn$;

-- one message = one claim; muted tickers get nothing; a job that runs twice sends nothing twice
create or replace function public.intraday_claim(p_symbol text, p_kind text, p_px numeric default null)
returns boolean language plpgsql security definer set search_path = public as $fn$
declare v_got int;
begin
  if p_kind not in ('S', 'B') or p_symbol is null or p_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then return false; end if;
  if exists (select 1 from public.tg_mute m where m.symbol = p_symbol) then return false; end if;
  insert into public.intraday_sent (symbol, d, kind, px) values (p_symbol, (now() at time zone 'America/New_York')::date, p_kind, p_px) on conflict do nothing;
  get diagnostics v_got = row_count;
  return v_got = 1;
end $fn$;

-- abcd-scan asks this before it sends its own C / D message: a stock with a same-day pattern message today gets only the pattern message
create or replace function public.intraday_has(p_symbol text)
returns boolean language sql stable security definer set search_path = public as $fn$
  select exists (select 1 from public.intraday_sent s where s.symbol = p_symbol and s.d = (now() at time zone 'America/New_York')::date)
$fn$;

-- the five boxes and the red flag for the stock, as of today (the same rules as the evening setups; the run day is today)
create or replace function public.intraday_boxes(p_symbol text)
returns public.breakout_boxes language sql stable security definer set search_path = public as $fn$
  select * from public.breakout_boxes_calc(p_symbol, (now() at time zone 'America/New_York')::date, (now() at time zone 'America/New_York')::date)
$fn$;

-- the price memory lives 1 day
create or replace function public.intraday_clean() returns int
language plpgsql security definer set search_path = public as $fn$
declare v int;
begin
  delete from public.intraday_px where at < now() - interval '1 day';
  get diagnostics v = row_count;
  delete from public.intraday_sent where d < (now() at time zone 'America/New_York')::date - 30;
  return v;
end $fn$;

revoke all on function public.intraday_series(text[]), public.intraday_claim(text, text, numeric), public.intraday_has(text), public.intraday_boxes(text), public.intraday_clean() from public, anon, authenticated;
grant execute on function public.intraday_series(text[]), public.intraday_claim(text, text, numeric), public.intraday_has(text), public.intraday_boxes(text), public.intraday_clean() to service_role;
select cron.schedule('intraday-clean', '17 * * * *', 'select public.intraday_clean()');
