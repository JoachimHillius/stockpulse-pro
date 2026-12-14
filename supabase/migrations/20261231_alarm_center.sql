-- ALARM CENTER: one alarm system with five alarm types. NOT applied by Claude: reviewed first, then run in the SQL Editor.
-- Apply this BEFORE deploying the new fast-scan (it writes fast_ticks.vol and calls alarm_eval()).
--   1 Price level    price above / below
--   2 % move         x% within 1 or 5 minutes, up / down / either
--   3 Volume spike   the last 5 minutes' volume >= N x the normal volume for that time of day (regular hours 9:30-16:00 ET only):
--                    normal = average volume of the same 15-minute bar over the last 20 trading days in bars_15m, divided by 3
--   4 Volume reached today's volume >= X shares (fires once a day; from 9:30 ET, because Yahoo's day volume before the open is still yesterday's)
--   5 MAG 7+ horn    x% within 1 minute (default 0.5), up / down / either, for all 14 MAG 7+ stocks (symbols null) or chosen ones
-- Each alarm goes to Telegram and / or the computer (two switches), fires once and switches itself off unless "repeat" is on
-- (then at most once per 15 minutes per stock). ONE place evaluates every rule: alarm_eval(), called by fast-scan every minute.
-- An alarm may carry its own "say" text (max 120 characters); the page reads it out loud on the computer. Without one, alarm_eval() writes a spoken version of the alarm itself.
-- Telegram still goes to the one chat that exists today; per-user Telegram comes later (user_id is already on every rule and event).

-- 1) volume in the one-minute ticks (Yahoo's cumulative regular-session volume; filled by fast-scan)
alter table public.fast_ticks add column if not exists vol bigint;

-- 2) rules. A bad row can never reach alarm_eval(): the check below validates the numbers and the symbols.
create or replace function public.alarm_rule_ok(p_type smallint, p_symbols text[], p_params jsonb)
returns boolean language plpgsql immutable set search_path = public as $fn$
declare v_s text;
begin
  if p_type is null or p_type not between 1 and 5 or p_params is null or jsonb_typeof(p_params) <> 'object' then return false; end if;
  if p_symbols is null then
    if p_type <> 5 then return false; end if;                       -- only the horn may mean "all MAG 7+"
  else
    if coalesce(cardinality(p_symbols), 0) not between 1 and 50 then return false; end if;
    foreach v_s in array p_symbols loop
      if v_s is null or v_s !~ '^[A-Z][A-Z.\-]{0,6}$' then return false; end if;
    end loop;
  end if;
  -- a missing number gives NULL, and a CHECK lets NULL through: every branch is wrapped in coalesce(.., false)
  if p_type = 1 then
    return coalesce(jsonb_typeof(p_params->'level') = 'number' and (p_params->>'level')::numeric > 0 and p_params->>'direction' in ('above', 'below'), false);
  elsif p_type = 2 then
    return coalesce(jsonb_typeof(p_params->'pct') = 'number' and (p_params->>'pct')::numeric > 0
       and jsonb_typeof(p_params->'window') = 'number' and (p_params->>'window')::numeric in (1, 5)
       and p_params->>'dir' in ('up', 'down', 'either'), false);
  elsif p_type = 3 then
    return coalesce(jsonb_typeof(p_params->'mult') = 'number' and (p_params->>'mult')::numeric > 0, false);
  elsif p_type = 4 then
    return coalesce(jsonb_typeof(p_params->'shares') = 'number' and (p_params->>'shares')::numeric > 0, false);
  end if;
  -- type 5: pct (default 0.5) and dir (default either) may be left out, but if given they must be valid
  return coalesce((p_params->'pct' is null or (jsonb_typeof(p_params->'pct') = 'number' and (p_params->>'pct')::numeric > 0))
     and (p_params->'dir' is null or p_params->>'dir' in ('up', 'down', 'either')), false);
end $fn$;

create table if not exists public.alarm_rules (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  type smallint not null check (type between 1 and 5),
  symbols text[],                              -- types 1-4: the stocks; type 5: null = all 14 MAG 7+ stocks
  params jsonb not null default '{}'::jsonb,   -- 1 {level, direction} · 2 {pct, window, dir} · 3 {mult} · 4 {shares} · 5 {pct, dir}
  to_telegram boolean not null default true,
  to_computer boolean not null default true,
  repeat boolean not null default false,
  active boolean not null default true,
  note text check (note is null or length(note) <= 300),
  say text check (say is null or length(say) <= 120),   -- spoken on the computer (Web Speech); empty = the automatic spoken text
  created_at timestamptz not null default now(),
  last_fired_at timestamptz,
  constraint alarm_rules_valid check (public.alarm_rule_ok(type, symbols, params))
);
create index if not exists alarm_rules_active_idx on public.alarm_rules (id) where active;
alter table public.alarm_rules enable row level security;
drop policy if exists alarm_rules_own on public.alarm_rules;
create policy alarm_rules_own on public.alarm_rules for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.alarm_rules from public, anon, authenticated;
grant select, insert, update, delete on public.alarm_rules to authenticated;
grant all on public.alarm_rules to service_role;

