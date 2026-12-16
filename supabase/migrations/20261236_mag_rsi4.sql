-- MAG 7+ RSI 4D: a fast RSI, the day-status ("3rd down day"), a score from the MAG 7+ history, and a Telegram alert after the close.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor.
--
--  * rsi_series_n(sym, n, days)   Wilder RSI of any period, same method and rounding as rsi_series (which stays as it is: RSI 14).
--  * mag_rsi_days(sym, from, live_px, live_d)   one row per day: RSI 4, RSI 14, down-streak and the signal of that day. The last row can be today's live price.
--      DIP    = RSI(4) crosses under 15 on a down close, after at least 2 down closes in a row.
--      BOUNCE = the first up close after at least 2 down closes in a row.
--      There is no sell signal: a high RSI had no edge on MAG 7+.
--  * mag_rsi_stats                the score lookup: per signal x down-day bucket (2, 3, 4, 5 = 5 or more), from MAG 7+ closes since 2024-01-01.
--                                 Rebuilt every night by mag_rsi_stats_refresh() (cron, UTC).
--  * mag_rsi_today()              one row per MAG 7+ stock for the page: RSI 4D, RSI 14, streak, status, signal, score, stats line.
--  * mag_rsi_alert()              Telegram once after the close, once per stock per day (mag_rsi_sent). Cron runs at 16:25 New York (both UTC hours, the
--                                 New York time is checked inside) and again later the same evening as a retry; a stock already sent is skipped.

-- ── RSI of any period ────────────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.rsi_series_n(p_sym text, p_n integer, p_days integer default 400)
returns table(d date, c numeric, rsi numeric)
language plpgsql stable as $function$
-- Wilder RSI(p_n) on daily closes from price_history (the same steps as rsi_series, which is the p_n = 14 case).
declare r record; prev numeric; ag numeric := 0; al numeric := 0; n int := 0; g numeric; l numeric;
begin
  if p_n is null or p_n < 2 then raise exception 'the RSI period must be 2 or more'; end if;
  for r in select trading_date, close from price_history where symbol = p_sym and trading_date >= current_date - p_days order by trading_date loop
    if prev is not null then
      g := greatest(r.close - prev, 0); l := greatest(prev - r.close, 0); n := n + 1;
      if n <= p_n then ag := ag + g / p_n; al := al + l / p_n; else ag := (ag * (p_n - 1) + g) / p_n; al := (al * (p_n - 1) + l) / p_n; end if;
      d := r.trading_date; c := r.close;
      rsi := case when n < p_n then null when al = 0 then 100 else round(100 - 100 / (1 + ag / al), 1) end;
      return next;
    end if;
    prev := r.close;
  end loop;
end $function$;
revoke all on function public.rsi_series_n(text, integer, integer) from public, anon;
grant execute on function public.rsi_series_n(text, integer, integer) to authenticated, service_role;

-- 1st, 2nd, 3rd, 4th ... 11th, 12th, 13th, 21st
create or replace function public.mag_ord(p_n integer) returns text language sql immutable as $$
  select p_n || case when p_n % 100 between 11 and 13 then 'th' else case p_n % 10 when 1 then 'st' when 2 then 'nd' when 3 then 'rd' else 'th' end end $$;

-- ── one row per day with the RSIs, the streak and the signal ─────────────────────────────────────────────────────────────────────
create or replace function public.mag_rsi_days(p_sym text, p_from date, p_live numeric default null, p_live_d date default null)
returns table(d date, c numeric, h numeric, rsi4 numeric, rsi14 numeric, down_streak integer, prev_down integer, signal text, bucket integer, is_live boolean)
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  r record; prev numeric; n int := 0; g numeric; l numeric; streak int := 0; pstreak int;
  ag4 numeric := 0; al4 numeric := 0; ag14 numeric := 0; al14 numeric := 0; r4 numeric; r4_prev numeric; r14 numeric;
begin
  for r in select x.td, x.cl, x.hi, x.lv from (
             select trading_date td, close cl, high hi, false lv from price_history where symbol = p_sym and trading_date >= p_from and close > 0
             union all
             select p_live_d, p_live, p_live, true where p_live is not null and p_live_d is not null
               and p_live_d > coalesce((select max(trading_date) from price_history where symbol = p_sym), date '1900-01-01')
           ) x order by x.td loop
    if prev is not null then
      g := greatest(r.cl - prev, 0); l := greatest(prev - r.cl, 0); n := n + 1;
      if n <= 4 then ag4 := ag4 + g / 4; al4 := al4 + l / 4; else ag4 := (ag4 * 3 + g) / 4; al4 := (al4 * 3 + l) / 4; end if;
      if n <= 14 then ag14 := ag14 + g / 14; al14 := al14 + l / 14; else ag14 := (ag14 * 13 + g) / 14; al14 := (al14 * 13 + l) / 14; end if;
      r4_prev := r4;
      r4 := case when n < 4 then null when al4 = 0 then 100 else 100 - 100 / (1 + ag4 / al4) end;
      r14 := case when n < 14 then null when al14 = 0 then 100 else 100 - 100 / (1 + ag14 / al14) end;
      pstreak := streak;
      streak := case when r.cl < prev then streak + 1 else 0 end;   -- an unchanged close ends a streak, it is neither down nor up
      d := r.td; c := r.cl; h := r.hi; rsi4 := round(r4, 1); rsi14 := round(r14, 1); down_streak := streak; prev_down := pstreak; is_live := r.lv;
      signal := case when r.cl < prev and streak >= 2 and r4 < 15 and r4_prev >= 15 then 'dip'
                     when r.cl > prev and pstreak >= 2 then 'bounce' end;
      bucket := case signal when 'dip' then least(streak, 5) when 'bounce' then least(pstreak, 5) end;
      return next;
    end if;
    prev := r.cl;
  end loop;
