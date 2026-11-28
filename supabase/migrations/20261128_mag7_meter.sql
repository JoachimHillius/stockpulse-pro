-- STEP 101 (SOURCE COPY — already applied to the live database; do not run).
-- MAG 7+ list (14) + the Telegram strength meter (MAG 7+ from 9:30, penny runners) with volume, + the 🔎 Scan MAG 7+ / Large caps live RPC.

insert into public.sp_compare(symbol, list) select s, 'mag7' from unnest(array['AVGO','TSM','ANT']) s
  where not exists (select 1 from public.sp_compare c where c.symbol = s and c.list = 'mag7');
-- Watchlist page: the 14 go in a "MAG 7+" group (pinned on top by the app)
insert into public.sector_override(symbol, sector, updated_at)
  select s, 'MAG 7+', now() from unnest(array['TSLA','META','MSFT','AMZN','AAPL','GOOGL','NVDA','MU','AMD','AVGO','SNDK','TSM','SPCX','ANT']) s
  on conflict (symbol) do update set sector = excluded.sector, updated_at = now();

create table if not exists public.meter_state (symbol text not null, d date not null, kind text not null, level int not null default 0,
  base_px numeric, lvl_px numeric, at timestamptz default now(), primary key (symbol, d, kind));
create table if not exists public.mag_steps (symbol text primary key, step numeric not null, n int, updated_at timestamptz default now());
alter table public.meter_state enable row level security;
alter table public.mag_steps enable row level security;

-- per-stock step: 5 squares = one of its top-5% up days of the last 12 months (high vs previous close); < 20 days of data → 2%
create or replace function public.mag_steps_refresh() returns int language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  insert into mag_steps(symbol, step, n, updated_at)
  select c.symbol, coalesce(case when count(x.up) >= 20 then round((percentile_cont(0.95) within group (order by x.up))::numeric / 5, 2) end, 2.0), count(x.up), now()
  from (select distinct symbol from sp_compare where list = 'mag7') c
  left join lateral (select (high / pc - 1) * 100 up from (select high, lag(close) over (order by trading_date) pc from price_history p
       where p.symbol = c.symbol and p.trading_date > current_date - 380) z where pc > 0 and high / pc < 1.6) x on true
  group by c.symbol
  on conflict (symbol) do update set step = excluded.step, n = excluded.n, updated_at = now();
  get diagnostics n = row_count; return n;
end $$;

create or replace function public.sp_meter_sq(p_n int, p_strong boolean, p_up boolean) returns text language sql immutable as $$
  select case when p_n >= 6 then '🌟🌟🌟🌟🌟' else repeat(case when p_up then case when p_strong then '🟩' else '🟨' end
                                                      else case when p_strong then '🟥' else '🟧' end end, greatest(p_n, 0)) end $$;

-- share of a normal day's volume done by this time (ET): 9:30 0% · 10:00 17% · 10:30 27% · … · 15:30 87% · 16:00 100% (linear in between)
create or replace function public.sp_vol_frac(p_t timestamptz) returns numeric language plpgsql immutable as $$
declare m numeric := extract(hour from p_t at time zone 'America/New_York') * 60 + extract(minute from p_t at time zone 'America/New_York');
  f numeric[] := array[0, .17, .27, .35, .42, .48, .53, .58, .63, .68, .73, .79, .87, 1.0]; i int; w numeric;
begin
  if m <= 570 then return 0.01; end if;
  if m >= 960 then return 1.0; end if;
  i := floor((m - 570) / 30)::int + 1; w := ((m - 570) - (i - 1) * 30) / 30.0;
  return greatest(0.01, f[i] + (f[i + 1] - f[i]) * w);
end $$;

create or replace function public.sp_avgvol20(p_sym text) returns numeric language sql stable security definer set search_path to 'public' as $$
  select avg(volume) from (select volume from price_history where symbol = p_sym and trading_date < (now() at time zone 'America/New_York')::date order by trading_date desc limit 20) z $$;

