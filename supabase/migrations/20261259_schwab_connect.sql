-- SCHWAB CONNECT (STEP 326). NOT applied by Claude: reviewed first, then run in the SQL Editor. Safe to run again.
-- READ-ONLY market data only: nothing here, and nothing in the code behind it, places, changes or cancels an order.
--
-- 1) public.schwab_tokens: ONE row (id = 1) with the Schwab login: access token (about 30 minutes), refresh token (about 7 days), when each runs out,
--    whether the login works, the last error and the last re-login reminder. Row security is ON and nobody but the server (service role) can read or write it:
--    no grants to anon / authenticated, and no policy. The tokens never go to a browser.
-- 2) public.schwab_oauth_state: the one-time "state" values for the login (made by the server, valid 10 minutes, used once) so a forged callback is refused.
-- 3) the volume-feed monitor remembers WHICH source answered (Schwab or Nasdaq): vol_feed_status.source, shown by vol_feed_state().
-- 4) the cron job: every 20 minutes the server refreshes the access token when under 5 minutes are left, marks the login "disconnected" if Schwab refuses the
--    refresh token, and sends the re-login reminder (Telegram + computer voice) once a day when under 24 hours are left, and once when it has run out.

create table if not exists public.schwab_tokens (
  id int primary key default 1 check (id = 1),
  access_token text,
  access_expires_at timestamptz,
  refresh_token text,
  refresh_expires_at timestamptz,
  connected boolean not null default false,
  last_error text,
  last_error_at timestamptz,
  reminder_kind text check (reminder_kind in ('soon', 'expired')),
  reminder_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.schwab_tokens enable row level security;
revoke all on public.schwab_tokens from public, anon, authenticated;
grant select, insert, update, delete on public.schwab_tokens to service_role;

create table if not exists public.schwab_oauth_state (
  state text primary key,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
alter table public.schwab_oauth_state enable row level security;
revoke all on public.schwab_oauth_state from public, anon, authenticated;
grant select, insert, update, delete on public.schwab_oauth_state to service_role;

-- 3) which source answered
alter table public.vol_feed_status add column if not exists source text;

drop function if exists public.vol_feed_note(int, int, text, int);
create or replace function public.vol_feed_note(p_ok int, p_fail int, p_why text default null, p_ms int default null, p_source text default null)
returns text language plpgsql security definer set search_path to 'public' as $fn$
declare s public.vol_feed_status%rowtype; v text := null;
begin
  insert into public.vol_feed_status (id) values (1) on conflict (id) do nothing;
  select * into s from public.vol_feed_status where id = 1 for update;
  if p_source is not null and coalesce(p_ok, 0) > 0 then   -- the source that answered, even in a pass too small to judge
    update public.vol_feed_status set source = left(p_source, 20) where id = 1; s.source := left(p_source, 20);
  end if;
  if coalesce(p_ok, 0) + coalesce(p_fail, 0) < 3 then return null; end if;   -- too few calls to say anything
  if coalesce(p_ok, 0) = 0 then   -- every call failed
    s.bad_runs := s.bad_runs + 1;
    if s.bad_runs >= 2 and not s.down then s.down := true; s.down_since := now(); v := 'down'; end if;
    s.detail := left(coalesce(p_why, 'no answer'), 120);
  else
    s.bad_runs := 0; s.last_ok_at := now(); s.detail := case when p_ms is not null then 'answers in about ' || p_ms || ' ms' else null end;
    if s.down then s.down := false; s.down_since := null; v := 'up'; end if;
  end if;
  update public.vol_feed_status set down = s.down, down_since = s.down_since, bad_runs = s.bad_runs, last_ok_at = s.last_ok_at, last_run_at = now(), detail = s.detail, updated_at = now() where id = 1;
  return v;
end $fn$;
revoke all on function public.vol_feed_note(int, int, text, int, text) from public, anon, authenticated;
grant execute on function public.vol_feed_note(int, int, text, int, text) to service_role;

drop function if exists public.vol_feed_state();
create function public.vol_feed_state()
returns table(down boolean, down_since timestamptz, last_ok_at timestamptz, detail text, source text)
language sql stable security definer set search_path to 'public' as $fn$
  select f.down, f.down_since, f.last_ok_at, f.detail, f.source from public.vol_feed_status f where f.id = 1
$fn$;
revoke all on function public.vol_feed_state() from public, anon;
grant execute on function public.vol_feed_state() to authenticated, service_role;

-- 4) the cron kick (same way the other jobs call a function: the server's own headers, never typed in here)
create or replace function public.schwab_refresh_kick() returns void
language plpgsql security definer set search_path to 'public' as $fn$
declare v_def text; v_key text; v_url text;
begin
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_def from '(https://[a-z0-9]+\.supabase\.co)');
  if v_key is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/functions/v1/schwab-auth',
    headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body := '{"mode":"refresh"}'::jsonb, timeout_milliseconds := 30000);
end $fn$;
revoke all on function public.schwab_refresh_kick() from public, anon, authenticated;
grant execute on function public.schwab_refresh_kick() to service_role;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'schwab-refresh';
  perform cron.schedule('schwab-refresh', '*/20 * * * *', 'select public.schwab_refresh_kick()');
end $$;

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────────
--    select jobname, schedule from cron.job where jobname = 'schwab-refresh';                                              -- one row, every 20 minutes
--    select relrowsecurity from pg_class where oid = 'public.schwab_tokens'::regclass;                                    -- true
--    select has_table_privilege('authenticated', 'public.schwab_tokens', 'select');                                       -- false
--    select * from public.vol_feed_state();                                                                               -- now with a "source" column
-- After connecting (Settings → Connect Schwab):   select connected, access_expires_at, refresh_expires_at, last_error from public.schwab_tokens;
