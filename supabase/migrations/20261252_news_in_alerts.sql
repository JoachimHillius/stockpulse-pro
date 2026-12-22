-- NEWS IN THE VOICE ALARMS AND TELEGRAM (STEP 300).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. No edge function changes: everything happens in the database.
--
-- 1) Every single-stock alert gets the stock's FRESH news (good / bad / just news) under it: Telegram gets one extra line, the voice gets
--    one extra sentence, the screen banner shows the same line as Telegram. Nothing is added when there is no fresh news.
--    It works for every writer at once (the way the tier square does): a before-insert trigger on telegram_outbox and one on alarm_events.
-- 2) A NEW good headline on a stock you watch gets its own alert (voice + Telegram + banner), once per headline.
-- 3) Two switches in pb_settings (no screen for them). Turn off with, for example:
--       update public.pb_settings set news_in_alerts = false;      -- no news line / sentence in alerts
--       update public.pb_settings set news_good_alert = false;     -- no good-news alert
--
-- FRESH = published within the last 24 hours, or since the previous trading day's 4 PM New York time, whichever reaches further back
-- (so Monday morning still sees Friday-evening news). sp_news.verdict is never used: it can say "good" because of an old neutral item.

alter table public.pb_settings add column if not exists news_in_alerts boolean not null default true;
alter table public.pb_settings add column if not exists news_good_alert boolean not null default true;

-- stocks an alert wanted news for but news-check had not looked at for 30+ minutes (the next news-check run takes them first)
create table if not exists public.sp_news_want (
  symbol text primary key check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  wanted_at timestamptz not null default now()
);
-- headlines the good-news alert has already looked at (one alert per symbol + headline)
create table if not exists public.sp_news_seen (
  symbol text not null,
  hkey text not null,
  seen_at timestamptz not null default now(),
  primary key (symbol, hkey)
);
alter table public.sp_news_want enable row level security;
alter table public.sp_news_seen enable row level security;
revoke all on public.sp_news_want, public.sp_news_seen from public, anon, authenticated;
grant all on public.sp_news_want, public.sp_news_seen to service_role;

-- headlines that are fresh right now are marked as seen, so turning this on does not fire an alert for every old headline
insert into public.sp_news_seen (symbol, hkey)
select n.symbol, md5(lower(btrim(e->>'h')))
  from public.sp_news n, jsonb_array_elements(case when jsonb_typeof(n.items) = 'array' then n.items else '[]'::jsonb end) e
 where e->>'tag' = 'good' and coalesce(btrim(e->>'h'), '') <> ''
   and e->>'t' ~ '^\d{4}-\d{2}-\d{2}' and (e->>'t')::timestamptz > now() - interval '4 days'
on conflict do nothing;

