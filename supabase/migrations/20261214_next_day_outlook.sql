-- STEP 168: next-day outlook in the Single Pattern pop-up — ETF names, daily outlook, thinkorswim uploads, 4:20 PM schedule. Run once in the SQL Editor.
-- Same pattern as xsp_spx_days (STEP 136): one owner, own rows only (RLS).

-- 1) the arrow labels: stock → long ETF / inverse ETF (names only, no ETF data). Editable in the pop-up. Check the names — they were typed from memory.
create table if not exists public.nextday_etf (
  user_id uuid not null default public.sp_owner(),
  symbol text not null,
  long_etf text,
  inverse_etf text,
  updated_at timestamptz not null default now(),
  primary key (user_id, symbol)
);
alter table public.nextday_etf enable row level security;
drop policy if exists own_rows on public.nextday_etf;
create policy own_rows on public.nextday_etf for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.nextday_etf from public, anon;
grant select, insert, update, delete on public.nextday_etf to authenticated;
grant all on public.nextday_etf to service_role;
insert into public.nextday_etf (symbol, long_etf, inverse_etf) values
  ('TSLA', 'TSLL', 'TSLZ'), ('NVDA', 'NVDL', 'NVDS'), ('AAPL', 'AAPU', 'AAPD'), ('AMZN', 'AMZU', 'AMZD'), ('MSFT', 'MSFU', 'MSFD'),
  ('GOOGL', 'GGLL', 'GGLS'), ('META', 'FBL', 'FBS'), ('AMD', 'AMUU', 'AMDD'), ('MU', 'MUU', 'MUD'), ('TSM', 'TSMX', 'TSMZ'),
  ('AVGO', null, null), ('SNDK', null, null), ('SPCX', null, null), ('ANT', null, null)
on conflict do nothing;

-- 2) the outlook of each stock and night (written by the next-day function; the pop-up only reads it)
create table if not exists public.nextday_outlook (
  user_id uuid not null default public.sp_owner(),
  symbol text not null,
  d date not null,
  p_open numeric not null,                           -- probability that the next open is above this close
  p_close numeric not null,                          -- probability that the next close is above this close
  light_open text not null check (light_open in ('green', 'orange', 'red')),
  light_close text not null check (light_close in ('green', 'orange', 'red')),
  reason text,
  event_note text,
  streak_dir text check (streak_dir in ('up', 'down')),
  streak_n int,
  move_pct numeric,
  omen_chg numeric,                                  -- OMEN sentiment change vs the day before (null until the day's OMEN upload is in)
  last10 jsonb,                                      -- the last 10 days: [{ d, up, pct }]
  after_streak jsonb,                                -- { samples, upPct, years }
  flags jsonb,                                       -- { green: [...], red: [...] } — the "unusual" things the server knows
  inputs jsonb,
  source text not null default 'live',
  updated_at timestamptz not null default now(),
  primary key (user_id, symbol, d)
);
alter table public.nextday_outlook enable row level security;
drop policy if exists own_rows on public.nextday_outlook;
create policy own_rows on public.nextday_outlook for select to authenticated using (user_id = auth.uid());
revoke all on public.nextday_outlook from public, anon;
grant select on public.nextday_outlook to authenticated;
grant all on public.nextday_outlook to service_role;

-- 3) one row per day: the 4:20 PM message was sent (once only)
create table if not exists public.nextday_runs (
  user_id uuid not null default public.sp_owner(),
  d date not null,
  sent_420_at timestamptz,
  primary key (user_id, d)
);
alter table public.nextday_runs enable row level security;
drop policy if exists own_rows on public.nextday_runs;
create policy own_rows on public.nextday_runs for select to authenticated using (user_id = auth.uid());
revoke all on public.nextday_runs from public, anon;
grant select on public.nextday_runs to authenticated;
grant all on public.nextday_runs to service_role;

