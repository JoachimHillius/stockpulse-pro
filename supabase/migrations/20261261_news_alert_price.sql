-- STEP 333: the good / bad news alerts showed a stale price (ANT: "$87.69 · -1.4% vs yesterday" while it trades near $153).
-- Cause: they read only market_live. wide-scan (the writer of market_live) skips every stock that is on the priority scan
-- (watchlist / rsi_universe) -- those are priced into price_live by price-scan instead -- so a stock that moves onto a list
-- keeps its last market_live row for ever.
-- Fix: sp_quote_now() takes the NEWEST row of price_live / market_live (by updated_at), price and % from that same row,
-- the extended-hours price and % in PRE / POST / POSTPOST, and the % from the previous regular close (price_history) when the
-- row has none. A row older than 30 minutes is not a current quote: the alert then says "price not available".
-- Nothing else in the two alert functions changes. NOT applied: Joachim runs it.

create or replace function public.sp_quote_now(p_symbol text, p_now timestamptz default now())
returns table(px numeric, pct numeric, state text, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  with sym as (select upper(btrim(coalesce(p_symbol, ''))) s),
  newest as (
    select l.* from (select symbol, price, change_pct, prev_close, market_state, ext_price, ext_change_pct, updated_at from public.price_live
                     union all
                     select symbol, price, change_pct, prev_close, market_state, ext_price, ext_change_pct, updated_at from public.market_live) l
     where l.symbol = (select s from sym) and l.price is not null and l.updated_at is not null
     order by l.updated_at desc limit 1),
  pick as (
    select n.market_state, n.updated_at,
           case when n.market_state in ('PRE', 'POST', 'POSTPOST') and n.ext_price is not null then n.ext_price else n.price end px,
           case when n.market_state in ('PRE', 'POST', 'POSTPOST') and n.ext_price is not null then n.ext_change_pct else n.change_pct end pct,
           n.prev_close
      from newest n where n.updated_at >= p_now - interval '30 minutes')
  select k.px,
         coalesce(k.pct, case when pc.c > 0 then (k.px - pc.c) / pc.c * 100 end),
         k.market_state, k.updated_at
    from pick k
    left join lateral (select coalesce(
        (select h.close from public.price_history h where h.symbol = (select s from sym) and h.trading_date < (p_now at time zone 'America/New_York')::date and h.close > 0
          order by h.trading_date desc limit 1), nullif(k.prev_close, 0)) c) pc on true;
$$;

create or replace function public.sp_news_good_alert(p_symbol text, p_now timestamptz default now())
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
  if not v_newest then return 0; end if;
  if not public.sp_news_watched(v_sym, v_owner, p_now) then return 0; end if;
  select * into l from public.sp_news_line(v_sym, p_now);
  if not found or l.kind <> 'good' then return 0; end if;
  -- the price right now (pre-market / live / after-hours), never an old row; no current quote -> "price not available"
  select q.px, q.pct into v_px, v_pct from public.sp_quote_now(v_sym, p_now) q;
  v_price := case when v_px is null then 'price not available'
    else '$' || trim_scale(round(v_px, case when v_px < 1 then 4 else 2 end))::text
         || case when v_pct is not null then ' · ' || case when v_pct >= 0 then '+' else '' end || trim_scale(round(v_pct, 1))::text || '% vs yesterday''s close' else '' end end;
  v_words := public.sp_news_voice(l.headline);
  v_txt := v_sym || ' good news: ' || public.sp_news_esc(l.headline) || '.' || case when v_price <> '' then E'\n' || v_price else '' end;
  v_say := v_sym || ' good news: ' || coalesce(nullif(v_words, ''), 'see the headline') || '.';
  v_tg := '🟢 <b>' || v_sym || '</b> good news: ' || case when l.url ~* '^https?://' then '<a href="' || public.sp_news_esc(l.url) || '">' || public.sp_news_esc(l.headline) || '</a>'
                                                          else public.sp_news_esc(l.headline) end
       || coalesce(' — ' || public.sp_news_esc(l.src), '') || case when v_price <> '' then E'\n' || v_price else '' end;
  insert into public.alarm_events (user_id, symbol, fired_at, text, px, say, to_computer, kind) values (v_owner, v_sym, p_now, v_txt, v_px, v_say, true, 'good_news');
  insert into public.telegram_outbox (text, parse_mode) values (v_tg, 'HTML');
  return 1;
end $function$;

create or replace function public.sp_news_bad_alert(p_symbol text, p_now timestamptz default now())
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
  if not v_newest then return 0; end if;
  if not public.sp_news_listed(v_sym, v_owner, p_now) then return 0; end if;
  select * into l from public.sp_news_line(v_sym, p_now);
  if not found or l.kind <> 'bad' then return 0; end if;
  -- the price right now (pre-market / live / after-hours), never an old row; no current quote -> "price not available"
  select q.px, q.pct into v_px, v_pct from public.sp_quote_now(v_sym, p_now) q;
  v_price := case when v_px is null then 'price not available'
    else '$' || trim_scale(round(v_px, case when v_px < 1 then 4 else 2 end))::text
         || case when v_pct is not null then ' · ' || case when v_pct >= 0 then '+' else '' end || trim_scale(round(v_pct, 1))::text || '% vs yesterday''s close' else '' end end;
  v_words := public.sp_news_voice(l.headline);
  v_txt := v_sym || ' bad news: ' || public.sp_news_esc(l.headline) || '.' || case when v_price <> '' then E'\n' || v_price else '' end;
  v_say := v_sym || ' bad news: ' || coalesce(nullif(v_words, ''), 'see the headline') || '.';
  v_tg := '🔴 <b>' || v_sym || '</b> bad news: ' || case when l.url ~* '^https?://' then '<a href="' || public.sp_news_esc(l.url) || '">' || public.sp_news_esc(l.headline) || '</a>'
                                                          else public.sp_news_esc(l.headline) end
       || coalesce(' — ' || public.sp_news_esc(l.src), '') || case when v_price <> '' then E'\n' || v_price else '' end;
  insert into public.alarm_events (user_id, symbol, fired_at, text, px, say, to_computer, kind) values (v_owner, v_sym, p_now, v_txt, v_px, v_say, true, 'bad_news');
  insert into public.telegram_outbox (text, parse_mode) values (v_tg, 'HTML');
  return 1;
end $function$;

revoke all on function public.sp_quote_now(text, timestamptz), public.sp_news_good_alert(text, timestamptz), public.sp_news_bad_alert(text, timestamptz) from public, anon, authenticated;
grant execute on function public.sp_quote_now(text, timestamptz), public.sp_news_good_alert(text, timestamptz), public.sp_news_bad_alert(text, timestamptz) to service_role;