-- ── helpers ─────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.sp_news_esc(p_text text) returns text
language sql immutable set search_path = public as $fn$
  select replace(replace(replace(replace(coalesce(p_text, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;')
$fn$;

-- the start of "fresh": 24 hours back, or the previous trading day's 4 PM New York, whichever is earlier
create or replace function public.sp_news_cutoff(p_now timestamptz default now())
returns timestamptz language plpgsql stable set search_path = public as $fn$
declare v_d date := (p_now at time zone 'America/New_York')::date - 1; v_i int := 0;
begin
  while v_i < 10 and not public.sp_is_trading_day(v_d) loop v_d := v_d - 1; v_i := v_i + 1; end loop;
  return least(p_now - interval '24 hours', (v_d + time '16:00') at time zone 'America/New_York');
end $fn$;

-- THE helper: the one fresh headline that counts for a stock, or no row.
--   good = the newest fresh good headline, with no fresher bad one;  bad = a fresh bad headline that is newer than any good (a tie is bad);
--   news = only neutral fresh headlines.
create or replace function public.sp_news_line(p_symbol text, p_now timestamptz default now())
returns table(kind text, headline text, url text, src text, published timestamptz, age_text text)
language sql stable security definer set search_path = public as $fn$
  with cut as (select public.sp_news_cutoff(p_now) c),
  it as (
    select e->>'h' h, nullif(e->>'url', '') u, nullif(e->>'src', '') s, e->>'tag' tg,
           case when e->>'t' ~ '^\d{4}-\d{2}-\d{2}' then (e->>'t')::timestamptz end t
      from public.sp_news n,
           jsonb_array_elements(case when jsonb_typeof(n.items) = 'array' then n.items else '[]'::jsonb end) e
     where n.symbol = upper(btrim(p_symbol))
  ),
  fr as (select it.h, it.u, it.s, it.tg, it.t from it, cut
          where it.t is not null and it.t >= cut.c and it.t <= p_now + interval '10 minutes' and coalesce(btrim(it.h), '') <> ''),
  g as (select * from fr where tg = 'good' order by t desc limit 1),
  b as (select * from fr where tg = 'bad' order by t desc limit 1),
  nn as (select * from fr where tg is distinct from 'good' and tg is distinct from 'bad' order by t desc limit 1),
  pick as (
    select case when exists (select 1 from b) and (not exists (select 1 from g) or (select t from b) >= (select t from g)) then 'bad'
                when exists (select 1 from g) then 'good'
                when exists (select 1 from nn) then 'news' end k)
  select p.k, x.h, x.u, x.s, x.t,
         case when p_now - x.t < interval '1 minute' then 'just now'
              when p_now - x.t < interval '1 hour' then floor(extract(epoch from p_now - x.t) / 60)::int || 'm ago'
              when p_now - x.t < interval '48 hours' then floor(extract(epoch from p_now - x.t) / 3600)::int || 'h ago'
              else floor(extract(epoch from p_now - x.t) / 86400)::int || 'd ago' end
    from pick p
    join lateral (select * from b where p.k = 'bad' union all select * from g where p.k = 'good' union all select * from nn where p.k = 'news') x on true
   where p.k is not null
$fn$;

-- asks news-check to look at this stock on its next run, when it has not looked in the last 30 minutes (never waits for it)
create or replace function public.sp_news_want_check(p_symbol text, p_now timestamptz default now()) returns void
language plpgsql security definer set search_path = public as $fn$
begin
  if p_symbol is null or p_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then return; end if;
  if exists (select 1 from public.sp_news where symbol = p_symbol and checked_at > p_now - interval '30 minutes') then return; end if;
  insert into public.sp_news_want (symbol, wanted_at) values (p_symbol, p_now)
  on conflict (symbol) do update set wanted_at = excluded.wanted_at;
  delete from public.sp_news_want where wanted_at < p_now - interval '1 day';
end $fn$;

-- the extra Telegram / banner line. p_html: the message is sent as HTML (headline escaped and linked); otherwise plain text with the link after it.
create or replace function public.sp_news_tg(p_symbol text, p_now timestamptz default now(), p_html boolean default true)
returns text language plpgsql volatile security definer set search_path = public as $fn$
declare v_sym text := upper(btrim(coalesce(p_symbol, ''))); l record; v_lead text; v_head text;
begin
  if v_sym !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then return null; end if;
  if not coalesce((select news_in_alerts from public.pb_settings where id = 1), true) then return null; end if;
  perform public.sp_news_want_check(v_sym, p_now);
  select * into l from public.sp_news_line(v_sym, p_now);
  if not found then return null; end if;
  v_lead := case l.kind when 'good' then '🟢 Good news' when 'bad' then '🔴 Bad news' else '📰 News' end || ' (' || l.age_text || '): ';
  if p_html then
    v_head := case when l.url ~* '^https?://' then '<a href="' || public.sp_news_esc(l.url) || '">' || public.sp_news_esc(l.headline) || '</a>'
                   else public.sp_news_esc(l.headline) end;
    return v_lead || v_head || coalesce(' — ' || public.sp_news_esc(l.src), '');
  end if;
  return v_lead || l.headline || coalesce(' — ' || l.src, '') || case when l.url ~* '^https?://' then ' · ' || l.url else '' end;
end $fn$;

-- a headline as the voice should read it: no links, tags or symbols, about 12 words
create or replace function public.sp_news_voice(p_headline text, p_words int default 12) returns text
language sql immutable set search_path = public as $fn$
  select btrim(regexp_replace(array_to_string((string_to_array(btrim(x.c), ' '))[1:p_words], ' '), '[.,;:\-]+$', ''))
    from (select regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
            replace(replace(coalesce(p_headline, ''), '’', ''''), '‘', ''''),
            'https?://\S+|www\.\S+', ' ', 'g'), '<[^>]*>', ' ', 'g'), '&(amp|lt|gt|quot|#39|#x27);', ' ', 'g'),
            '[^[:alnum:]%''.,[:space:]-]', ' ', 'g'), '\s+', ' ', 'g') c) x
$fn$;

-- the extra sentence the voice says
create or replace function public.sp_news_say(p_symbol text, p_now timestamptz default now())
returns text language plpgsql volatile security definer set search_path = public as $fn$
declare v_sym text := upper(btrim(coalesce(p_symbol, ''))); l record; v_words text;
begin
  if v_sym !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then return null; end if;
  if not coalesce((select news_in_alerts from public.pb_settings where id = 1), true) then return null; end if;
  select * into l from public.sp_news_line(v_sym, p_now);
  if not found then return null; end if;
  if l.kind = 'news' then return 'There is news.'; end if;
  v_words := public.sp_news_voice(l.headline);
  return case l.kind when 'good' then 'Good news' else 'Bad news' end || coalesce(': ' || nullif(v_words, ''), '') || '.';
end $fn$;

-- the one stock a Telegram text is about, or null (a list, or not sure). The first word after the emoji is the usual place; a few
-- messages ("ALARM LIDR", "RUNNER NWGL") put a word before it, so every capital-letter word in the first two lines is looked at, the
-- known non-ticker words are dropped, and only a word that is a real stock we know counts. Two different stocks = not sure = nothing added.
create or replace function public.sp_news_text_symbol(p_text text) returns text
language plpgsql stable security definer set search_path = public as $fn$
declare v_lines text[]; v_first text; v_cands text[] := '{}'; v_c text; v_known text[] := '{}';
  v_stop text[] := array['ALARM','RUNNER','MAG','FAST','MOVE','STOP','HIT','NEW','SINGLE','PATTERN','LARGE','SMALL','PRE','AFT','UPD','RSI','ET','AM','PM',
    'ABCD','VOLUME','WATCH','CHECK','NEED','OMEN','YOUR','OPEN','POSITIONS','NEAR','ALERT','FOMC','CPI','FED','GDP','ETF','SPX','XSP','NOW','ALL','FOR','IT',
    'SO','BIG','TOP','LOW','HIGH','TEST','NEWS','BUY','SELL','SHARES','HOD','LOD','VWAP','EMA','SMA','OTC','USD','AI','ON','IN','OF','TO','THE'];
begin
  select array_agg(btrim(l) order by n) into v_lines
    from (select regexp_replace(x, '<[^>]*>', '', 'g') l, n from unnest(string_to_array(coalesce(p_text, ''), E'\n')) with ordinality t(x, n)) q
   where btrim(l) <> '' and n <= 3;
  if v_lines is null then return null; end if;
  v_lines := v_lines[1:2];
  -- lists and digests are about many stocks
  if v_lines[1] ~ '^[^A-Za-z]*(SINGLE PATTERN|RSI alerts|TOMORROW|NEED OMEN|CHECK YOUR)' then return null; end if;
  v_first := public.tg_line_symbol(v_lines[1]);
  if v_first is not null then v_cands := array[v_first]; end if;
  for v_c in select (regexp_matches(array_to_string(v_lines, ' '), '\m([A-Z]{2,5}(?:\.[A-Z])?)\M', 'g'))[1] loop
    if not (v_c = any (v_stop)) then v_cands := v_cands || v_c; end if;
  end loop;
  select coalesce(array_agg(distinct c), '{}') into v_known from unnest(v_cands) c
   where exists (select 1 from public.sp_news where symbol = c) or exists (select 1 from public.market_symbols where symbol = c)
      or exists (select 1 from public.price_live where symbol = c);
  return case when cardinality(v_known) = 1 then v_known[1] end;
end $fn$;

-- ── 1) the news line on every alert ────────────────────────────────────────────────────────────────
-- Telegram: every row put into telegram_outbox (by any SQL function or edge function). Rows already marked sent (logged, not queued) are left alone.
-- It runs before the tier-square trigger (alphabetical order), which does not mind the extra line.
create or replace function public.tg_outbox_news() returns trigger
language plpgsql security definer set search_path = public as $fn$
declare v_sym text; v_line text;
begin
  begin
    if new.status is null and new.text is not null and new.text !~* '(good|bad) news\s*[:(]|📰 news|there is news' then
      v_sym := public.sp_news_text_symbol(new.text);
      if v_sym is not null then
        v_line := public.sp_news_tg(v_sym, now(), coalesce(new.parse_mode, '') = 'HTML');
        if v_line is not null then new.text := new.text || E'\n' || v_line; end if;
      end if;
    end if;
  exception when others then
    null;   -- news must never hold an alert back
  end;
  return new;
end $fn$;
drop trigger if exists tg_outbox_news on public.telegram_outbox;
create trigger tg_outbox_news before insert on public.telegram_outbox for each row execute function public.tg_outbox_news();

-- voice + banner: every alarm_events row (the symbol is a column, so there is no guessing). The banner gets the Telegram line (the page strips the
-- tags); the voice gets the sentence after the alert words.
create or replace function public.alarm_events_news() returns trigger
language plpgsql security definer set search_path = public as $fn$
declare v_line text; v_say text;
begin
  begin
    if new.symbol is not null and coalesce(new.text, '') !~* '(good|bad) news\s*[:(]|📰 news|there is news' then
      v_line := public.sp_news_tg(new.symbol, now(), true);
      if v_line is not null then
        new.text := new.text || E'\n' || v_line;
        v_say := public.sp_news_say(new.symbol, now());
        if v_say is not null and coalesce(btrim(new.say), '') <> '' then
          new.say := new.say || case when new.say ~ '[.!?]\s*$' then ' ' else '. ' end || v_say;
        end if;
      end if;
    end if;
  exception when others then
    null;
  end;
  return new;
end $fn$;
drop trigger if exists alarm_events_news on public.alarm_events;
create trigger alarm_events_news before insert on public.alarm_events for each row execute function public.alarm_events_news();

-- ── 2) fresh GOOD news on a stock you watch ────────────────────────────────────────────────────────
-- "watch" = Joachim's Watchlist, Single Pattern lists, the on-watch list, today's movers / runners (fast list), a Compare list or an open position.
-- Only the owner's own lists and trades count (another user's watchlist never triggers anything).
create or replace function public.sp_news_watched(p_symbol text, p_owner uuid, p_now timestamptz default now())
returns boolean language sql stable security definer set search_path = public as $fn$
  select exists (select 1 from public.user_watchlist w where w.symbol = p_symbol)
      or exists (select 1 from public.sp_user_watchlist w where w.symbol = p_symbol and w.user_id = p_owner)
      or exists (select 1 from public.jr_watch w where w.symbol = p_symbol and w.user_id = p_owner and w.d = (p_now at time zone 'America/New_York')::date)
      or exists (select 1 from public.single_pattern w where w.symbol = p_symbol)
      or exists (select 1 from public.sp_compare w where w.symbol = p_symbol)
      or exists (select 1 from public.pb_watch w where w.symbol = p_symbol and w.state = 'on')
      or exists (select 1 from public.fast_watch w where w.symbol = p_symbol)
      or exists (select 1 from public.jr_trades t where t.symbol = p_symbol and t.user_id = p_owner and t.deleted_at is null and t.exit is null
                  and t.d >= (p_now at time zone 'America/New_York')::date - 45)
