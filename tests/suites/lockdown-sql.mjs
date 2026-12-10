// Access rules migration, run for real in an in-memory Postgres against made-up stand-ins for the live objects.
// The in-memory Postgres (PGlite) is not a project dependency: it is used from tests/node_modules or the npm cache when present.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const sql = fs.readFileSync(new URL('../../supabase/migrations/20261218_lockdown.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(sql), 'no key or project address written in the migration');

const app = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const pageCalls = [...new Set([...app.matchAll(/\.rpc\(\s*['"]([a-z0-9_]+)|rest\/v1\/rpc\/([a-z0-9_]+)/g)].map((m) => m[1] || m[2]))];
const closed = [...sql.match(/p\.proname like 'trigger[^\n]*[\s\S]*?\)\)\n\s*loop/)[0].matchAll(/'([a-z0-9_]{6,})'/g)].map((m) => m[1]);
const broken = pageCalls.filter((name) => name.startsWith('trigger_') || closed.includes(name) || name.endsWith('_run'));
ok(pageCalls.length > 40 && closed.length > 10 && !broken.length, `none of the ${pageCalls.length} database calls on the page is closed to signed-in users ${broken.join(', ')}`);

const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find((f) => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL behaviour checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }

const TABLES = ['swing_watchlist', 'trade_sales', 'alarms', 'scanner_watchlist', 'scanner_alerts', 'upload_log', 'omen_flow', 'omen_daily_summary',
  'options_chain_snapshots', 'earnings_manual', 'sector_override', 'user_watchlist', 'jr_stage', 'predictor_runs', 'rolling_baselines',
  'sync_blocklist', 'jr_symbols', 'symbol_sectors', 'level_history', 'pattern_events', 'chain_score_history', 'price_sync_status'];
const SHARED = ['jr_symbols', 'symbol_sectors', 'level_history', 'pattern_events', 'chain_score_history', 'price_sync_status'];
const ADMIN = '00000000-0000-0000-0000-000000000001', USER = '00000000-0000-0000-0000-000000000002';
const SERVER = ['check_spike_alerts', 'fast_promote', 'wl_autofill', 'tmp_fire_import_sync', 'trigger_wide_scan', 'compute_mover_indicators'];
const call = (name) => `perform net.http_post(url := 'https://testproject.supabase.co/functions/v1/${name}', headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb)`;

const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create schema auth; create schema net; create schema cron; create schema extensions;
  grant usage on schema auth to anon, authenticated, service_role;
  create function auth.role() returns text language sql stable as $f$ select nullif(current_setting('request.jwt.claim.role', true), '') $f$;
  create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
  create table sp_profiles (id uuid, role text, status text);
  insert into sp_profiles values ('${ADMIN}', 'admin', 'active'), ('${USER}', 'user', 'active');
  create function sp_is_admin() returns boolean language sql stable security definer set search_path = public as $f$ select exists (select 1 from sp_profiles where id = auth.uid() and role = 'admin' and status = 'active') $f$;
  create table sp_secrets (key text primary key, value text);
  revoke all on sp_secrets from anon, authenticated;
  create table net.calls (url text, headers jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int default 0) returns bigint language sql as 'insert into net.calls values (url, headers); select 1::bigint';
  create table cron.job (jobid serial, jobname text, command text);
  create function cron.schedule(text, text, text) returns bigint language sql as 'insert into cron.job (jobname, command) values ($1, $3) returning jobid::bigint';
  create table price_live (symbol text, change_pct numeric, ext_change_pct numeric, market_state text, quote_date date, updated_at timestamptz);
  create table sp_compare (symbol text, list text); create table nextday_etf (symbol text, long_etf text, inverse_etf text, updated_at timestamptz);
  create function sp_is_trading_day(p_d date) returns boolean language sql as 'select true';
  create function cron.alter_job(job_id int, command text) returns void language sql as 'update cron.job j set command = $2 where j.jobid = $1';
  ${TABLES.map((t) => `create table ${t} (v int); insert into ${t} values (1); alter table ${t} enable row level security; create policy open_all on ${t} for all using (true) with check (true);`).join('\n')}
  create view jr_stage_v as select * from jr_stage;
  create function tg_feed(p_days integer default 9) returns table(id bigint, at timestamptz, text text) language sql stable security definer set search_path = public as $f$ select 1::bigint, now(), 'made-up'::text $f$;
  create function sp_options_flow(p_syms text[]) returns jsonb language sql stable security definer as $f$ select jsonb_build_object('n', count(*)) from omen_flow $f$;
  create function parse_pending_yahoo_prices() returns table(rows_parsed integer, prices_written integer, daily_summaries_updated integer) language plpgsql security definer as $f$ begin return query select 1, 1, 1; end $f$;
  create function run_pattern_scan(p_source text default 'cron', p_et_hour integer default null, p_lookback integer default 5) returns text language plpgsql security definer as $f$ begin insert into pattern_events values (2); return 'scanned'; end $f$;
  ${SERVER.map((n) => `create function ${n}() returns void language plpgsql security definer as $f$ begin ${n === 'trigger_wide_scan' ? call('wide-scan') : n === 'check_spike_alerts' ? call('telegram-outbox') : 'null'}; end $f$;`).join('\n')}
  create function vol_movers_kick() returns void language plpgsql security definer as $f$ begin ${call('fast-scan')}; end $f$;
  create function update_levels_for_date() returns void language sql as 'insert into level_history values (3)';
  insert into cron.job (jobname, command) values ('price-scan', $c$select net.http_post(url := 'https://testproject.supabase.co/functions/v1/price-scan', headers := jsonb_build_object('Content-Type', 'application/json'), body := '{}'::jsonb)$c$), ('plain', 'select wl_autofill()');
`);

// run `statement` the way a request would: signed out, signed-in user, signed-in admin, or the server (service key)
const as = async (who, statement) => {
  const role = { anon: 'anon', user: 'authenticated', admin: 'authenticated', server: 'service_role' }[who];
  await db.exec(`set request.jwt.claim.role = '${role}'; set request.jwt.claim.sub = '${who === 'admin' ? ADMIN : who === 'user' ? USER : ''}'; set role ${role};`);
  try { return { rows: (await db.query(statement)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec("reset role; set request.jwt.claim.role = ''; set request.jwt.claim.sub = '';"); }
};
const count = async (who, table) => { const r = await as(who, `select count(*)::int n from ${table}`); return r.error ? 'denied' : r.rows[0].n; };

// the migration that adds a server call runs BEFORE this one, so its call has to pick up the header
await db.exec(fs.readFileSync(new URL('../../supabase/migrations/20261217_mag7_breadth.sql', import.meta.url), 'utf8'));
try { await db.exec(sql); ok(false, 'without the stored secret the migration refuses to run'); }
catch (e) { ok(/cron_secret is missing/.test(e.message), 'without the stored secret the migration refuses to run'); await db.exec('rollback'); }
await db.exec(`insert into sp_secrets values ('cron_secret', '${'test-only-'.repeat(4)}')`);
await db.exec(sql);
await db.exec(sql);
ok(true, 'applies, and applies a second time');

const bad = [];
for (const t of TABLES) {
  const shared = SHARED.includes(t);
  if (await count('anon', t) !== 'denied') bad.push(t + ': signed out can read');
  if ((await count('user', t) > 0) !== shared) bad.push(t + ': wrong read for a user');
  if (!(await as('user', `insert into ${t} values (9)`)).error) bad.push(t + ': a user can write');
  const changed = await as('user', `update ${t} set v = 7 returning v`);
  if (!changed.error && changed.rows.length) bad.push(t + ': a user can change rows');
  if ((await as('admin', `insert into ${t} values (9)`)).error) bad.push(t + ': admin cannot write');
  if ((await as('server', `insert into ${t} values (9)`)).error) bad.push(t + ': server cannot write');
  if (!(await count('admin', t) > 0)) bad.push(t + ': admin cannot read');
}
ok(!bad.length, `all ${TABLES.length} tables: signed out nothing, users read only the shared ones, admin and server read and write ${bad.join('; ')}`);
ok(await count('anon', 'jr_stage_v') === 'denied' && await count('user', 'jr_stage_v') === 0 && await count('admin', 'jr_stage_v') > 0, 'the view follows the table: admin only');

const feed = async (who) => { const r = await as(who, 'select * from tg_feed()'); return r.error ? 'denied' : r.rows.length; };
ok(await feed('anon') === 'denied' && await feed('user') === 0 && await feed('admin') === 1 && await feed('server') === 1, 'message feed: admin and server only');
const flow = async (who) => (await as(who, "select sp_options_flow(array['X']) j")).rows?.[0].j ?? null;
ok(await flow('anon') === null && await flow('user') === null && await flow('admin') !== null && await flow('server') !== null, 'options flow function: admin and server only');
const before = (await db.query('select count(*)::int n from pattern_events')).rows[0].n;
const scan = async (who) => (await as(who, "select run_pattern_scan('page') r")).rows?.[0].r ?? 'denied';
ok(await scan('anon') === 'denied' && await scan('user') === 'skipped: not allowed' && (await db.query('select count(*)::int n from pattern_events')).rows[0].n === before, 'pattern scan: a user or visitor changes nothing');
ok(await scan('admin') === 'scanned' && (await db.query("select run_pattern_scan() r")).rows[0].r === 'scanned', 'pattern scan: admin and the scheduled job still run it');
ok((await as('user', 'select * from parse_pending_yahoo_prices()')).rows.length === 0 && (await db.query('select * from parse_pending_yahoo_prices()')).rows.length === 1, 'price parser: nothing for a user, runs for the scheduled job');
ok((await as('user', 'select * from tg_feed_run(9)')).error && (await as('admin', "select sp_options_flow_run(array['X'])")).error, 'the renamed originals cannot be called from outside');

const open = [];
for (const n of [...SERVER, 'vol_movers_kick', 'cron_headers']) for (const who of ['anon', 'user']) if (!(await as(who, `select ${n}()`)).error) open.push(`${n} (${who})`);
ok(!open.length, 'server-only functions cannot be run by a visitor or user ' + open.join(', '));
ok(!(await as('server', 'select compute_mover_indicators()')).error, 'the server can still run them');
ok((await as('anon', 'select update_levels_for_date()')).error && (await as('user', 'select update_levels_for_date()')).error && !(await as('admin', 'select update_levels_for_date()')).error, 'level rebuild: admin only through the table rules');

await db.exec('delete from net.calls');
await db.exec('select trigger_wide_scan(); select check_spike_alerts(); select vol_movers_kick();');
await db.exec((await db.query("select command from cron.job where jobname = 'price-scan'")).rows[0].command);
const calls = (await db.query('select headers from net.calls')).rows;
ok(calls.length === 4 && calls.every((c) => c.headers['x-cron-secret'] && c.headers['Content-Type']), 'database and scheduled calls all send the secret header');
const jobs = (await db.query('select command from cron.job order by jobid')).rows;
ok((jobs[0].command.match(/cron_headers/g) || []).length === 1 && jobs[1].command === 'select wl_autofill()', 'header added once; other jobs untouched');
const breadth = (await db.query("select prosrc from pg_proc where proname = 'mag7_breadth_alert'")).rows[0].prosrc;
ok(/public\.cron_headers\(\) \|\| jsonb_build_object\('Content-Type'/.test(breadth) && (await as('user', 'select mag7_breadth_alert()')).error, 'the breadth alert from the earlier migration sends the secret and stays server-only');

process.exit(fails ? 1 : 0);
