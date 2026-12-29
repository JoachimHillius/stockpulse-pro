-- MAG 7+ 1-MINUTE CANDLES + THE "LAST 15 MINUTES BEFORE THE CLOSE" DOLLAR REPORT (STEP 311).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. Safe to run again.
--
-- bars_1m          1-minute candles (pre-market, regular and after-hours) of the MAG 7+ list (sp_compare list 'mag7', read by the collector each run).
--                  Filled by the edge function mag-1m-sync; kept 120 days (nightly trim).
-- mag_1m_kick()    starts the collector. Cron (UTC, both daylight and standard time; the New York gate inside keeps the right one):
--                    mag-1m-4pm  '10 20,21 * * 1-5'  -> weekdays 4:10 PM New York      mag-1m-8pm  '10 0,1 * * 2-6' -> weekdays 8:10 PM New York
--                  It finds the project address and key the same way bars_5m_kick does (from the existing trigger_price_sync_batch); nothing is stored here.
--                  Backfill by hand (the last 7 days, once):   select public.mag_1m_kick(7);
-- mag_close_spikes(p_days, p_from, p_to)          one row per New York minute + stock: how big the 1-minute moves were in the window (default 15:45-15:59)
-- mag_close_spikes_summary(p_days, p_from, p_to)  per minute: spikes of $1+ over all stocks and the top stock; per stock: spikes of $1 / $2 / $3 and the biggest minute
--   "days" = the last p_days FULL regular sessions that are in bars_1m, per stock. Weekends, holidays and early-close days are not counted: a day counts only
--   if the stock's volume in 15:45-15:59 is at least 40% of 15 mid-day minutes (10:00-12:59 average), which an after-hours "15:45" on a half day never reaches.
--   A "spike" = one stock, one day, one minute whose high minus low was at least $1 (or $2, $3). Move = |close - open| of the minute; range = high - low.
--   The report reads only (security invoker): signed-in users can read bars_1m, nobody can write it but the server.

create table if not exists public.bars_1m (
  symbol text not null, ts timestamptz not null,
  o numeric not null, h numeric not null, l numeric not null, c numeric not null, v bigint not null default 0,
  primary key (symbol, ts)
);
create index if not exists bars_1m_ts_idx on public.bars_1m (ts);
alter table public.bars_1m enable row level security;
revoke all on public.bars_1m from public, anon, authenticated;
grant select on public.bars_1m to authenticated;
grant all on public.bars_1m to service_role;
drop policy if exists bars_1m_read on public.bars_1m;
create policy bars_1m_read on public.bars_1m for select to authenticated using (true);

