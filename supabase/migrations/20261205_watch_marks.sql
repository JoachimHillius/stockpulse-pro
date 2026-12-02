-- ALREADY APPLIED — do not run again.
-- STEP 301 — RECORD-ONLY: written, NOT applied. Read it, run it in the Supabase SQL editor, then tell me and I will mark it applied and run the tests.
-- Watch-out markers for the app: 🟠 50-50 · 📐 A-B-C-D · meter squares.
--  1) meter_state gets the volume colour (strong = volume pace at or above the alert's limit), set by meter_check and runner_check. Their Telegram messages do not change.
--  2) sp_watch_marks(p_days): ONE read-only security-definer RPC (signed-in users only) — the app cannot read fifty_alerts / abcd_setups / meter_state / runner_alerts
--     directly (RLS on, no policy), and this is the smallest way to let it see the marks, without opening any table.
-- No keys or tokens are in this file: meter_check / runner_check read the key at run time from an existing function, exactly as before (they also repeat the
-- project's own function URL, as they did).

-- ===== 1) the colour =====
alter table public.meter_state add column if not exists strong boolean;   -- true = 🟩/🟥 (strong volume), false = 🟨/🟧 (weak), null = not recorded yet

-- (applied live by patching the live definitions in place; this file matches them — incl. the first 'run' row insert, which now also sets strong)
-- meter_check: the only changes are  #variable_conflict use_variable  (the variable "strong" now shares its name with the new column), and "strong" in the
-- insert / update of the MAG branch and in the update of the penny-ladder branch.
CREATE OR REPLACE FUNCTION public.meter_check()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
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
      insert into meter_state(symbol, d, kind, level, base_px, lvl_px, at, strong) values (r.symbol, v_today, 'mag', lvl, r.px, r.px, now(), strong)
        on conflict (symbol, d, kind) do update set level = excluded.level, lvl_px = excluded.lvl_px, at = now(), strong = excluded.strong;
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
    if st.symbol is null then insert into meter_state(symbol, d, kind, level, base_px, lvl_px, strong) values (r.symbol, v_today, 'run', 1, r.base, r.base, coalesce(r.vol / nullif(r.av, 0), 0) >= 10); continue; end if;
    lvl := 1; for i in 1 .. 5 loop if r.px >= r.base * nxt[i] then lvl := i + 1; end if; end loop;
    if lvl > st.level then null;
    elsif lvl < st.level and r.px < st.lvl_px * 0.90 then lvl := st.level - 1;
    else continue; end if;
    pace := case when r.av > 0 then r.vol / r.av end; strong := coalesce(pace, 0) >= 10;
    update meter_state set level = lvl, lvl_px = r.px, at = now(), strong = strong where symbol = r.symbol and d = v_today and kind = 'run';
    txt := sp_meter_sq(lvl, strong, true) || ' <b>' || r.symbol || '</b> ' || sp_px(r.px) || ' · ' || case when r.px >= r.base then '+' else '' end || round((r.px / r.base - 1) * 100) || '% from the '
      || to_char(r.a_at at time zone 'America/New_York', 'FMHH12:MI AM') || ' runner alert (' || sp_px(r.base) || ')' || case when lvl < st.level then ' ⬇️ pulling back' else '' end
      || E'\nVolume ' || coalesce(round(pace)::text || '× its 20-day average', '?')
      || case when lvl >= 6 then ' · above +50% — rare (3% of runners)' else ' → <b>' || sp_meter_odds('run', lvl, coalesce(pace, 0)) || '%</b> reach the next square (+' || round((nxt[least(lvl, 5)] - 1) * 100) || '%)' end
      || E'\nSTOP ' || r.symbol || ' to mute';
    insert into telegram_outbox(text, parse_mode) values (txt, 'HTML'); n := n + 1;
  end loop;
  if n > 0 then
    select count(*) into v_q from telegram_outbox where sent_at is null and status is null;
    v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
    for i in 1 .. greatest(1, ceil(v_q / 25.0)::int) loop
      perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/telegram-outbox',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key), body := '{}'::jsonb, timeout_milliseconds := 30000);
    end loop;
  end if;
  return n;
end $function$;