end $function$;
revoke all on function public.mag_rsi_days(text, date, numeric, date) from public, anon, authenticated;
grant execute on function public.mag_rsi_days(text, date, numeric, date) to service_role;

-- ── the score lookup ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.mag_rsi_stats (
  kind text not null check (kind in ('dip', 'bounce')),
  bucket integer not null check (bucket between 2 and 5),          -- the down days in a row; 5 = 5 or more
  cases integer not null,
  pct_next_close_up numeric,                                       -- the next day closes above the signal day's close
  pct_next_above numeric,                                          -- the next day trades above the signal day's close (its high is above it)
  pct_up1_in2d numeric,                                            -- the best high of the next 2 days is at least +1% above the signal close
  avg_next_high numeric,                                           -- average of the next day's best high vs the signal close, in %
  avg_5d numeric,                                                  -- average close 5 days later vs the signal close, in %
  updated_at timestamptz not null default now(),
  primary key (kind, bucket)
);
alter table public.mag_rsi_stats enable row level security;
revoke all on public.mag_rsi_stats from public, anon, authenticated;
grant select on public.mag_rsi_stats to authenticated;
drop policy if exists signed_in_read on public.mag_rsi_stats;
create policy signed_in_read on public.mag_rsi_stats for select to authenticated using (true);
grant all on public.mag_rsi_stats to service_role;

create or replace function public.mag_rsi_stats_refresh() returns integer
language plpgsql security definer set search_path to 'public' as $function$
declare n int;
begin
  -- the history is read from 2023-09 so that the RSI is settled when the counting starts on 2024-01-01
  delete from mag_rsi_stats;
  insert into mag_rsi_stats(kind, bucket, cases, pct_next_close_up, pct_next_above, pct_up1_in2d, avg_next_high, avg_5d, updated_at)
  with z as (
    select x.d, x.c, x.signal, x.bucket,
           lead(x.c, 1) over w c1, lead(x.h, 1) over w h1, lead(x.h, 2) over w h2, lead(x.c, 5) over w c5
      from (select distinct symbol from sp_compare where list = 'mag7') s
      cross join lateral public.mag_rsi_days(s.symbol, date '2023-09-01') x
      window w as (partition by s.symbol order by x.d)),
  k as (select * from z where signal is not null and d >= date '2024-01-01' and c1 is not null)
  select signal, bucket, count(*),
         round(100.0 * avg((c1 > c)::int), 1), round(100.0 * avg((h1 > c)::int), 1), round(100.0 * avg((greatest(h1, h2) >= c * 1.01)::int), 1),
         round(avg((h1 / c - 1) * 100), 1), round(avg((c5 / c - 1) * 100), 1), now()
  from k group by signal, bucket;
  get diagnostics n = row_count;
  return n;
end $function$;
revoke all on function public.mag_rsi_stats_refresh() from public, anon, authenticated;
grant execute on function public.mag_rsi_stats_refresh() to service_role;

-- ── what the page reads ──────────────────────────────────────────────────────────────────────────────────────────────────────────
-- The last close is today's live price while the session runs (and after it, until the daily history has the day), else the last daily close.
create or replace function public.mag_rsi_today(p_now timestamptz default now())
returns table(symbol text, rsi4 numeric, rsi14 numeric, down_streak integer, status text, signal text, score_pct numeric, stats_line text,
  last_d date, live boolean, bucket integer, prev_down integer)
language sql stable security definer set search_path to 'public' as $function$
  select m.symbol, x.rsi4, x.rsi14, x.down_streak,
    case when x.down_streak >= 2 then public.mag_ord(x.down_streak) || ' down day'
         when x.signal = 'bounce' then '1st up day after ' || x.prev_down || ' down days' else '—' end,
    x.signal,
    case x.signal when 'dip' then st.pct_next_close_up when 'bounce' then st.pct_next_above end,
    case x.signal
      when 'dip' then 'next day closes higher ' || round(st.pct_next_close_up) || '% · best high avg ' || case when st.avg_next_high >= 0 then '+' else '' end || st.avg_next_high
        || '% · ' || case when st.avg_5d >= 0 then '+' else '' end || st.avg_5d || '% after 5 days · ' || st.cases || ' cases'
      when 'bounce' then 'next day trades above that close ' || round(st.pct_next_above) || '% · +1% within 2 days ' || round(st.pct_up1_in2d)
        || '% · a 2nd up close only ' || round(st.pct_next_close_up) || '% · ' || st.cases || ' cases' end,
    x.d, coalesce(x.is_live, false), x.bucket, x.prev_down
  from (select distinct symbol from sp_compare where list = 'mag7') m
  left join lateral (select p.price px, p.quote_date qd from price_live p
                      where p.symbol = m.symbol and p.quote_date = (p_now at time zone 'America/New_York')::date and p.price > 0
                        and p.market_state in ('REGULAR', 'POST', 'POSTPOST') and p.updated_at > p_now - interval '45 minutes') lv on true
  cross join lateral (select * from public.mag_rsi_days(m.symbol, (p_now at time zone 'America/New_York')::date - 420, lv.px, lv.qd) q order by q.d desc limit 1) x
  left join public.mag_rsi_stats st on st.kind = x.signal and st.bucket = x.bucket
  order by m.symbol