$fn$;

-- looks at one stock's stored news; returns 1 when it sent an alert. Called by the trigger on sp_news after every news-check write.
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
  insert into public.alarm_events (user_id, symbol, fired_at, text, px, say, to_computer) values (v_owner, v_sym, p_now, v_txt, v_px, v_say, true);
  insert into public.telegram_outbox (text, parse_mode) values (v_tg, 'HTML');
  return 1;
end $fn$;

create or replace function public.sp_news_good_trg() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  begin
    perform public.sp_news_good_alert(new.symbol, now());
  exception when others then
    null;   -- a failed alert must never make news-check's save fail
  end;
  return null;
end $fn$;
drop trigger if exists sp_news_good on public.sp_news;
create trigger sp_news_good after insert or update on public.sp_news
  for each row when (coalesce(new.n_good, 0) > 0) execute function public.sp_news_good_trg();

-- ── 3) news-check takes the stocks an alert asked about first ──────────────────────────────────────
-- sp_news_queue as it is (20261249), plus: a stock in sp_news_want (asked for within the last hour) is due when it was last checked before it was asked for.
create or replace function public.sp_news_queue(p_limit integer default 80)
returns table(symbol text, name text)
language sql stable security definer set search_path to 'public'
as $$
  with pool as (
    select m.symbol s, 1 tier, abs(m.chg) mv
      from public.jr_live_scan(p_n => 1000, p_chg_mode => 'both', p_chg => 5, p_min_dollars => 0, p_min_shares => 0) m
     where extract(isodow from now() at time zone 'America/New_York') < 6
       and (now() at time zone 'America/New_York')::time >= time '04:00'
       and (now() at time zone 'America/New_York')::time < time '20:00'
    union all
    select x.symbol, 2, null::numeric from (
      select sp.symbol from single_pattern sp
      union select c.symbol from sp_compare c
      union select split_part(l.key, ':', 4) from sp_live_state l
             where l.key like 'live:' || (now() at time zone 'America/New_York')::date || ':%' and coalesce(l.hits, 0) > 0) x
    union all
    select w.symbol, 3, null::numeric from (
      select a.symbol from user_watchlist a
      union select b.symbol from sp_user_watchlist b
      union select j.symbol from jr_watch j) w
    union all
    select q.symbol, 1, null::numeric from sp_news_want q where q.wanted_at > now() - interval '1 hour'
  ),
  u as (
    select upper(trim(p.s)) s, min(p.tier) tier, max(p.mv) mv from pool p group by 1
  )
  select u.s, ms.name
    from u
    left join sp_news n on n.symbol = u.s
    left join market_symbols ms on ms.symbol = u.s
   where u.s ~ '^[A-Z][A-Z0-9.\-]{0,9}$'
     and (n.symbol is null or n.checked_at < now() - case u.tier when 1 then interval '14 minutes'
                                                                 when 2 then interval '40 minutes'
                                                                 else interval '20 hours' end
          or exists (select 1 from sp_news_want q where q.symbol = u.s and q.wanted_at > now() - interval '1 hour' and n.checked_at < q.wanted_at))
   order by case when u.tier = 1 and n.symbol is null then 0 else u.tier end, n.checked_at nulls first, u.mv desc nulls last, u.s
   limit greatest(0, least(p_limit, 200))
