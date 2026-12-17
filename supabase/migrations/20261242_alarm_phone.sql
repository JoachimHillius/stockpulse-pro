-- "Phone" per alarm (STEP 14 phase 2). An alarm with Phone ticked also rings on the user's registered phones (web push), with no browser open.
-- Apply AFTER the new send-push function is deployed and BEFORE the page that shows the Phone box goes live. Nothing changes for existing alarms:
-- to_phone starts off everywhere. alarm_eval() is the live function with three small changes (marked "-- PHONE"); everything else in it is untouched.
-- The push is sent by a database trigger on alarm_events, never by the page. The trigger cannot stop or slow alarm_eval(): the request is queued
-- (pg_net, asynchronous) and any error inside it is swallowed. The address and key are read at run time exactly as bars_15m_kick does (nothing is written here);
-- the function checks the server-only header (x-cron-secret), so a signed-in user cannot trigger a real alarm push.

alter table public.alarm_rules  add column if not exists to_phone boolean not null default false;
alter table public.alarm_events add column if not exists to_phone boolean not null default false;

-- the fast list must keep pricing a stock whose only destination is the phone
create or replace function public.alarm_needed_symbols()
returns setof text language sql stable security definer set search_path to 'public' as $fn$
  select distinct s.symbol
  from public.alarm_rules r
  cross join lateral unnest(case when r.type = 5 and r.symbols is null
                                 then (select coalesce(array_agg(c.symbol), '{}') from public.sp_compare c where c.list = 'mag7')
                                 else r.symbols end) as s(symbol)
  where r.active and (r.to_telegram or r.to_computer or r.to_phone)   -- PHONE
$fn$;

create or replace function public.alarm_eval(p_now timestamptz default now())
returns integer language plpgsql security definer set search_path = public as $fn$
declare
  v_day date := (p_now at time zone 'America/New_York')::date;
  v_mag text[] := coalesce((select array_agg(c.symbol order by c.symbol) from public.sp_compare c where c.list = 'mag7'), '{}');
  r record;
  v_n int := 0;
  v_off bigint[] := '{}';
  v_fire boolean; v_txt text; v_say text; v_own boolean; v_tg text;
  v_ref numeric; v_ref_vol numeric; v_ref_at timestamptz; v_chg numeric; v_win int; v_thr numeric; v_dir text;
  v_t time; v_slot time; v_avg numeric; v_normal numeric; v_vol5 numeric; v_ratio numeric;