-- runner_check: the only change is the extra UPDATE right after the runner message is queued (marked "STEP 301") — it records the colour the message used.
CREATE OR REPLACE FUNCTION public.runner_check()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := (now() at time zone 'America/New_York')::date;
  v_n int := 0; v_q int; v_key text;
begin
  insert into runner_ticks(symbol, at, px, pct, vol)
  select symbol, updated_at, px, pct, vol from (
    select l.symbol, l.updated_at,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_price is not null then l.ext_price else l.price end px,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_change_pct is not null then l.ext_change_pct else l.change_pct end pct,
      case when l.market_state = 'REGULAR' then l.volume
           else (select va.today_vol from vol_accum va where va.symbol = l.symbol and va.d = v_today and va.updated_at > now() - interval '10 minutes') end vol
    from (select symbol, price, change_pct, volume, market_state, ext_price, ext_change_pct, updated_at from market_live
          union all
          select symbol, price, change_pct, volume, market_state, ext_price, ext_change_pct, updated_at from price_live) l
    where l.updated_at > now() - interval '10 minutes') x
  where px between 0.10 and 20 and vol is not null
  on conflict do nothing;
  delete from runner_ticks where at < now() - interval '50 minutes';

  create temp table _r on commit drop as
  with last as (select distinct on (symbol) symbol, at, px, pct, vol from runner_ticks order by symbol, at desc),
  prev as (select distinct on (t.symbol) t.symbol, t.vol pvol from runner_ticks t join last l using (symbol) where t.at < l.at order by t.symbol, t.at desc),
  a15 as (select distinct on (t.symbol) t.symbol, t.px px15, t.vol vol15 from runner_ticks t join last l using (symbol)
          where t.at <= l.at - interval '14 minutes' order by t.symbol, t.at desc),
  a30 as (select distinct on (t.symbol) t.symbol, t.px px30, t.vol vol30 from runner_ticks t join last l using (symbol)
          where t.at <= l.at - interval '29 minutes' order by t.symbol, t.at desc)
  select l.*, p.pvol, a15.px15, a15.vol15, a30.px30, a30.vol30,
    case when l.vol - a15.vol15 >= 1000000 or (l.pct >= 30 and l.vol * l.px >= 1000000) then '15' when a30.vol30 is not null and l.vol - a30.vol30 >= 1000000 then '30' end tier
  from last l join prev p using (symbol) join a15 using (symbol) left join a30 using (symbol)
  where l.at > now() - interval '8 minutes'
    and l.pct >= 10 and l.vol > p.pvol and l.px > a15.px15 and (a30.px30 is null or l.px > a30.px30)
    and not exists (select 1 from tg_mute m where m.symbol = l.symbol)
    and not exists (select 1 from runner_ignore i where i.symbol = l.symbol and i.d = v_today);
  delete from _r where tier is null
    or exists (select 1 from runner_alerts a where a.symbol = _r.symbol and a.d = v_today and (a.tier = _r.tier or a.tier = '15') and _r.px < a.px * 1.10 and sp_sess(a.at) = sp_sess(now()));
  select count(*) into v_n from _r;
  if v_n > 0 then
    insert into runner_alerts(symbol, d, tier, px, pct, vol, vol_win, hi)
    select symbol, v_today, tier, px, pct, vol, vol - case when tier = '15' then vol15 else vol30 end, px from _r on conflict (symbol, d, tier) do update set px = excluded.px, pct = excluded.pct, vol = excluded.vol, vol_win = excluded.vol_win, at = now(), hi = greatest(runner_alerts.hi, excluded.px), down_sent = null;
    insert into telegram_outbox(text, reply_markup, parse_mode)
    select sp_meter_sq(coalesce((select ms.level from meter_state ms where ms.symbol = r.symbol and ms.d = v_today and ms.kind = 'run'), 1), coalesce(r.vol / nullif(sp_avgvol20(r.symbol), 0), 0) >= 10, true) || case when tier = '15' then E'\n<b>🔥🔥 RUNNER ' else E'\n<b>🔥 RUNNER ' end || r.symbol || ' · ' || sp_px(r.px) || ' · +' || round(r.pct)::text || '% today</b>'
           || case when tier = '15' then E'\n<blockquote>📊 ' else E'\n📊 ' end || sp_fvol(r.vol - case when tier = '15' then r.vol15 else r.vol30 end) || ' shares in the last ' || case when tier = '15' then '15' else '30' end || ' min · '
           || sp_fvol(r.vol) || ' today' || coalesce(' (10-day avg ' || sp_fvol(ml.avg_vol10) || ')', '')
           || E'\n' || sp_arrow(r.px, r.px15) || ' ' || sp_px(r.px15) || ' 15 min ago'
           || coalesce(' · ' || sp_arrow(r.px, r.px30) || ' ' || sp_px(r.px30) || ' 30 min ago', '')
           || case when tier = '15' then '</blockquote>' else E'\n' end || coalesce(sp_phase(r.symbol, r.px, r.vol) || E'\n', '') || coalesce(sp_float_line(r.symbol, r.vol) || E'\n', '') || case when exists (select 1 from user_watchlist w where w.symbol = r.symbol) then '⭐ On your Watchlist' else 'Not on your Watchlist' end || ' · STOP ' || r.symbol || ' to mute',
           jsonb_build_object('inline_keyboard', jsonb_build_array(case when exists (select 1 from user_watchlist w where w.symbol = r.symbol)
             then jsonb_build_array(jsonb_build_object('text', '✖ Ignore today', 'callback_data', 'rw:ign:' || r.symbol))
             else jsonb_build_array(
             jsonb_build_object('text', '➕ Add to Watchlist', 'callback_data', 'rw:add:' || r.symbol),
             jsonb_build_object('text', '✖ Ignore today', 'callback_data', 'rw:ign:' || r.symbol)) end)), 'HTML'
    from _r r left join market_live ml using (symbol)
    order by r.tier, r.pct desc;
    -- STEP 301: remember the colour of the squares in that message (same rule: volume at least 10× its 20-day average)
    update meter_state ms set strong = coalesce(r.vol / nullif(sp_avgvol20(r.symbol), 0), 0) >= 10
    from _r r where ms.symbol = r.symbol and ms.d = v_today and ms.kind = 'run';
  end if;

  update runner_alerts a set hi = greatest(coalesce(a.hi, a.px), t.px)
  from (select distinct on (symbol) symbol, px from runner_ticks where at > now() - interval '8 minutes' order by symbol, at desc) t
  where a.symbol = t.symbol and a.d = v_today;
  create temp table _dn on commit drop as
  with ra as (select symbol, max(hi) hi, min(at) first_at, bool_or(down_sent is not null) sent
              from runner_alerts where d = v_today group by symbol),
  last as (select distinct on (symbol) symbol, at, px, pct from runner_ticks where at > now() - interval '8 minutes' order by symbol, at desc),
  a15 as (select distinct on (t.symbol) t.symbol, t.px px15 from runner_ticks t join last l using (symbol) where t.at <= l.at - interval '14 minutes' order by t.symbol, t.at desc)
  select ra.*, l.px, l.pct, a15.px15 from ra join last l using (symbol) left join a15 using (symbol)
  where not ra.sent and ra.hi > 0 and l.px <= ra.hi * 0.90
    and not exists (select 1 from tg_mute m where m.symbol = ra.symbol);
  if exists (select 1 from _dn) then
    update runner_alerts a set down_sent = now() from _dn where a.symbol = _dn.symbol and a.d = v_today;
    insert into telegram_outbox(text, parse_mode)
    select E'🟧🟧🟧🟧🟧\n<b>⬇️ ' || symbol || ' FALLING · ' || sp_px(px) || ' · −' || round((1 - px / hi) * 100)::text || '% from its high ' || sp_px(hi) || '</b>'
           || E'\nRunner alert at ' || to_char(first_at at time zone 'America/New_York', 'FMHH12:MI AM') || ' · now '
           || case when pct >= 0 then '+' else '' end || round(pct)::text || '% today'
           || coalesce(E'\n' || sp_arrow(px, px15) || ' ' || sp_px(px15) || ' 15 min ago', '') || E'\nSTOP ' || symbol || ' to mute', 'HTML'
    from _dn;
    v_n := v_n + (select count(*) from _dn);
  end if;

  select count(*) into v_q from telegram_outbox where sent_at is null and status is null;
  if v_q > 0 then
    v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
    for i in 1 .. ceil(v_q / 25.0)::int loop
      perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/telegram-outbox',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key),
        body := '{}'::jsonb, timeout_milliseconds := 30000);
    end loop;
  end if;
  return v_n;
