-- Access rules: who may read, write and run what. Safe to run again.
-- Needs the shared server secret in sp_secrets (key 'cron_secret') BEFORE it is applied.
-- Run any later function or cron migration first, or run this file again afterwards, so new HTTP calls get the header.

begin;

do $$
begin
  if not exists (select 1 from public.sp_secrets where key = 'cron_secret' and length(value) >= 32) then
    raise exception 'cron_secret is missing from sp_secrets (set it first)';
  end if;
end $$;

-- True for the server (service key, cron, SQL editor) and for a signed-in admin.
create or replace function public.sp_server_or_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.role(), '') not in ('anon', 'authenticated') or public.sp_is_admin()
$$;

-- ---------------- tables ----------------
do $$
declare
  admin_only constant text[] := array['swing_watchlist','trade_sales','alarms','scanner_watchlist','scanner_alerts','upload_log',
    'omen_flow','omen_daily_summary','options_chain_snapshots','earnings_manual','sector_override','user_watchlist','jr_stage',
    'predictor_runs','rolling_baselines','sync_blocklist'];
  users_read constant text[] := array['jr_symbols','symbol_sectors','level_history','pattern_events','chain_score_history','price_sync_status'];
  tbl text;
  pol record;
begin
  foreach tbl in array admin_only || users_read loop
    execute format('alter table public.%I enable row level security', tbl);
    for pol in select policyname from pg_policies where schemaname = 'public' and tablename = tbl loop
      execute format('drop policy %I on public.%I', pol.policyname, tbl);
    end loop;
    execute format('create policy admin_all on public.%I for all to authenticated using (public.sp_is_admin()) with check (public.sp_is_admin())', tbl);
    execute format('revoke all on public.%I from public, anon', tbl);
    -- TRUNCATE ignores row rules
    execute format('revoke truncate, references, trigger on public.%I from authenticated', tbl);
  end loop;
  foreach tbl in array users_read loop
    execute format('create policy auth_read on public.%I for select to authenticated using (true)', tbl);
  end loop;
end $$;

-- the view now obeys the rules of the table under it
alter view public.jr_stage_v set (security_invoker = true);
revoke all on public.jr_stage_v from public, anon;

-- ---------------- functions the page also calls: check the caller first ----------------
-- The original is renamed to <name>_run and closed; a wrapper with the same signature takes its name.
do $$
begin
  if to_regprocedure('public.tg_feed_run(integer)') is null then
    alter function public.tg_feed(integer) rename to tg_feed_run;
  end if;
  if to_regprocedure('public.sp_options_flow_run(text[])') is null then
    alter function public.sp_options_flow(text[]) rename to sp_options_flow_run;
  end if;
  if to_regprocedure('public.parse_pending_yahoo_prices_run()') is null then
    alter function public.parse_pending_yahoo_prices() rename to parse_pending_yahoo_prices_run;
  end if;
  if to_regprocedure('public.run_pattern_scan_run(text, integer, integer)') is null then
    alter function public.run_pattern_scan(text, integer, integer) rename to run_pattern_scan_run;
  end if;
end $$;

create or replace function public.tg_feed(p_days integer default 9)
returns table(id bigint, at timestamptz, text text)
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if public.sp_server_or_admin() then
    return query select * from public.tg_feed_run(p_days);
  end if;
end $$;

create or replace function public.sp_options_flow(p_syms text[]) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not public.sp_server_or_admin() then
    return null;
  end if;
  return public.sp_options_flow_run(p_syms);
end $$;

create or replace function public.parse_pending_yahoo_prices()
returns table(rows_parsed integer, prices_written integer, daily_summaries_updated integer)
language plpgsql security definer set search_path = public, extensions as $$
begin
  if public.sp_server_or_admin() then
    return query select * from public.parse_pending_yahoo_prices_run();
  end if;
end $$;

create or replace function public.run_pattern_scan(p_source text default 'cron', p_et_hour integer default null, p_lookback integer default 5)
returns text
language plpgsql security definer set search_path = public, extensions set statement_timeout = '60s' as $$
begin
  if not public.sp_server_or_admin() then
    return 'skipped: not allowed';
  end if;
  return public.run_pattern_scan_run(p_source, p_et_hour, p_lookback);
end $$;

do $$
declare fn record;
begin
  for fn in select p.oid::regprocedure as sig, p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('tg_feed','sp_options_flow','parse_pending_yahoo_prices','run_pattern_scan',
        'tg_feed_run','sp_options_flow_run','parse_pending_yahoo_prices_run','run_pattern_scan_run')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn.sig);
    execute format('grant execute on function %s to service_role', fn.sig);
    if fn.proname not like '%\_run' then
      execute format('grant execute on function %s to authenticated', fn.sig);
    end if;
  end loop;
