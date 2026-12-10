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