begin
  for r in
    select ru.id, ru.user_id, ru.type, ru.params, ru.to_telegram, ru.to_computer, ru.to_phone, ru.repeat, ru.note, ru.say, s.symbol,   -- PHONE
           c.at c_at, c.px c_px, c.pct c_pct, c.vol c_vol
    from public.alarm_rules ru
    cross join lateral unnest(case when ru.type = 5 and ru.symbols is null then v_mag else ru.symbols end) as s(symbol)
    join lateral (select t.at, t.px, t.pct, t.vol from public.fast_ticks t
                  where t.symbol = s.symbol and t.at <= p_now and t.at >= p_now - interval '3 minutes'
                  order by t.at desc limit 1) c on true
    where ru.active and (ru.to_telegram or ru.to_computer or ru.to_phone)   -- PHONE
    order by ru.id, s.symbol
  loop
    -- repeat: at most once per 15 minutes per stock; volume reached: once a day per stock
    if r.repeat and exists (select 1 from public.alarm_events e where e.rule_id = r.id and e.symbol = r.symbol and e.fired_at > p_now - interval '15 minutes') then continue; end if;
    if r.type = 4 and exists (select 1 from public.alarm_events e where e.rule_id = r.id and e.symbol = r.symbol
                              and (e.fired_at at time zone 'America/New_York')::date = v_day) then continue; end if;
    v_fire := false; v_txt := null; v_say := null;
    v_t := (r.c_at at time zone 'America/New_York')::time;

    if r.type = 1 then
      v_dir := r.params->>'direction';
      v_fire := (v_dir = 'above' and r.c_px >= (r.params->>'level')::numeric) or (v_dir = 'below' and r.c_px <= (r.params->>'level')::numeric);
      if v_fire then
        v_txt := '🔔 <b>ALARM ' || r.symbol || ' ' || public.sp_px(r.c_px) || '</b> · ' || case when v_dir = 'above' then '⬆️ crossed above ' else '⬇️ crossed below ' end
              || public.sp_px((r.params->>'level')::numeric) || coalesce(' · ' || public.alarm_signed(r.c_pct) || '% today', '');
        v_say := r.symbol || ' crossed ' || v_dir || ' ' || public.alarm_say_price((r.params->>'level')::numeric) || ' dollars';
      end if;

    elsif r.type in (2, 5) then
      v_win := case when r.type = 5 then 1 else (r.params->>'window')::int end;
      v_thr := coalesce((r.params->>'pct')::numeric, 0.5);          -- only the horn may leave it out
      v_dir := coalesce(r.params->>'dir', 'either');
      -- the tick closest to v_win minutes before this one, within 40 seconds (the same rule fast-scan uses)
      select t.px into v_ref from public.fast_ticks t
       where t.symbol = r.symbol and t.at < r.c_at
         and abs(extract(epoch from (t.at - (r.c_at - make_interval(mins => v_win))))) <= 40
       order by abs(extract(epoch from (t.at - (r.c_at - make_interval(mins => v_win))))) limit 1;
      if v_ref is not null and v_ref > 0 then
        v_chg := (r.c_px / v_ref - 1) * 100;
        v_fire := (v_dir = 'up' and v_chg >= v_thr) or (v_dir = 'down' and v_chg <= -v_thr) or (v_dir = 'either' and abs(v_chg) >= v_thr);
        if v_fire then
          v_txt := case when r.type = 5
            then '🚨🚨 <b>MAG 7+ FAST MOVE — ' || r.symbol || ' ' || public.alarm_signed(v_chg) || '% IN 1 MIN</b> 🚨🚨 · ' || public.sp_px(r.c_px) || ' (from ' || public.sp_px(v_ref) || ')'
            else '🔔 <b>' || r.symbol || ' ' || public.alarm_signed(v_chg) || '% in ' || v_win || ' min</b> · ' || public.sp_px(r.c_px) || ' (from ' || public.sp_px(v_ref) || ')' end;
          v_say := case when r.type = 5 then 'MAG 7 fast move. ' else '' end || r.symbol || case when v_chg >= 0 then ' up ' else ' down ' end
                || trim_scale(abs(round(v_chg, 1)))::text || ' percent in ' || case when v_win = 1 then 'one minute' else 'five minutes' end;
        end if;
      end if;

    elsif r.type = 3 then
      -- regular hours only: the tick must be 9:30-16:00 ET and so must the tick 5 minutes earlier (before the open Yahoo's day volume is still yesterday's)
      if v_t >= time '09:30' and v_t < time '16:00' and r.c_vol is not null then
        select t.vol, t.at into v_ref_vol, v_ref_at from public.fast_ticks t
         where t.symbol = r.symbol and t.at < r.c_at and t.vol is not null
           and abs(extract(epoch from (t.at - (r.c_at - interval '5 minutes')))) <= 40
         order by abs(extract(epoch from (t.at - (r.c_at - interval '5 minutes')))) limit 1;
        if v_ref_vol is not null and r.c_vol >= v_ref_vol
           and (v_ref_at at time zone 'America/New_York')::date = (r.c_at at time zone 'America/New_York')::date
           and (v_ref_at at time zone 'America/New_York')::time >= time '09:30' then
          v_slot := time '00:00' + floor(extract(epoch from v_t) / 900) * 900 * interval '1 second';
          select avg(x.v) into v_avg from (
            select b.v from public.bars_15m b
             where b.symbol = r.symbol and b.ts < r.c_at and b.ts > r.c_at - interval '60 days'
               and (b.ts at time zone 'America/New_York')::time = v_slot
               and (b.ts at time zone 'America/New_York')::date < (r.c_at at time zone 'America/New_York')::date
             order by b.ts desc limit 20) x;
          v_normal := v_avg / 3;                                     -- the normal volume of 5 minutes = a third of the 15-minute bar
          v_vol5 := r.c_vol - v_ref_vol;
          if v_normal is not null and v_normal > 0 and v_vol5 >= (r.params->>'mult')::numeric * v_normal then
            v_fire := true; v_ratio := v_vol5 / v_normal;
            v_txt := '🔔 <b>' || r.symbol || ' VOLUME SPIKE ' || round(v_ratio, 1)::text || '×</b> normal for this time · ' || public.sp_px(r.c_px);
            v_say := r.symbol || ' volume spike, ' || trim_scale(round(v_ratio, 1))::text || ' times normal';
          end if;
        end if;
      end if;

    elsif r.type = 4 then
      if v_t >= time '09:30' and r.c_vol is not null and r.c_vol >= (r.params->>'shares')::numeric then
        v_fire := true;
        v_txt := '🔔 <b>' || r.symbol || ' VOLUME ' || public.alarm_fmt_vol(r.c_vol) || '</b> reached ' || public.alarm_fmt_vol((r.params->>'shares')::numeric) || ' · ' || public.sp_px(r.c_px);
        v_say := r.symbol || ' volume reached ' || public.alarm_say_vol((r.params->>'shares')::numeric);
      end if;
    end if;

    if not v_fire or v_txt is null then continue; end if;
    if r.note is not null and btrim(r.note) <> '' then v_txt := v_txt || E'\n📝 ' || public.alarm_html(r.note); end if;
    -- the page speaks the rule's own say text, or (none set) the automatic spoken version; only an own say text is added to Telegram as a 🗣 line
    v_own := r.say is not null and btrim(r.say) <> '';
    if v_own then v_say := btrim(r.say); end if;
    v_tg := v_txt || case when v_own then E'\n🗣 ' || public.alarm_html(v_say) else '' end;
    insert into public.alarm_events(rule_id, user_id, symbol, fired_at, text, px, say, horn, to_computer, to_phone)
    values (r.id, r.user_id, r.symbol, p_now, v_txt, r.c_px, v_say, r.type = 5, r.to_computer, r.to_phone);   -- PHONE
    if r.to_telegram then
      insert into public.telegram_outbox(text, parse_mode) values (v_tg, 'HTML');
      v_n := v_n + 1;
    end if;
    update public.alarm_rules set last_fired_at = p_now where id = r.id;
    if not r.repeat then v_off := v_off || r.id; end if;
  end loop;
  if cardinality(v_off) > 0 then update public.alarm_rules set active = false where id = any (v_off); end if;
  return v_n;
end $fn$;
revoke all on function public.alarm_eval(timestamptz) from public, anon, authenticated;
grant execute on function public.alarm_eval(timestamptz) to service_role;

-- asks send-push to ring the phones for one alarm event (asynchronous; returns at once)
create or replace function public.alarm_push_kick(p_event bigint) returns void
language plpgsql security definer set search_path to 'public' as $fn$
declare v_def text; v_key text; v_url text;
begin
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/send-push',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := jsonb_build_object('action', 'alarm', 'event_id', p_event), timeout_milliseconds := 15000);
end $fn$;
revoke all on function public.alarm_push_kick(bigint) from public, anon, authenticated;

-- a failed push must never block alarm_eval(), Telegram or the computer alarm: every error here is swallowed
create or replace function public.alarm_events_push_trg() returns trigger
language plpgsql security definer set search_path to 'public' as $fn$
begin
  begin
    perform public.alarm_push_kick(new.id);
  exception when others then
    null;
  end;
  return null;
end $fn$;
revoke all on function public.alarm_events_push_trg() from public, anon, authenticated;
drop trigger if exists alarm_events_push on public.alarm_events;
create trigger alarm_events_push after insert on public.alarm_events
  for each row when (new.to_phone) execute function public.alarm_events_push_trg();