-- odds of one more square (evaluation 11/28: MAG 7+ 12 months by volume band; penny runners 11/23–27)
create or replace function public.sp_meter_odds(p_kind text, p_level int, p_vol numeric) returns int language sql immutable as $$
  select case when p_kind = 'mag' then
    (array[[49,72,82],[40,65,82],[35,55,79],[32,45,78],[32,45,78]])[least(greatest(abs(p_level),1),5)][case when p_vol < 1 then 1 when p_vol < 1.5 then 2 else 3 end]
  else (array[[38,64,70],[37,64,86],[7,12,58],[70,70,70],[43,43,43]])[least(greatest(p_level,1),5)][case when p_vol < 3 then 1 when p_vol < 10 then 2 else 3 end] end $$;

create or replace function public.meter_check() returns int language plpgsql security definer set search_path to 'public' as $$
declare
  v_today date := (now() at time zone 'America/New_York')::date; v_m int := extract(hour from now() at time zone 'America/New_York') * 60 + extract(minute from now() at time zone 'America/New_York');
  r record; st record; raw numeric; lvl int; n int := 0; v_key text; v_q int; pace numeric; strong boolean; txt text; nxt numeric[] := array[1.05, 1.10, 1.20, 1.30, 1.50];
begin
  -- ── MAG 7+ (regular session, 9:30–4:00) ─────────────────────────────────────────────
  if v_m >= 570 and v_m < 960 then
    for r in select l.symbol, l.price px, l.change_pct pct, l.volume vol, coalesce(s.step, 2.0) step, sp_avgvol20(l.symbol) av
             from price_live l left join mag_steps s on s.symbol = l.symbol
             where l.symbol in (select symbol from sp_compare where list = 'mag7') and coalesce(l.market_state, '') not in ('PRE', 'PREPRE', 'CLOSED')
               and l.updated_at > now() - interval '10 minutes' and l.price > 0 and l.change_pct is not null
               and not exists (select 1 from tg_mute m where m.symbol = l.symbol) loop
      select * into st from meter_state where symbol = r.symbol and d = v_today and kind = 'mag';
      raw := r.pct / r.step; lvl := least(greatest(trunc(raw)::int, -6), 6);
      if st.symbol is not null and abs(lvl) < abs(st.level) and sign(lvl) = sign(st.level) and abs(raw) > abs(st.level) - 0.3 then lvl := st.level; end if;   -- no flapping at the line
      if st.symbol is null and lvl = 0 then insert into meter_state(symbol, d, kind, level, base_px, lvl_px) values (r.symbol, v_today, 'mag', 0, r.px, r.px); continue; end if;
      if st.symbol is not null and lvl = st.level then continue; end if;
      pace := case when r.av > 0 then r.vol / (r.av * greatest(sp_vol_frac(now()), 0.05)) end; strong := coalesce(pace, 0) >= 1;
      insert into meter_state(symbol, d, kind, level, base_px, lvl_px, at) values (r.symbol, v_today, 'mag', lvl, r.px, r.px, now())
        on conflict (symbol, d, kind) do update set level = excluded.level, lvl_px = excluded.lvl_px, at = now();
      if lvl = 0 then
        txt := '⬜ <b>' || r.symbol || '</b> back near the previous close · ' || case when r.pct >= 0 then '+' else '' end || round(r.pct, 1) || '% · ' || sp_px(r.px);
      else
        txt := sp_meter_sq(abs(lvl), strong, lvl > 0) || ' <b>' || r.symbol || ' ' || case when r.pct >= 0 then '+' else '' end || round(r.pct, 1) || '%</b> · ' || sp_px(r.px)
          || case when st.symbol is not null and abs(lvl) < abs(st.level) then ' ⬇️' else '' end
          || E'\nMAG 7+ · 1 square = ' || r.step || '% · volume pace ' || coalesce(round(pace, 1)::text || '×', '?')
          || case when abs(lvl) >= 6 then ' · beyond its top-5% day' else ' → <b>' || sp_meter_odds('mag', abs(lvl), coalesce(pace, 0)) || '%</b> go one square further' || case when lvl < 0 then ' (down)' else '' end end;
      end if;
      insert into telegram_outbox(text, parse_mode) values (txt || E'\nSTOP ' || r.symbol || ' to mute', 'HTML'); n := n + 1;
    end loop;
  end if;
  -- ── penny runners: ladder from the first runner alert of the day ───────────────────
  for r in select a.symbol, a.px base, a.at a_at, t.px, t.vol, sp_avgvol20(a.symbol) av
           from (select distinct on (symbol) symbol, px, at from runner_alerts where d = v_today order by symbol, at) a
           join lateral (select px, vol from runner_ticks k where k.symbol = a.symbol and k.at > now() - interval '8 minutes' order by k.at desc limit 1) t on true
           where not exists (select 1 from tg_mute m where m.symbol = a.symbol)
             and a.symbol not in (select symbol from sp_compare where list = 'mag7') loop
    select * into st from meter_state where symbol = r.symbol and d = v_today and kind = 'run';
    if st.symbol is null then insert into meter_state(symbol, d, kind, level, base_px, lvl_px) values (r.symbol, v_today, 'run', 1, r.base, r.base); continue; end if;
    lvl := 1; for i in 1 .. 5 loop if r.px >= r.base * nxt[i] then lvl := i + 1; end if; end loop;
    if lvl > st.level then null;
    elsif lvl < st.level and r.px < st.lvl_px * 0.90 then lvl := st.level - 1;
    else continue; end if;
    pace := case when r.av > 0 then r.vol / r.av end; strong := coalesce(pace, 0) >= 10;
    update meter_state set level = lvl, lvl_px = r.px, at = now() where symbol = r.symbol and d = v_today and kind = 'run';
    txt := sp_meter_sq(lvl, strong, true) || ' <b>' || r.symbol || '</b> ' || sp_px(r.px) || ' · ' || case when r.px >= r.base then '+' else '' end || round((r.px / r.base - 1) * 100) || '% from the '
      || to_char(r.a_at at time zone 'America/New_York', 'FMHH12:MI AM') || ' runner alert (' || sp_px(r.base) || ')' || case when lvl < st.level then ' ⬇️ pulling back' else '' end
      || E'\nVolume ' || coalesce(round(pace)::text || '× its 20-day average', '?')
      || case when lvl >= 6 then ' · above +50% — rare (3% of runners)' else ' → <b>' || sp_meter_odds('run', lvl, coalesce(pace, 0)) || '%</b> reach the next square (+' || round((nxt[least(lvl, 5)] - 1) * 100) || '%)' end
      || E'\nSTOP ' || r.symbol || ' to mute';
    insert into telegram_outbox(text, parse_mode) values (txt, 'HTML'); n := n + 1;
  end loop;
  if n > 0 then   -- flush the outbox (same pattern as runner_check; the key is read from an existing function, never stored here)
    select count(*) into v_q from telegram_outbox where sent_at is null and status is null;
    v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
    for i in 1 .. greatest(1, ceil(v_q / 25.0)::int) loop
      perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/telegram-outbox',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key), body := '{}'::jsonb, timeout_milliseconds := 30000);
    end loop;
  end if;
  return n;