end $$;

-- ---------------- server-only functions (pg_cron runs as the owner, so jobs keep working) ----------------
do $$
declare fn record;
begin
  for fn in select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.proname like 'trigger\_%' or p.proname in ('check_spike_alerts','fast_promote','refresh_single_pattern',
        'refresh_breakout_stats','load_optionable','rank_movers','compute_mover_indicators','compute_cycle_stats',
        'backtest_cycle_batch','run_backtest_all','run_backtest_step','run_cycle_scan','run_cycle_scan_v2',
        'enroll_missing_watchlist_symbols','vol_accum_hist_trim','wl_autofill','tmp_fire_import_sync'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn.sig);
    execute format('grant execute on function %s to service_role', fn.sig);
  end loop;
  -- these run with the caller's own rights, so the table rules decide; only signed-out callers are shut out
  for fn in select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('rebuild_daily_summary_for_date','rebuild_level_history_for_date','update_levels_for_date','delete_options_snapshot')
  loop
    execute format('revoke execute on function %s from public, anon', fn.sig);
    execute format('grant execute on function %s to authenticated, service_role', fn.sig);
  end loop;
end $$;

-- ---------------- server secret on every database -> edge function call ----------------
create or replace function public.cron_headers() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_object('x-cron-secret', value) from public.sp_secrets where key = 'cron_secret'), '{}'::jsonb)
$$;
revoke all on function public.cron_headers() from public, anon, authenticated;

do $$
declare
  fn record;
  job record;
  headers_start constant text := 'jsonb_build_object\(\s*''Content-Type''';
  with_secret constant text := 'public.cron_headers() || jsonb_build_object(''Content-Type''';
begin
  for fn in select p.oid, p.oid::regprocedure as sig, p.prosrc from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.prosrc like '%functions/v1/%'
  loop
    if position('cron_headers()' in fn.prosrc) = 0 then
      execute regexp_replace(pg_get_functiondef(fn.oid), headers_start, with_secret, 'g');
    end if;
    -- anyone able to run one of these would be borrowing the secret
    execute format('revoke execute on function %s from public, anon, authenticated', fn.sig);
    execute format('grant execute on function %s to service_role', fn.sig);
  end loop;

  for job in select jobid, command from cron.job where command like '%functions/v1/%' and position('cron_headers()' in command) = 0 loop
    perform cron.alter_job(job.jobid, command := regexp_replace(job.command, headers_start, with_secret, 'g'));
  end loop;

  -- stop (and undo everything) if any call was written in a shape the rewrite did not catch
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc like '%functions/v1/%'
        and regexp_count(p.prosrc, 'net\.http_(post|get)\s*\(') <> regexp_count(p.prosrc, 'cron_headers\(\)'))
    or exists (select 1 from cron.job where command like '%functions/v1/%'
        and regexp_count(command, 'net\.http_(post|get)\s*\(') <> regexp_count(command, 'cron_headers\(\)')) then
    raise exception 'a server call is missing the secret header; nothing was changed';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;

-- ---------------- read-only checks (run by hand after applying) ----------------
-- 1) signed-out role has no table rights left on the tables handled above (expect 0 rows):
--    select p.tablename from pg_policies p where p.schemaname = 'public' and p.policyname = 'admin_all' and p.tablename <> 'user_settings'   -- older table, not part of this file
--      and has_table_privilege('anon', format('public.%I', p.tablename), 'select,insert,update,delete');
-- 2) signed-out role cannot run the guarded functions (expect 0 rows):
--    select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace
--      and (prosrc like '%functions/v1/%' or proname like 'trigger\_%' or proname like '%\_run')
--      and has_function_privilege('anon', oid, 'execute');
-- 3) every scheduled HTTP call sends the secret (expect 0 rows):
--    select jobname from cron.job where command like '%functions/v1/%' and command not like '%cron_headers()%';
-- 4) jobs still succeed (wait a few minutes):
--    select j.jobname, d.status, count(*) from cron.job_run_details d join cron.job j using (jobid)
--      where d.start_time > now() - interval '15 minutes' group by 1, 2 order by 2, 1;
-- 5) the functions answer 200, not 401 (wait a few minutes):
--    select status_code, count(*) from net._http_response where created > now() - interval '15 minutes' group by 1;
