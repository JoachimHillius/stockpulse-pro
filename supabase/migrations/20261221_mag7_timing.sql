-- "Best time" for the MAG 7+ stocks: the 30-minute windows (New York time) with the biggest usual move, written nightly by
-- the mag7-timing server function. Signed-in users read; only the server writes.
create table if not exists public.mag7_timing (
  symbol text not null,
  window_start time not null,
  window_end time not null,
  rank smallint not null check (rank between 1 and 5),
  avg_move_pct numeric not null,
  median_move_pct numeric not null,
  up_pct numeric not null,
  vol_share numeric,   -- empty = no volume reported for that window
  days integer not null,
  computed_at timestamptz not null default now(),
  primary key (symbol, rank)
);
alter table public.mag7_timing enable row level security;
revoke all on public.mag7_timing from public, anon, authenticated;
grant select on public.mag7_timing to authenticated;
grant all on public.mag7_timing to service_role;
drop policy if exists auth_read on public.mag7_timing;
create policy auth_read on public.mag7_timing for select to authenticated using (true);

-- 8:30 PM New York is 00:30 UTC in summer and 01:30 UTC in winter. The job runs at both; only the one that lands on 8 PM
-- New York time, on a trading day, does anything. The address and key are read from the existing price trigger, not written here.
create or replace function public.trigger_mag7_timing()
returns bigint language plpgsql security definer set search_path = public as $fn$
declare
  v_ny timestamp := now() at time zone 'America/New_York';
  v_def text;
  v_url text;
  v_key text;
begin
  if extract(hour from v_ny) <> 20 or extract(isodow from v_ny) > 5
     or exists (select 1 from public.us_market_holidays h where h.d = v_ny::date) then
    return null;
  end if;
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_url := substring(v_def from 'https://[a-z0-9]+\.supabase\.co');
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  return net.http_post(url := v_url || '/functions/v1/mag7-timing',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{}'::jsonb, timeout_milliseconds := 150000);
end
$fn$;
revoke all on function public.trigger_mag7_timing() from public, anon, authenticated;

-- Tuesday–Saturday UTC = Monday–Friday evening in New York.
select cron.schedule('mag7-timing', '30 0,1 * * 2-6', $job$select public.trigger_mag7_timing()$job$);