-- 3) what fired. The page reads its own computer events and may only set seen_at.
create table if not exists public.alarm_events (
  id bigint generated always as identity primary key,
  rule_id bigint references public.alarm_rules (id) on delete set null,
  user_id uuid not null,
  symbol text not null,
  fired_at timestamptz not null default now(),
  text text not null,
  px numeric,
  say text,                                    -- what the page speaks: the rule's own say text, or the automatic spoken text
  horn boolean not null default false,         -- type 5: the loud two-tone horn
  to_computer boolean not null default true,
  seen_at timestamptz
);
create index if not exists alarm_events_pending_idx on public.alarm_events (user_id, id) where to_computer and seen_at is null;
create index if not exists alarm_events_rule_idx on public.alarm_events (rule_id, symbol, fired_at desc);
alter table public.alarm_events enable row level security;
drop policy if exists alarm_events_select on public.alarm_events;
drop policy if exists alarm_events_seen on public.alarm_events;
create policy alarm_events_select on public.alarm_events for select to authenticated using (user_id = auth.uid());
create policy alarm_events_seen on public.alarm_events for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.alarm_events from public, anon, authenticated;
grant select on public.alarm_events to authenticated;
grant update (seen_at) on public.alarm_events to authenticated;
grant all on public.alarm_events to service_role;

-- 4) fast_watch keeps every stock an active alarm needs (reason 'alarm'). Rules changing (page) and fast_promote() (every 5 minutes) both call this.
create or replace function public.alarm_needed_symbols() returns setof text
language sql stable security definer set search_path = public as $fn$
  select distinct s.symbol
  from public.alarm_rules r
  cross join lateral unnest(case when r.type = 5 and r.symbols is null
                                 then (select coalesce(array_agg(c.symbol), '{}') from public.sp_compare c where c.list = 'mag7')
                                 else r.symbols end) as s(symbol)
  where r.active and (r.to_telegram or r.to_computer)
$fn$;
create or replace function public.alarm_pin_sync() returns void
language plpgsql security definer set search_path = public as $fn$
begin
  insert into public.fast_watch(symbol, reason)
  select n, 'alarm' from public.alarm_needed_symbols() n
  on conflict (symbol) do update set reason = 'alarm', last_move_at = now();
  delete from public.fast_watch w
  where w.reason = 'alarm' and w.symbol not in (select public.alarm_needed_symbols());
end $fn$;
create or replace function public.alarm_rules_pin_trg() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  perform public.alarm_pin_sync();
  return null;
end $fn$;
drop trigger if exists alarm_rules_pin on public.alarm_rules;
create trigger alarm_rules_pin after insert or update or delete on public.alarm_rules for each statement execute function public.alarm_rules_pin_trg();

-- fast_promote() as it was, with two changes: a pinned 'alarm' row keeps its reason and is never dropped for being quiet,
-- and at the end the pins are brought in line with the active alarms (rows nobody needs any more are removed).
create or replace function public.fast_promote()
returns jsonb language plpgsql security definer set search_path = public as $function$
declare v_add int; v_drop int; v_n int;
begin
  create temp table _c on commit drop as
  select distinct on (symbol) symbol, px, vol, st from (
    select p.symbol, case when p.market_state in ('PRE','POST','POSTPOST') and p.ext_price is not null then p.ext_price else p.price end px,
           p.volume vol, p.updated_at u, p.market_state st
      from price_live p where p.updated_at > now() - interval '10 minutes'
    union all
    select m.symbol, case when m.market_state in ('PRE','POST','POSTPOST') and m.ext_price is not null then m.ext_price else m.price end,
           m.volume, m.updated_at, m.market_state
      from market_live m where m.updated_at > now() - interval '10 minutes') x
  where px is not null and px >= 0.10 and (coalesce(st, '') in ('PRE','POST','POSTPOST') or px * coalesce(vol, 0) >= 250000)
  order by symbol, u desc;
  insert into fast_watch(symbol, reason)
  select c.symbol, case when c.px < 10 then 'moved ' || round(abs(c.px - p.px), 2)::text || ' in 5 min' else 'moved ' || round(abs(c.px / p.px - 1) * 100, 1)::text || '% in 5 min' end
  from _c c join fast_prev5 p using (symbol)
  where p.at > now() - interval '9 minutes' and p.px > 0
    and ((c.px < 10 and abs(c.px - p.px) > 0.05) or (c.px >= 10 and abs(c.px / p.px - 1) >= 0.01))
  on conflict (symbol) do update set last_move_at = now(), reason = case when fast_watch.reason = 'alarm' then 'alarm' else excluded.reason end;
  get diagnostics v_add = row_count;
  delete from fast_watch where last_move_at < now() - interval '30 minutes' and reason is distinct from 'alarm';
  get diagnostics v_drop = row_count;
  perform public.alarm_pin_sync();
  insert into fast_prev5(symbol, px, at) select symbol, px, now() from _c
  on conflict (symbol) do update set px = excluded.px, at = excluded.at;
  select count(*) into v_n from fast_watch;
  return jsonb_build_object('moved', v_add, 'dropped', v_drop, 'on_list', v_n, 'seen', (select count(*) from _c));