-- 4) thinkorswim "StockAndOptionQuoteFor<SYM>" uploads (TSLA for now): when, which slot, the small summary the pop-up shows, and the full strike list (for the next day's OI change)
create table if not exists public.nextday_uploads (
  user_id uuid not null default public.sp_owner(),
  id bigint generated always as identity,
  symbol text not null,
  d date not null,                                   -- New York trading day of the upload
  slot text not null check (slot in ('midday', 'afternoon', 'close', 'other')),   -- midday 11:30–12:30 · afternoon 14:00–15:30 · close 16:00+ (New York time)
  uploaded_at timestamptz not null default now(),
  file_time text,                                    -- the time written inside the file (thinkorswim's own clock)
  last numeric,
  summary jsonb not null,
  expirations jsonb not null,
  primary key (user_id, id)
);
create index if not exists nextday_uploads_day on public.nextday_uploads (user_id, symbol, d desc, uploaded_at desc);
alter table public.nextday_uploads enable row level security;
drop policy if exists own_rows on public.nextday_uploads;
create policy own_rows on public.nextday_uploads for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.nextday_uploads from public, anon;
grant select, insert, update, delete on public.nextday_uploads to authenticated;
grant all on public.nextday_uploads to service_role;

-- 5) does the thinkorswim put/call help? weight stays 0 until 20 trading days of uploads exist
create table if not exists public.nextday_model (
  user_id uuid primary key default public.sp_owner(),
  tos_weight numeric not null default 0,
  tos_days int not null default 0,
  tos_note text,
  updated_at timestamptz not null default now()
);
alter table public.nextday_model enable row level security;
drop policy if exists own_rows on public.nextday_model;
create policy own_rows on public.nextday_model for select to authenticated using (user_id = auth.uid());
revoke all on public.nextday_model from public, anon;
grant select on public.nextday_model to authenticated;
grant all on public.nextday_model to service_role;

-- 6) schedule. Same pattern as trigger_xsp_spx: the key is read from the existing trigger function, not written here.
create or replace function public.trigger_next_day(p_body jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_key text := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
begin
  return net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/next-day',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := p_body, timeout_milliseconds := 120000);
end $$;
revoke all on function public.trigger_next_day(jsonb) from public, anon, authenticated;

-- pg_cron runs in UTC: both daylight-saving hours are listed, the function only acts in the New York 4:20 PM window.
-- A few tries, because the message is claimed first and goes out only once.
select cron.schedule('next-day-420', '20,24,29 20,21 * * 1-5', $$select public.trigger_next_day()$$);


-- ===================================================================================================================
-- STEP 169: "next 3-5 days" meter, its Telegram signal, and the tier square on every Telegram message. Run in the same SQL Editor session.
-- ===================================================================================================================

-- 7) the meter of each stock and day (written by the outlook35 function; the pop-up only reads the newest row)
create table if not exists public.outlook35 (
  user_id uuid not null default public.sp_owner(),
  symbol text not null,
  d date not null,
  slot text not null,                                -- '9:45 AM' or '3:45 PM' (the check that wrote it last)
  light text not null check (light in ('green', 'orange', 'red')),
  price numeric,
  n int,                                             -- test cases behind the odds
  up5 numeric, avg5 numeric, up3 numeric, avg3 numeric,
  reach3 numeric, reach5 numeric,                    -- % of cases whose highest high in 3 days reached +3% / +5%
  reach_usd numeric, exp_usd numeric,                -- median bounce reach and expected 5-day move, in $ at today's price
  used jsonb, why text, checks jsonb,                -- signals behind the odds, "not enough data" text, the "Check:" list
  conviction text, conv_dir text, conv_k int, conv_families jsonb, conv_n int, conv_up5 numeric,   -- HIGH / MEDIUM / LOW and how many tested signals agree (STEP 170)
  line jsonb,                                        -- the pop-up's Pattern | Candle | Last 3 days line, each with its colour
  facts jsonb, active jsonb, info jsonb,             -- header facts, active signals (counted or not), news info (not tested yet)
  etf_long text, etf_inverse text,
  updated_at timestamptz not null default now(),
  primary key (user_id, symbol, d)
);
alter table public.outlook35 enable row level security;
drop policy if exists own_rows on public.outlook35;
create policy own_rows on public.outlook35 for select to authenticated using (user_id = auth.uid());
revoke all on public.outlook35 from public, anon;
grant select on public.outlook35 to authenticated;
grant all on public.outlook35 to service_role;

-- 8) last light seen per stock (the Telegram message goes out when it CHANGES to green/red) and the once-per-day-per-direction claim
create table if not exists public.outlook35_state (
  user_id uuid not null default public.sp_owner(),
  symbol text not null,
  last_light text not null,
  last_conv text,                                    -- '' / 'up' / 'down': conviction HIGH last seen (STEP 172)
  updated_at timestamptz not null default now(),
  primary key (user_id, symbol)
);
create table if not exists public.outlook35_runs (
  user_id uuid not null default public.sp_owner(),
  symbol text not null,
  d date not null,
  green_at timestamptz,
  red_at timestamptz,
  primary key (user_id, symbol, d)
);
alter table public.outlook35_state enable row level security;
alter table public.outlook35_runs enable row level security;
revoke all on public.outlook35_state, public.outlook35_runs from public, anon, authenticated;
grant all on public.outlook35_state, public.outlook35_runs to service_role;