end $function$;

-- today's rows that already exist get their colour from the Telegram message that was sent (first square: 🟩/🟥 = strong, 🟨/🟧 = weak); only rows of today, only if a message is found
update public.meter_state ms set strong = left(m.text, 1) in ('🟩', '🟥')
from (select distinct on (ms2.symbol, ms2.kind) ms2.symbol, ms2.kind, o.text
      from public.meter_state ms2
      join public.telegram_outbox o on o.status = 'sent' and o.created_at >= (ms2.d::timestamp at time zone 'America/New_York')
        and o.text ~ ('^(🟩|🟨|🟧|🟥)+[[:space:]]*<b>(🔥+ RUNNER )?' || ms2.symbol || '[ <·]')
      where ms2.d = (now() at time zone 'America/New_York')::date and ms2.strong is null and ms2.level <> 0
      order by ms2.symbol, ms2.kind, o.id desc) m
where ms.symbol = m.symbol and ms.kind = m.kind and ms.d = (now() at time zone 'America/New_York')::date;

-- ===== 2) the read-only RPC for the app =====
-- One row per symbol with activity in the last p_days trading days (1–10, default 2) — 50-50 and A-B-C-D alerts; today only — meter and runner.
--  fifty_*  : the latest 50-50 alert (fifty_alerts; hi / lo = the candle's high / low, the watch level and the stop)
--  abcd_*   : the latest A-B-C-D setup that was alerted; stage 'C' = base forming (📐 sent), 'D' = breakout triggered (🚀 sent); a setup that broke its C low before D is left out
--  meter_*  : today's meter (kind 'run' = penny ladder, 'mag' = MAG 7+); a silent MAG 7+ row at level 0 is left out
--  runner_tier : '15' (🔥🔥) if either tier-15 alert fired today, else '30' (🔥)
create or replace function public.sp_watch_marks(p_days int default 2)
returns table(symbol text, fifty_d date, fifty_day_n int, fifty_hi numeric, fifty_lo numeric,
              abcd_tf int, abcd_stage text, abcd_c_low numeric, abcd_c_high numeric, abcd_at timestamptz,
              meter_level int, meter_strong boolean, meter_kind text, meter_at timestamptz, runner_tier text)
language sql stable security definer set search_path to 'public' as $$
  with today as (select (now() at time zone 'America/New_York')::date d),
  cut as (select min(x) c from (select t.d - g x from today t, generate_series(0, 20) g where sp_is_trading_day(t.d - g) order by 1 desc limit greatest(1, least(coalesce(p_days, 2), 10))) z),
  f as (select distinct on (a.symbol) a.symbol, a.d, a.day_n, a.hi, a.lo from fifty_alerts a where a.d >= (select c from cut) order by a.symbol, a.d desc, a.alerted_at desc),
  b as (select distinct on (s.symbol) s.symbol, s.tf, case when s.d_alerted_at is not null then 'D' else 'C' end stage, s.c_low, s.c_high, coalesce(s.d_alerted_at, s.c_alerted_at) at
        from abcd_setups s where s.d >= (select c from cut) and (s.c_alerted_at is not null or s.d_alerted_at is not null) and (s.failed is null or s.d_alerted_at is not null)
        order by s.symbol, coalesce(s.d_alerted_at, s.c_alerted_at) desc),
  m as (select distinct on (x.symbol) x.symbol, x.level, x.strong, x.kind, x.at from meter_state x where x.d = (select d from today) and not (x.kind = 'mag' and x.level = 0) order by x.symbol, x.at desc),
  r as (select ra.symbol, case when bool_or(ra.tier = '15') then '15' else '30' end tier from runner_alerts ra where ra.d = (select d from today) group by ra.symbol),
  u as (select symbol from f union select symbol from b union select symbol from m union select symbol from r)
  select u.symbol, f.d, f.day_n, f.hi, f.lo, b.tf::int, b.stage, b.c_low, b.c_high, b.at, m.level, m.strong, m.kind, m.at, r.tier
  from u left join f using (symbol) left join b using (symbol) left join m using (symbol) left join r using (symbol)
  order by u.symbol $$;
revoke all on function public.sp_watch_marks(int) from public, anon;
grant execute on function public.sp_watch_marks(int) to authenticated;
