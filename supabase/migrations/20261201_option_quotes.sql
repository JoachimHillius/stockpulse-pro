-- STEP 287 — RECORD-ONLY. Do NOT apply from this repo; it is reviewed and applied separately.
-- Price of the exact option contract for every open Journal option trade, refreshed by the option-quotes edge function.
-- No keys, tokens or URLs of secrets in this file (the cron helper reads the existing key at run time, like sp_tg_flush does).

create table if not exists public.option_quotes (
  symbol       text        not null,
  expiry       date        not null,
  opt_type     text        not null check (opt_type in ('call', 'put')),
  strike       numeric     not null,
  bid          numeric,
  ask          numeric,
  last         numeric,
  price        numeric,                 -- mid of bid / ask, else the last trade
  price_source text,                    -- 'mid' | 'last'
  quote_time   timestamptz,             -- time of the last trade
  updated_at   timestamptz not null default now(),
  primary key (symbol, expiry, opt_type, strike)
);
alter table public.option_quotes enable row level security;
-- market data, not personal: any signed-in user may read it; only the edge function (service role) writes
drop policy if exists option_quotes_read on public.option_quotes;
create policy option_quotes_read on public.option_quotes for select to authenticated using (true);

-- fires the edge function if any open option trade exists; weekdays 9:30 AM - 4:15 PM New York time unless forced
create or replace function public.option_quotes_refresh(p_force boolean default false) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_now timestamp := now() at time zone 'America/New_York';
  v_key text;
begin
  if not p_force and (extract(isodow from v_now) > 5 or v_now::time < '09:30' or v_now::time > '16:15') then return 0; end if;
  if not exists (select 1 from jr_trades where kind = 'option' and exit is null and expiry >= v_now::date) then return 0; end if;
  v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
  perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/option-quotes',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
  return 1;
end $$;
revoke all on function public.option_quotes_refresh(boolean) from public, anon, authenticated;

-- every 15 minutes across the UTC hours that can hold 9:30-16:15 New York time (EST and EDT); the function above decides
select cron.schedule('option-quotes-a', '*/15 13-21 * * 1-5', 'select public.option_quotes_refresh();');