end $$;
revoke all on function public.meter_check() from public, anon, authenticated;
revoke all on function public.mag_steps_refresh() from public, anon, authenticated;

create or replace function public.sp_mag_list() returns table(symbol text, step numeric, level int, at timestamptz)
language sql stable security definer set search_path to 'public' as $$
  select c.symbol, s.step, m.level, m.at from (select distinct symbol from sp_compare where list = 'mag7') c
  left join mag_steps s on s.symbol = c.symbol
  left join meter_state m on m.symbol = c.symbol and m.kind = 'mag' and m.d = (now() at time zone 'America/New_York')::date $$;
revoke all on function public.sp_mag_list() from public, anon;
grant execute on function public.sp_mag_list() to authenticated;

-- runner alerts: start the meter (re-alerts show the current level); green with 10×+ volume vs the 20-day average, yellow below
do $$ declare d text := pg_get_functiondef('public.runner_check()'::regprocedure);
  a text := $q$select case when tier = '15' then E'🟩🟩🟩🟩🟩\n<b>🔥🔥 RUNNER ' else E'🟨🟨🟨🟨🟨\n<b>🔥 RUNNER ' end$q$;
begin
  if position(a in d) = 0 then raise exception 'runner_check anchor not found'; end if;
  d := replace(d, a, $q$select sp_meter_sq(coalesce((select ms.level from meter_state ms where ms.symbol = r.symbol and ms.d = v_today and ms.kind = 'run'), 1), coalesce(r.vol / nullif(sp_avgvol20(r.symbol), 0), 0) >= 10, true) || case when tier = '15' then E'\n<b>🔥🔥 RUNNER ' else E'\n<b>🔥 RUNNER ' end$q$);
  execute d;