end $function$;

-- 5) the evaluator: ONE place for all the rules. Returns how many Telegram messages it queued (fast-scan then flushes the outbox).
create or replace function public.alarm_fmt_vol(p_n numeric) returns text language sql immutable as $fn$
  select case when p_n >= 1e9 then trim_scale(round(p_n / 1e9, 1))::text || 'B'
              when p_n >= 1e6 then trim_scale(round(p_n / 1e6, 1))::text || 'M'
              when p_n >= 1e3 then round(p_n / 1e3)::text || 'K'
              else round(p_n)::text end
$fn$;
create or replace function public.alarm_signed(p_n numeric) returns text language sql immutable as $fn$
  select case when p_n >= 0 then '+' else '−' end || abs(round(p_n, 1))::text
$fn$;

-- helpers for the texts
create or replace function public.alarm_html(p_text text) returns text language sql immutable as $fn$
  select replace(replace(replace(p_text, '&', '&amp;'), '<', '&lt;'), '>', '&gt;')
$fn$;
create or replace function public.alarm_say_price(p_n numeric) returns text language sql immutable as $fn$
  select trim_scale(case when p_n < 1 then round(p_n, 4) else round(p_n, 2) end)::text
$fn$;
create or replace function public.alarm_say_vol(p_n numeric) returns text language sql immutable as $fn$
  select case when p_n >= 1e9 then trim_scale(round(p_n / 1e9, 1))::text || ' billion'
              when p_n >= 1e6 then trim_scale(round(p_n / 1e6, 1))::text || ' million'
              when p_n >= 1e3 then trim_scale(round(p_n / 1e3))::text || ' thousand'
              else trim_scale(round(p_n))::text end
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
    select ru.id, ru.user_id, ru.type, ru.params, ru.to_telegram, ru.to_computer, ru.repeat, ru.note, ru.say, s.symbol,
           c.at c_at, c.px c_px, c.pct c_pct, c.vol c_vol
    from public.alarm_rules ru
    cross join lateral unnest(case when ru.type = 5 and ru.symbols is null then v_mag else ru.symbols end) as s(symbol)
    join lateral (select t.at, t.px, t.pct, t.vol from public.fast_ticks t
                  where t.symbol = s.symbol and t.at <= p_now and t.at >= p_now - interval '3 minutes'
                  order by t.at desc limit 1) c on true
    where ru.active and (ru.to_telegram or ru.to_computer)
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
    insert into public.alarm_events(rule_id, user_id, symbol, fired_at, text, px, say, horn, to_computer)
    values (r.id, r.user_id, r.symbol, p_now, v_txt, r.c_px, v_say, r.type = 5, r.to_computer);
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

-- only the scheduler / fast-scan (service role) run these; a visitor must not be able to trigger a Telegram message or move the watch list
revoke all on function public.alarm_rule_ok(smallint, text[], jsonb), public.alarm_needed_symbols(), public.alarm_pin_sync(), public.alarm_rules_pin_trg(),
  public.alarm_fmt_vol(numeric), public.alarm_signed(numeric), public.alarm_html(text), public.alarm_say_price(numeric), public.alarm_say_vol(numeric),
  public.alarm_eval(timestamptz) from public, anon, authenticated;
grant execute on function public.alarm_eval(timestamptz), public.alarm_pin_sync() to service_role;
-- the rule check also runs while a signed-in user saves a rule
grant execute on function public.alarm_rule_ok(smallint, text[], jsonb) to authenticated, service_role;

-- 6) the old price alarms: armed ones become type-1 rules (Telegram + computer, no repeat); the old table and alarm_check() stay, unused.
--    pos_alarm_check (position alarms) is not touched.
alter table public.alarms drop constraint if exists alarms_status_check;
alter table public.alarms add constraint alarms_status_check check (status = any (array['armed', 'triggered', 'dismissed', 'moved']));
insert into public.alarm_rules(user_id, type, symbols, params, to_telegram, to_computer, repeat, active, note)
select public.sp_owner(), 1, array[a.symbol], jsonb_build_object('level', a.level, 'direction', a.direction), true, true, false, true, a.note
from public.alarms a where a.status = 'armed';
update public.alarms set status = 'moved' where status = 'armed';
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('wl-alarm-a', 'wl-alarm-b');
end $$;
select public.alarm_pin_sync();

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select id, type, symbols, params, active from public.alarm_rules order by id;
--    select jobname from cron.job where jobname like 'wl-alarm%';              -- no rows
--    select symbol, reason from public.fast_watch where reason = 'alarm';