-- the full-session days of each stock, newest first (see the note above). p_days counts per stock.
create or replace function public.mag_close_rows(p_days integer, p_from time, p_to time)
returns table(symbol text, d date, minute text, o numeric, h numeric, l numeric, c numeric)
language sql stable set search_path = public as $fn$
  with b as (
    select x.symbol, x.o, x.h, x.l, x.c, x.v, x.ts at time zone 'America/New_York' lt
    from public.bars_1m x
    -- only the recent part of the table is read: a little more than p_days weeks back from the newest candle (not from today's clock)
    where x.ts >= (select max(m.ts) from public.bars_1m m) - (greatest(coalesce(p_days, 7), 1) * 2 + 7) * interval '1 day'
  ),
  ok_days as (
    select b.symbol, b.lt::date d from b
    where extract(isodow from b.lt) <= 5
    group by b.symbol, b.lt::date
    having coalesce(avg(b.v) filter (where b.lt::time >= time '10:00' and b.lt::time < time '13:00'), 0) > 0
       and coalesce(sum(b.v) filter (where b.lt::time >= time '15:45' and b.lt::time < time '16:00'), 0)
           >= 0.4 * 15 * avg(b.v) filter (where b.lt::time >= time '10:00' and b.lt::time < time '13:00')
  ),
  recent as (select o2.symbol, o2.d, row_number() over (partition by o2.symbol order by o2.d desc) rn from ok_days o2)
  select b.symbol, r.d, to_char(b.lt, 'HH24:MI'), b.o, b.h, b.l, b.c
  from b join recent r on r.symbol = b.symbol and r.d = b.lt::date and r.rn <= greatest(coalesce(p_days, 7), 1)
  where b.lt::time >= p_from and b.lt::time < p_to
$fn$;

create or replace function public.mag_close_spikes(p_days integer default 7, p_from time default '15:45', p_to time default '16:00')
returns table(minute text, symbol text, days integer, avg_move_usd numeric, max_move_usd numeric, avg_range_usd numeric, max_range_usd numeric,
              n_1 integer, n_2 integer, n_3 integer, up_days integer, down_days integer)
language sql stable set search_path = public as $fn$
  select r.minute, r.symbol, count(*)::int,
         round(avg(abs(r.c - r.o)), 4), round(max(abs(r.c - r.o)), 4), round(avg(r.h - r.l), 4), round(max(r.h - r.l), 4),
         (count(*) filter (where r.h - r.l >= 1))::int, (count(*) filter (where r.h - r.l >= 2))::int, (count(*) filter (where r.h - r.l >= 3))::int,
         (count(*) filter (where r.c > r.o))::int, (count(*) filter (where r.c < r.o))::int
  from public.mag_close_rows(p_days, p_from, p_to) r
  group by r.minute, r.symbol
  order by r.minute, r.symbol
$fn$;

-- kind 'minute': spikes of $1+ / $2+ / $3+ over all stocks in that minute, and the stock with the most $1+ days (top_symbol, top_spikes; none if no spike)
-- kind 'stock' : the same totals over the whole window, and its biggest single 1-minute range with the day and the minute
create or replace function public.mag_close_spikes_summary(p_days integer default 7, p_from time default '15:45', p_to time default '16:00')
returns table(kind text, minute text, symbol text, spikes_1 integer, spikes_2 integer, spikes_3 integer, top_symbol text, top_spikes integer,
              max_range_usd numeric, max_range_day date, max_range_minute text)
language sql stable set search_path = public as $fn$
  with r as (select * from public.mag_close_rows(p_days, p_from, p_to)),
  per as (
    select r.minute, r.symbol, (count(*) filter (where r.h - r.l >= 1))::int s1, (count(*) filter (where r.h - r.l >= 2))::int s2, (count(*) filter (where r.h - r.l >= 3))::int s3
    from r group by r.minute, r.symbol
  ),
  best as (select distinct on (r.symbol) r.symbol, r.h - r.l rng, r.d, r.minute from r order by r.symbol, r.h - r.l desc, r.d desc, r.minute)
  select 'minute'::text, p.minute, null::text, sum(p.s1)::int, sum(p.s2)::int, sum(p.s3)::int,
         case when max(p.s1) > 0 then (array_agg(p.symbol order by p.s1 desc, p.symbol))[1] end, nullif(max(p.s1), 0)::int,
         null::numeric, null::date, null::text
  from per p group by p.minute
  union all
  select 'stock', null, p.symbol, sum(p.s1)::int, sum(p.s2)::int, sum(p.s3)::int, null, null, round(b.rng, 4), b.d, b.minute
  from per p join best b on b.symbol = p.symbol group by p.symbol, b.rng, b.d, b.minute
  order by 1, 2, 3   -- the per-minute rows first, then the per-stock rows
$fn$;

-- the collector's trigger: weekdays 4:10 PM and 8:10 PM New York (the cron entries fire for both clock changes; the gate keeps the right one).
-- p_days given = a hand-started backfill: no time gate, range 7d.
create or replace function public.mag_1m_kick(p_days integer default null, p_now timestamptz default now()) returns void
language plpgsql security definer set search_path to 'public' as $fn$
declare v_et timestamp := p_now at time zone 'America/New_York'; v_def text; v_key text; v_url text;
begin
  if p_days is null and not (extract(isodow from v_et) <= 5 and extract(hour from v_et) in (16, 20) and extract(minute from v_et) between 10 and 25) then return; end if;
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/mag-1m-sync',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := jsonb_build_object('range', case when p_days is null then '1d' else '7d' end), timeout_milliseconds := 120000);
end $fn$;

-- nightly trim: 120 days
create or replace function public.mag_1m_trim() returns integer
language plpgsql security definer set search_path to 'public' as $fn$
declare n integer;
begin
  delete from public.bars_1m where ts < now() - interval '120 days';
  get diagnostics n = row_count;
  return n;
end $fn$;

revoke all on function public.mag_close_rows(integer, time, time), public.mag_close_spikes(integer, time, time), public.mag_close_spikes_summary(integer, time, time),
  public.mag_1m_kick(integer, timestamptz), public.mag_1m_trim() from public, anon;
grant execute on function public.mag_close_rows(integer, time, time), public.mag_close_spikes(integer, time, time), public.mag_close_spikes_summary(integer, time, time) to authenticated, service_role;
revoke execute on function public.mag_1m_kick(integer, timestamptz), public.mag_1m_trim() from authenticated;
grant execute on function public.mag_1m_kick(integer, timestamptz), public.mag_1m_trim() to service_role;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('mag-1m-4pm', 'mag-1m-8pm', 'mag-1m-trim');
  perform cron.schedule('mag-1m-4pm', '10 20,21 * * 1-5', 'select public.mag_1m_kick()');
  perform cron.schedule('mag-1m-8pm', '10 0,1 * * 2-6', 'select public.mag_1m_kick()');
  perform cron.schedule('mag-1m-trim', '25 7 * * *', 'select public.mag_1m_trim()');
end $$;

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────────
--    select jobname, schedule from cron.job where jobname like 'mag-1m%';                    -- three rows
--    after the backfill:  select symbol, count(*), min(ts), max(ts) from public.bars_1m group by 1 order by 1;   -- about 14 stocks, ~7 days
--    select * from public.mag_close_spikes_summary();
