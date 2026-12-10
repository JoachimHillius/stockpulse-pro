-- STEP 173: lock price_history against writes with the public anon key. NOT APPLIED — Joachim applies it.
--
-- Why: policies anon_insert_price_history / anon_update_price_history are `true` for anon + authenticated, so anyone
-- holding the public anon key (it is in index.html) could change prices. The only browser write is the Refresh button's
-- rpc('parse_pending_yahoo_prices') (index.html, Refresh step 4). That function ran as the caller (SECURITY INVOKER) and
-- needed those policies. Making it SECURITY DEFINER lets it keep writing without them.
--
-- The function body is NOT changed. Tables it touches: net._http_response (schema-qualified), price_history and
-- omen_daily_summary (both in public, found through the fixed search_path below). Nothing else.

alter function public.parse_pending_yahoo_prices() security definer set search_path = public, pg_temp;

revoke execute on function public.parse_pending_yahoo_prices() from public, anon;
grant execute on function public.parse_pending_yahoo_prices() to authenticated, service_role;

drop policy if exists anon_insert_price_history on public.price_history;
drop policy if exists anon_update_price_history on public.price_history;
-- kept: anon_read_price_history, auth_read, admin_write

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
-- 1) Policies on price_history: expect admin_write, anon_read_price_history, auth_read only (no *_insert_* / *_update_*).
--    select policyname, cmd, roles::text from pg_policies where tablename = 'price_history' order by 1;
-- 2) Function: expect prosecdef = true, proconfig = {search_path=public, pg_temp}, proacl without "=X/postgres" (PUBLIC)
--    and without anon=X/postgres.
--    select p.prosecdef, p.proconfig::text, p.proacl::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public' and p.proname = 'parse_pending_yahoo_prices';
-- 3) Anon can no longer write (expect an error / 0 rows): as anon, `update public.price_history set close = close where false`
--    is allowed but touches nothing; a real update of any row must report 0 rows affected.