$$;
revoke all on function public.sp_news_queue(integer) from public, anon, authenticated;
grant execute on function public.sp_news_queue(integer) to service_role;

-- ── 4) who may call what: the database itself, never a signed-in user ──────────────────────────────
revoke all on function public.sp_news_esc(text), public.sp_news_cutoff(timestamptz), public.sp_news_line(text, timestamptz),
  public.sp_news_want_check(text, timestamptz), public.sp_news_tg(text, timestamptz, boolean), public.sp_news_voice(text, int),
  public.sp_news_say(text, timestamptz), public.sp_news_text_symbol(text), public.tg_outbox_news(), public.alarm_events_news(),
  public.sp_news_watched(text, uuid, timestamptz), public.sp_news_good_alert(text, timestamptz), public.sp_news_good_trg()
  from public, anon, authenticated;
grant execute on function public.sp_news_esc(text), public.sp_news_cutoff(timestamptz), public.sp_news_line(text, timestamptz),
  public.sp_news_want_check(text, timestamptz), public.sp_news_tg(text, timestamptz, boolean), public.sp_news_voice(text, int),
  public.sp_news_say(text, timestamptz), public.sp_news_text_symbol(text), public.sp_news_watched(text, uuid, timestamptz),
  public.sp_news_good_alert(text, timestamptz) to service_role;

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────────
--    select * from public.sp_news_line('SRFM');                           -- kind, headline, url, src, published, age_text (no row = nothing fresh)
--    select news_in_alerts, news_good_alert from public.pb_settings;     -- true, true
--    select tgname from pg_trigger where tgname in ('tg_outbox_news', 'alarm_events_news', 'sp_news_good');   -- three rows
