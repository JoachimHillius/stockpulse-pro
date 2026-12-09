-- ALREADY APPLIED — do not run again. (STEP 162: run in the Supabase SQL Editor.)
-- 1) coverage_symbols: stocks enrolled for daily prices by the coverage-sync function. get_sync_universe() now includes them
--    (sync-price-history only loads symbols that get_sync_universe() returns — a pending row in price_sync_status alone is not enough).
-- 2) coverage_backfill: the slow-load queue for older stocks with no daily prices. coverage_state: its pause / back-off.
-- 3) Cron: coverage-sync every 10 minutes (weekdays 4 AM–8 PM ET; the function checks New York time) · wide-scan symbol-list refresh daily at 07:30 UTC (before 4 AM ET).

create table if not exists public.coverage_symbols (
  symbol text primary key,
  reason text,                                   -- hot_list · fast_watch · traded_250k · backfill
  enrolled_at timestamptz not null default now(),
  last_trigger_at timestamptz not null default now()
);
create table if not exists public.coverage_backfill (
  symbol text primary key,
  dollars numeric,                               -- $ traded when queued; biggest first
  queued_at timestamptz not null default now(),
  enrolled_at timestamptz                        -- set when the symbol was handed to the price sync
);
create table if not exists public.coverage_state (
  id int primary key check (id = 1),
  paused_until timestamptz,
  backoff_minutes int not null default 0,
  updated_at timestamptz not null default now()
);
insert into public.coverage_state (id) values (1) on conflict do nothing;

-- internal tables: only the service role (edge functions) reads and writes
alter table public.coverage_symbols enable row level security;
alter table public.coverage_backfill enable row level security;
alter table public.coverage_state enable row level security;
revoke all on public.coverage_symbols, public.coverage_backfill, public.coverage_state from anon, authenticated;
grant all on public.coverage_symbols, public.coverage_backfill, public.coverage_state to service_role;

create or replace function public.get_sync_universe(p_omen_days integer default 30)
returns table(symbol text) language sql stable as $function$
  select distinct s from (
    select symbol from scanner_watchlist
    union select symbol from user_watchlist
    union select symbol from sp_user_watchlist
    union select symbol from swing_watchlist
    union select symbol from trade_sales
    union select symbol from sp_compare
    union select symbol from omen_daily_summary where trading_date >= current_date - p_omen_days
    union select symbol from public.coverage_symbols
    union select unnest(array['SPY','QQQ','IWM','DIA'])
  ) t(s)
  where s is not null and s ~ '^[A-Z]{1,6}$' and s not in (select symbol from public.sync_blocklist);
$function$;

-- cron helpers: same pattern as float_sync_kick (the key is read from an existing function, never written here)
create or replace function public.coverage_sync_kick() returns void
language plpgsql security definer set search_path to 'public' as $$
declare v_key text;
begin
  v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
  perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/coverage-sync',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key),
    body := '{"mode":"auto"}'::jsonb, timeout_milliseconds := 55000);
end $$;
revoke all on function public.coverage_sync_kick() from public, anon, authenticated;

create or replace function public.wide_scan_refresh_kick() returns void
language plpgsql security definer set search_path to 'public' as $$
declare v_key text;
begin
  v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
  perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/wide-scan',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key),
    body := '{"refresh_symbols":true}'::jsonb, timeout_milliseconds := 55000);
end $$;
revoke all on function public.wide_scan_refresh_kick() from public, anon, authenticated;

-- UTC covers both daylight-saving offsets; the function itself only acts 4 AM–8 PM New York time on weekdays
select cron.schedule('coverage-sync-a', '*/10 8-23 * * 1-5', 'select public.coverage_sync_kick()');
select cron.schedule('coverage-sync-b', '*/10 0-1 * * 2-6', 'select public.coverage_sync_kick()');
select cron.schedule('wide-scan-refresh', '30 7 * * 1-5', 'select public.wide_scan_refresh_kick()');