end $$;

-- 🔎 Scan → Large caps live / MAG 7+ live: price_live (every 5 min) with volume pace vs the 20-day average
create or replace function public.jr_big_live_scan(p_list text default 'large', p_n int default 20, p_min_px numeric default 10, p_max_px numeric default null,
  p_chg_mode text default 'both', p_chg numeric default 2, p_min_dollars numeric default 5000000)
returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, level int, step numeric, odds int, runner int, d date)
language sql stable security definer set search_path to 'public' as $$
  with t as (select (now() at time zone 'America/New_York')::date d, sp_vol_frac(now()) f),
  m as (select distinct c.symbol from sp_compare c where c.list = 'mag7'),
  lv as (
    select l.symbol, case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_price is not null then l.ext_price else l.price end px,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_change_pct is not null then l.ext_change_pct else l.change_pct end pct,
      l.volume::numeric v, l.market_state
    from price_live l
    where l.updated_at > now() - interval '30 minutes' and l.price > 0
      and case when p_list = 'mag' then l.symbol in (select symbol from m)
          else l.price >= coalesce(p_min_px, 10) and l.price <= coalesce(p_max_px, 1e9) and l.volume * l.price >= coalesce(p_min_dollars, 0)
           and case coalesce(p_chg_mode, 'any') when 'up' then l.change_pct >= coalesce(p_chg, 0) when 'down' then l.change_pct <= -coalesce(p_chg, 0)
                when 'both' then abs(l.change_pct) >= coalesce(p_chg, 0) else true end end),
  x as (select lv.*, sp_avgvol20(lv.symbol) av, s.step st, ms.level lvl,
          (select count(*)::int from runner_alerts a, t where a.symbol = lv.symbol and a.d = t.d) ra from lv
        left join mag_steps s on s.symbol = lv.symbol
        left join meter_state ms on ms.symbol = lv.symbol and ms.kind = 'mag' and ms.d = (select d from t)),
  y as (select x.*, case when x.market_state in ('PRE','PREPRE','CLOSED') then null when x.av > 0 then x.v / (x.av * (select f from t)) end pace from x)
  select y.symbol, y.px, round(y.pct, 1), y.v, round(y.pace, 1), round(y.px * y.v),
    round(case when p_list = 'mag' then coalesce(abs(y.pct) / nullif(y.st, 0), 0) * 10 + least(coalesce(y.pace, 0), 5) * 4
               else least(abs(coalesce(y.pct, 0)), 30) * 2 + least(coalesce(y.pace, 0), 10) * 4 + least(y.ra, 3) * 8 end, 1),
    case y.market_state when 'PRE' then 'pre-market' when 'REGULAR' then 'regular' when 'POST' then 'after-hours' when 'POSTPOST' then 'after-hours' else lower(y.market_state) end,
    coalesce(y.lvl, case when y.st > 0 then least(greatest(trunc(y.pct / y.st)::int, -6), 6) end), y.st,
    case when y.st > 0 and abs(coalesce(y.lvl, trunc(y.pct / y.st)::int)) between 1 and 5 then sp_meter_odds('mag', abs(coalesce(y.lvl, trunc(y.pct / y.st)::int)), coalesce(y.pace, 0)) end,
    y.ra, (select d from t)
  from y order by 7 desc nulls last limit greatest(1, least(p_n, 100)) $$;
revoke all on function public.jr_big_live_scan(text, int, numeric, numeric, text, numeric, numeric) from public, anon;
grant execute on function public.jr_big_live_scan(text, int, numeric, numeric, text, numeric, numeric) to authenticated;

-- cron (UTC): meter every 5 min, 1 min after price-scan / runner-check (MAG part only 9:30–4:00 ET); steps refreshed each weekday morning
select cron.schedule('meter-check-a', '4-59/5 8-23 * * 1-5', 'select public.meter_check()');
select cron.schedule('mag-steps-daily', '15 12 * * 1-5', 'select public.mag_steps_refresh()');