$function$;
revoke all on function public.mag_rsi_today(timestamptz) from public, anon;
grant execute on function public.mag_rsi_today(timestamptz) to authenticated, service_role;

-- ── Telegram, once per stock per day, after the close ────────────────────────────────────────────────────────────────────────────
create table if not exists public.mag_rsi_sent (symbol text not null, d date not null, signal text not null, sent_at timestamptz not null default now(), primary key (symbol, d));
alter table public.mag_rsi_sent enable row level security;
revoke all on public.mag_rsi_sent from public, anon, authenticated;
grant all on public.mag_rsi_sent to service_role;

create or replace function public.mag_rsi_alert(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_ny timestamp := p_now at time zone 'America/New_York'; v_today date := (p_now at time zone 'America/New_York')::date;
  r record; st record; n int := 0; got int; txt text; v_def text; v_key text; v_url text; v_q int;
begin
  -- Monday–Friday, 16:25 New York or later; a holiday has no quote or history row for today, so nothing is sent
  if extract(isodow from v_ny) > 5 or extract(hour from v_ny) * 60 + extract(minute from v_ny) < 985 then return 0; end if;
  for r in select t.* from public.mag_rsi_today(p_now) t
           where t.signal is not null and t.last_d = v_today
             and not exists (select 1 from mag_rsi_sent s where s.symbol = t.symbol and s.d = v_today)
             and not exists (select 1 from tg_mute mu where mu.symbol = t.symbol) loop
    insert into mag_rsi_sent(symbol, d, signal) values (r.symbol, v_today, r.signal) on conflict do nothing;
    get diagnostics got = row_count;
    if got = 0 then continue; end if;
    select * into st from mag_rsi_stats k where k.kind = r.signal and k.bucket = r.bucket;
    if r.signal = 'dip' then
      txt := '🟢 <b>MAG 7+ DIP — ' || r.symbol || '</b> · RSI 4D ' || round(r.rsi4) || ' after ' || r.down_streak || ' down days'
        || case when st.kind is not null then ' · next day up ' || round(st.pct_next_close_up) || '% · best high avg ' || case when st.avg_next_high >= 0 then '+' else '' end || st.avg_next_high || '%' else '' end;
    else
      txt := '🔵 <b>MAG 7+ BOUNCE — ' || r.symbol || '</b> · 1st up day after ' || r.prev_down || ' down days'
        || case when st.kind is not null then ' · trades higher tomorrow ' || round(st.pct_next_above) || '% · +1% within 2 days ' || round(st.pct_up1_in2d) || '%' else '' end
        || ' · sell into strength day 2–3';
    end if;
    insert into telegram_outbox(text, parse_mode) values (txt || E'\nSTOP ' || r.symbol || ' to mute', 'HTML');
    n := n + 1;
  end loop;
  if n > 0 then   -- send the outbox now (the key and the address are read from an existing server function, never written here)
    v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
    v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
    v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
    if v_key is not null and v_url is not null then
      select count(*) into v_q from telegram_outbox where sent_at is null and status is null;
      for i in 1 .. greatest(1, ceil(v_q / 25.0)::int) loop
        perform net.http_post(url := v_url || '/functions/v1/telegram-outbox',
          headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key), body := '{}'::jsonb, timeout_milliseconds := 30000);
      end loop;
    end if;
  end if;
  return n;
end $function$;
revoke all on function public.mag_rsi_alert(timestamptz) from public, anon, authenticated;
grant execute on function public.mag_rsi_alert(timestamptz) to service_role;

-- ── crons (UTC) ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('mag-rsi-stats', 'mag-rsi-alert', 'mag-rsi-alert-retry');
  perform cron.schedule('mag-rsi-stats', '30 2 * * *', 'select public.mag_rsi_stats_refresh()');
  perform cron.schedule('mag-rsi-alert', '25 20,21 * * 1-5', 'select public.mag_rsi_alert()');         -- 16:25 New York in summer (20:25) and in winter (21:25); the other hour is too early or a repeat
  perform cron.schedule('mag-rsi-alert-retry', '15 21,22 * * 1-5', 'select public.mag_rsi_alert()');   -- a later try the same evening, in case the close had not arrived yet
end $$;

-- fill the score table now, so the page has numbers before the first night
select public.mag_rsi_stats_refresh();
