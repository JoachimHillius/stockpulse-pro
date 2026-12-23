-- THE COMPUTER VOICE ONLY FOR NEWS AND IMPORTANT SPIKES (STEP 306).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. Safe to run again. Apply it BEFORE deploying the new fast-scan (it writes the new "kind" column).
-- The page works with or without this migration: it asks for the new column and, if it is not there yet, carries on as before.
--
-- Every alarm_events row for this computer gets voice = true / false. false = the banner (and the browser notification) still show, but no sound and no voice. Telegram is not touched.
-- voice = true only for:
--   * good-news alerts and (new) bad-news alerts, one per new headline
--   * first-sighting spikes ("... just showed up")
--   * large-cap spikes (fast-scan writes a row of kind 'large_spike' for a large cap's fast-move alert)
--   * any other alert on a stock with FRESH GOOD news right now, or FRESH BAD news when the stock is MAG 7+ / on his lists
--   * your own alarms from the Alarms window (a row that belongs to a rule) and the MAG 7+ horn
-- Everything else (pullback-hold watch / volume surge, breakouts, neutral news) is silent.
-- "His lists" = sp_news_watched() without the fast list: Watchlist, today's daily list, Single Pattern, Compare lists (incl. MAG 7+), the on-watch list, open positions.
-- The NEW bad-news alert (news_bad_alert) is only for those lists - not for movers - and uses the same quiet hours, owner-only rule and once-per-headline rule as the good-news alert.
-- Rows are recognised by their writer: kind = 'good_news' / 'bad_news' / 'large_spike'; a rule row has a rule_id; first-sighting rows (written by fast-scan) are recognised by
-- their first line ending in "just showed up" - that one text rule lives in alarm_event_kind().
-- Switches (no screen):  update public.pb_settings set voice_only_important = false;  -- every computer alert speaks again, as before
--                        update public.pb_settings set news_bad_alert = false;          -- no bad-news alert

alter table public.pb_settings add column if not exists voice_only_important boolean not null default true;
alter table public.pb_settings add column if not exists news_bad_alert boolean not null default true;
alter table public.alarm_events add column if not exists voice boolean not null default true;
alter table public.alarm_events add column if not exists kind text;

-- bad headlines that are fresh right now count as seen, so applying this does not alert for old news (key "bad:" keeps them apart from good ones)
insert into public.sp_news_seen (symbol, hkey)
select n.symbol, 'bad:' || md5(lower(btrim(e->>'h')))
  from public.sp_news n, jsonb_array_elements(case when jsonb_typeof(n.items) = 'array' then n.items else '[]'::jsonb end) e
 where e->>'tag' = 'bad' and coalesce(btrim(e->>'h'), '') <> ''
   and e->>'t' ~ '^\d{4}-\d{2}-\d{2}' and (e->>'t')::timestamptz > now() - interval '4 days'
on conflict do nothing;

-- his lists: sp_news_watched() (20261252) without fast_watch (movers and alarm pins are not "his lists")
create or replace function public.sp_news_listed(p_symbol text, p_owner uuid, p_now timestamptz default now())
returns boolean language sql stable security definer set search_path = public as $fn$
  select exists (select 1 from public.user_watchlist w where w.symbol = p_symbol)
      or exists (select 1 from public.sp_user_watchlist w where w.symbol = p_symbol and w.user_id = p_owner)
      or exists (select 1 from public.jr_watch w where w.symbol = p_symbol and w.user_id = p_owner and w.d = (p_now at time zone 'America/New_York')::date)
      or exists (select 1 from public.single_pattern w where w.symbol = p_symbol)
      or exists (select 1 from public.sp_compare w where w.symbol = p_symbol)
      or exists (select 1 from public.pb_watch w where w.symbol = p_symbol and w.state = 'on')
      or exists (select 1 from public.jr_trades t where t.symbol = p_symbol and t.user_id = p_owner and t.deleted_at is null and t.exit is null
                  and t.d >= (p_now at time zone 'America/New_York')::date - 45)
$fn$;

-- the good-news alert as in 20261252, with kind = 'good_news' on its row
create or replace function public.sp_news_good_alert(p_symbol text, p_now timestamptz default now())
returns integer language plpgsql volatile security definer set search_path = public as $fn$
declare
  v_sym text := upper(btrim(coalesce(p_symbol, '')));
  v_owner uuid := public.sp_owner();
  v_et timestamp := p_now at time zone 'America/New_York';
  s record; l record; it record; v_cut timestamptz; v_ins int; v_newest boolean := false;
  v_px numeric; v_pct numeric; v_state text; v_ext numeric; v_extpct numeric; v_price text := ''; v_txt text; v_say text; v_tg text; v_words text;
begin
  if v_sym !~ '^[A-Z][A-Z0-9.\-]{0,9}$' or v_owner is null then return 0; end if;
  if not coalesce((select news_good_alert from public.pb_settings where id = 1), true) then return 0; end if;
  select coalesce(max(day_start), time '04:00') ds, coalesce(max(day_end), time '20:00') de into s from public.pb_settings where id = 1;
  -- the same quiet hours as the pullback / surge alerts: weekdays, day_start to day_end New York time. Outside them nothing is marked seen,
  -- so a headline that arrived overnight is still new when the day starts (if it is still fresh then).
  if extract(isodow from v_et) > 5 or v_et::time < coalesce(s.ds, time '04:00') or v_et::time > coalesce(s.de, time '20:00') then return 0; end if;
  v_cut := public.sp_news_cutoff(p_now);
  for it in
    select e->>'h' h from public.sp_news n,
           jsonb_array_elements(case when jsonb_typeof(n.items) = 'array' then n.items else '[]'::jsonb end) e
     where n.symbol = v_sym and e->>'tag' = 'good' and coalesce(btrim(e->>'h'), '') <> ''
       and e->>'t' ~ '^\d{4}-\d{2}-\d{2}' and (e->>'t')::timestamptz >= v_cut and (e->>'t')::timestamptz <= p_now + interval '10 minutes'
     order by (e->>'t')::timestamptz desc
  loop
    insert into public.sp_news_seen (symbol, hkey) values (v_sym, md5(lower(btrim(it.h)))) on conflict do nothing;
    get diagnostics v_ins = row_count;
    if v_ins > 0 then v_newest := true; end if;
  end loop;
  if not v_newest then return 0; end if;                       -- nothing new
  if not public.sp_news_watched(v_sym, v_owner, p_now) then return 0; end if;
  select * into l from public.sp_news_line(v_sym, p_now);
  if not found or l.kind <> 'good' then return 0; end if;      -- a fresher bad headline wins: no "good news" alert
  select m.price, m.change_pct, m.market_state, m.ext_price, m.ext_change_pct into v_px, v_pct, v_state, v_ext, v_extpct
    from public.market_live m where m.symbol = v_sym;
  if v_state in ('PRE', 'POST', 'POSTPOST') and v_ext is not null then v_px := v_ext; v_pct := coalesce(v_extpct, v_pct); end if;
  if v_px is not null then
    v_price := '$' || trim_scale(round(v_px, case when v_px < 1 then 4 else 2 end))::text
            || case when v_pct is not null then ' · ' || case when v_pct >= 0 then '+' else '' end || trim_scale(round(v_pct, 1))::text || '% vs yesterday' else '' end;
  end if;
  v_words := public.sp_news_voice(l.headline);
  v_txt := v_sym || ' good news: ' || public.sp_news_esc(l.headline) || '.' || case when v_price <> '' then E'\n' || v_price else '' end;
  v_say := v_sym || ' good news: ' || coalesce(nullif(v_words, ''), 'see the headline') || '.';
  v_tg := '🟢 <b>' || v_sym || '</b> good news: ' || case when l.url ~* '^https?://' then '<a href="' || public.sp_news_esc(l.url) || '">' || public.sp_news_esc(l.headline) || '</a>'
                                                          else public.sp_news_esc(l.headline) end
       || coalesce(' — ' || public.sp_news_esc(l.src), '') || case when v_price <> '' then E'\n' || v_price else '' end;
  insert into public.alarm_events (user_id, symbol, fired_at, text, px, say, to_computer, kind) values (v_owner, v_sym, p_now, v_txt, v_px, v_say, true, 'good_news');
  insert into public.telegram_outbox (text, parse_mode) values (v_tg, 'HTML');
  return 1;
end $fn$;

-- NEW: the bad-news alert, the same way, only for his lists
create or replace function public.sp_news_bad_alert(p_symbol text, p_now timestamptz default now())
returns integer language plpgsql volatile security definer set search_path = public as $fn$
declare
  v_sym text := upper(btrim(coalesce(p_symbol, '')));
  v_owner uuid := public.sp_owner();
  v_et timestamp := p_now at time zone 'America/New_York';
  s record; l record; it record; v_cut timestamptz; v_ins int; v_newest boolean := false;
  v_px numeric; v_pct numeric; v_state text; v_ext numeric; v_extpct numeric; v_price text := ''; v_txt text; v_say text; v_tg text; v_words text;
begin
  if v_sym !~ '^[A-Z][A-Z0-9.\-]{0,9}$' or v_owner is null then return 0; end if;
  if not coalesce((select news_bad_alert from public.pb_settings where id = 1), true) then return 0; end if;
  select coalesce(max(day_start), time '04:00') ds, coalesce(max(day_end), time '20:00') de into s from public.pb_settings where id = 1;
  -- the same quiet hours as the pullback / surge alerts: weekdays, day_start to day_end New York time. Outside them nothing is marked seen,
  -- so a headline that arrived overnight is still new when the day starts (if it is still fresh then).
  if extract(isodow from v_et) > 5 or v_et::time < coalesce(s.ds, time '04:00') or v_et::time > coalesce(s.de, time '20:00') then return 0; end if;
  v_cut := public.sp_news_cutoff(p_now);
  for it in
    select e->>'h' h from public.sp_news n,
           jsonb_array_elements(case when jsonb_typeof(n.items) = 'array' then n.items else '[]'::jsonb end) e
     where n.symbol = v_sym and e->>'tag' = 'bad' and coalesce(btrim(e->>'h'), '') <> ''
       and e->>'t' ~ '^\d{4}-\d{2}-\d{2}' and (e->>'t')::timestamptz >= v_cut and (e->>'t')::timestamptz <= p_now + interval '10 minutes'
     order by (e->>'t')::timestamptz desc
  loop
    insert into public.sp_news_seen (symbol, hkey) values (v_sym, 'bad:' || md5(lower(btrim(it.h)))) on conflict do nothing;
    get diagnostics v_ins = row_count;
    if v_ins > 0 then v_newest := true; end if;
  end loop;
  if not v_newest then return 0; end if;                       -- nothing new
  if not public.sp_news_listed(v_sym, v_owner, p_now) then return 0; end if;
  select * into l from public.sp_news_line(v_sym, p_now);
  if not found or l.kind <> 'bad' then return 0; end if;      -- a fresher good headline wins: no "bad news" alert
  select m.price, m.change_pct, m.market_state, m.ext_price, m.ext_change_pct into v_px, v_pct, v_state, v_ext, v_extpct
    from public.market_live m where m.symbol = v_sym;
  if v_state in ('PRE', 'POST', 'POSTPOST') and v_ext is not null then v_px := v_ext; v_pct := coalesce(v_extpct, v_pct); end if;
  if v_px is not null then
    v_price := '$' || trim_scale(round(v_px, case when v_px < 1 then 4 else 2 end))::text
            || case when v_pct is not null then ' · ' || case when v_pct >= 0 then '+' else '' end || trim_scale(round(v_pct, 1))::text || '% vs yesterday' else '' end;
  end if;
  v_words := public.sp_news_voice(l.headline);
  v_txt := v_sym || ' bad news: ' || public.sp_news_esc(l.headline) || '.' || case when v_price <> '' then E'\n' || v_price else '' end;
  v_say := v_sym || ' bad news: ' || coalesce(nullif(v_words, ''), 'see the headline') || '.';
  v_tg := '🔴 <b>' || v_sym || '</b> bad news: ' || case when l.url ~* '^https?://' then '<a href="' || public.sp_news_esc(l.url) || '">' || public.sp_news_esc(l.headline) || '</a>'
                                                          else public.sp_news_esc(l.headline) end
       || coalesce(' — ' || public.sp_news_esc(l.src), '') || case when v_price <> '' then E'\n' || v_price else '' end;
  insert into public.alarm_events (user_id, symbol, fired_at, text, px, say, to_computer, kind) values (v_owner, v_sym, p_now, v_txt, v_px, v_say, true, 'bad_news');
  insert into public.telegram_outbox (text, parse_mode) values (v_tg, 'HTML');
  return 1;
end $fn$;

create or replace function public.sp_news_bad_trg() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  begin
    perform public.sp_news_bad_alert(new.symbol, now());
  exception when others then
    null;   -- a failed alert must never make news-check's save fail
  end;
  return null;
end $fn$;
drop trigger if exists sp_news_bad on public.sp_news;
create trigger sp_news_bad after insert or update on public.sp_news
  for each row when (coalesce(new.n_bad, 0) > 0) execute function public.sp_news_bad_trg();

-- what kind of alert a row is: the writer's own kind, else its rule, else its words
create or replace function public.alarm_event_kind(p_kind text, p_rule_id bigint, p_text text) returns text
language sql immutable set search_path = public as $fn$
  select coalesce(nullif(p_kind, ''),
    case when p_rule_id is not null then 'rule'
         when split_part(coalesce(p_text, ''), E'\n', 1) ~ ' just showed up\s*$' then 'first_sighting'
         when split_part(coalesce(p_text, ''), E'\n', 1) ~ '^[A-Z][A-Z0-9.\-]{0,9} good news: ' then 'good_news' end)
$fn$;

-- the decision
create or replace function public.alarm_event_voice(p_kind text, p_symbol text, p_user uuid, p_now timestamptz default now()) returns boolean
language plpgsql stable security definer set search_path = public as $fn$
declare v_news text;
begin
  if not coalesce((select voice_only_important from public.pb_settings where id = 1), true) then return true; end if;
  if p_kind in ('rule', 'first_sighting', 'good_news', 'bad_news', 'large_spike') then return true; end if;
  select l.kind into v_news from public.sp_news_line(p_symbol, p_now) l;
  -- no news line gives null, which must mean silent (false), never an empty value
  return coalesce(v_news = 'good' or (v_news = 'bad' and public.sp_news_listed(p_symbol, p_user, p_now)), false);
end $fn$;

create or replace function public.alarm_events_voice() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  begin
    new.kind := public.alarm_event_kind(new.kind, new.rule_id, new.text);
    new.voice := public.alarm_event_voice(new.kind, new.symbol, new.user_id, coalesce(new.fired_at, now()));
  exception when others then
    new.voice := true;   -- if the decision cannot be made the alert speaks, as it always did
  end;
  return new;
end $fn$;
-- named so that it runs after alarm_events_news (alphabetical order), which adds the news line to the text
drop trigger if exists alarm_events_voice on public.alarm_events;
create trigger alarm_events_voice before insert on public.alarm_events for each row execute function public.alarm_events_voice();

revoke all on function public.sp_news_listed(text, uuid, timestamptz), public.sp_news_good_alert(text, timestamptz), public.sp_news_bad_alert(text, timestamptz), public.sp_news_bad_trg(),
  public.alarm_event_kind(text, bigint, text), public.alarm_event_voice(text, text, uuid, timestamptz), public.alarm_events_voice() from public, anon, authenticated;
grant execute on function public.sp_news_listed(text, uuid, timestamptz), public.sp_news_good_alert(text, timestamptz), public.sp_news_bad_alert(text, timestamptz),
  public.alarm_event_kind(text, bigint, text), public.alarm_event_voice(text, text, uuid, timestamptz) to service_role;

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────────
--    select voice_only_important, news_bad_alert from public.pb_settings;                                          -- true, true
--    select kind, voice, count(*) from public.alarm_events where fired_at > now() - interval '1 day' group by 1, 2;  -- new rows after applying
--    select tgname from pg_trigger where tgname in ('alarm_events_voice', 'sp_news_bad') and not tgisinternal;       -- two rows