-- 9) schedule: New York 9:45 AM and 3:45 PM. pg_cron runs in UTC, so both daylight-saving hours are listed; the function only acts inside the New York windows.
create or replace function public.trigger_outlook35(p_body jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_key text := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
begin
  return net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/outlook35',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := p_body, timeout_milliseconds := 120000);
end $$;
revoke all on function public.trigger_outlook35(jsonb) from public, anon, authenticated;
select cron.schedule('outlook35-check', '45,49,54 13,14,19,20 * * 1-5', $$select public.trigger_outlook35()$$);

-- 10) TIER SQUARE on every Telegram message: 🟦 MAG 7+ (sp_compare list 'mag7' = JR_MAG in the page), 🟫 large cap (price $10 or more, the app's own
--     rule in sp_watch_universe / sp_live_candidates, widened to a common-sense 12-month rule in STEP 172), small cap = nothing. These functions are the ONLY place the tier lists live.
create or replace function public.tg_tier(p_symbol text)
returns text language sql stable security definer set search_path = public as $fn$
  -- 🟫 large cap = $10 or more now, OR all three: a close of $10+ in the last 252 trading days, now $3 or more, and that high no more than 5x the current price
  -- (the last two rules keep out reverse splits and collapsed stocks). The 252-row lookup uses the existing index price_history (symbol, trading_date DESC).
  select case
    when exists (select 1 from public.sp_compare where list = 'mag7' and symbol = upper(p_symbol)) then '🟦'
    when x.cur >= 10 or (x.hi >= 10 and x.cur >= 3 and x.hi <= 5 * x.cur) then '🟫'
    else '' end
  from (select
          coalesce((select price from public.market_live where symbol = upper(p_symbol)),
                   (select price from public.price_live where symbol = upper(p_symbol)),
                   (select close from public.price_history where symbol = upper(p_symbol) order by trading_date desc limit 1), 0) as cur,
          coalesce((select max(h.close) from (select close from public.price_history where symbol = upper(p_symbol) order by trading_date desc limit 252) h), 0) as hi) x
$fn$;

-- the ticker a line is about: its first word after emoji, numbering, HTML tags and "WATCH" (same rule as supabase/functions/_shared/tier.js)
create or replace function public.tg_line_symbol(p_line text)
returns text language sql immutable set search_path = public as $fn$
  select case when s = any (array['STOP','WATCH','NEW','NEWS','TEST','CHECK','NEAR','ALERT','FOMC','CPI','FED','GDP','OMEN','ETF','SPX','XSP','NOW','ALL','FOR','IT','SO','BIG','TOP','LOW','HIGH']) then null else s end
  from (select (regexp_match(regexp_replace(regexp_replace(p_line, '<[^>]*>', '', 'g'), '^[^A-Za-z$]*(WATCH\s+)?', ''),
                             '^\$?([A-Z]{1,5}(?:\.[A-Z])?)(?=$|[\s—:+·,\-–])'))[1] as s) t
$fn$;

-- one symbol in the message: square at the end of its first line. Several symbols: at the end of each symbol's line. None: unchanged.
create or replace function public.tg_add_tier(p_text text)
returns text language plpgsql stable security definer set search_path = public as $fn$
declare
  v_lines text[]; v_syms text[]; v_first int; v_distinct int; v_square text; i int;
begin
  if p_text is null or p_text = '' then return p_text; end if;
  v_lines := string_to_array(p_text, E'\n');
  v_syms := array(select public.tg_line_symbol(l) from unnest(v_lines) with ordinality as t(l, n) order by n);
  select count(distinct s), min(n) filter (where s is not null) into v_distinct, v_first from unnest(v_syms) with ordinality as t(s, n);
  for i in 1..coalesce(array_length(v_lines, 1), 0) loop
    if v_syms[i] is null or (v_distinct = 1 and i <> v_first) or v_lines[i] ~ '(🟦|🟫)\s*$' then continue; end if;
    v_square := public.tg_tier(v_syms[i]);
    if v_square <> '' then v_lines[i] := regexp_replace(v_lines[i], '\s+$', '') || '  ' || v_square; end if;
  end loop;
  return array_to_string(v_lines, E'\n');
end $fn$;

-- every row put into telegram_outbox (by any SQL function or edge function) passes through it; a failure never holds a message back
create or replace function public.tg_outbox_tier()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  begin
    new.text := public.tg_add_tier(new.text);
  exception when others then
    null;
  end;
  return new;
end $fn$;
drop trigger if exists tg_outbox_tier on public.telegram_outbox;
create trigger tg_outbox_tier before insert on public.telegram_outbox for each row execute function public.tg_outbox_tier();

revoke all on function public.tg_tier(text), public.tg_line_symbol(text), public.tg_add_tier(text), public.tg_outbox_tier() from public, anon, authenticated;
grant execute on function public.tg_tier(text), public.tg_line_symbol(text), public.tg_add_tier(text) to service_role;
