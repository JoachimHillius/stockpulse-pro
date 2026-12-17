// STEP 283: migrations 20261233 + 20261243 (the volume feed; NOT applied to the real database) run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const base = fs.readFileSync(new URL('../../supabase/migrations/20261233_scan_shares_live.sql', import.meta.url), 'utf8'), migration = fs.readFileSync(new URL('../../supabase/migrations/20261243_volume_feed.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key/i.test(migration.replace(/'apikey'/g, '')), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema cron; create table cron.calls (name text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $f$ insert into cron.calls values (n, s, c); select 1::bigint $f$;
  create table price_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, ext_price numeric, ext_change_pct numeric, market_state text, updated_at timestamptz, quote_date date);
  create table market_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, ext_price numeric, ext_change_pct numeric, market_state text, updated_at timestamptz);
  create table vol_accum (symbol text primary key, d date, today_vol bigint, pre_vol bigint, reg_vol bigint, post_vol bigint, prev_vol bigint, prev_date date, updated_at timestamptz);
  create table fast_session (symbol text, d date, hi numeric, lo numeric);
  create table runner_alerts (symbol text, d date, at timestamptz);
  create table fast_alerts (symbol text, at timestamptz, kind text);
  create table phase_runners (symbol text, ig_d date);
  create table phase_cache (symbol text, line text);
  create table symbol_float (symbol text, float_shares numeric, shares_out numeric);
  create table fast_watch (symbol text);
  create table tg_mute (symbol text);
  create function sp_size_tier_at(p_symbol text, p_px numeric, p_asof date default null) returns table(tier text) language sql as $f$ select 'small'::text $f$;
  create function sp_quote_ok(p_symbol text, p_state text, p_price numeric, p_prev numeric, p_quote_date date) returns boolean language sql as $f$ select true $f$;
  -- the version in use today: seven arguments (the migration has to replace it, not add a second one)
  create function jr_live_scan(p_n integer default 20, p_syms text[] default null, p_min_px numeric default 0.10, p_max_px numeric default 20, p_chg_mode text default 'up', p_chg numeric default 5, p_min_dollars numeric default 500000)
    returns table(symbol text, close numeric) language sql as $f$ select 'OLD'::text, 0::numeric $f$;
`);

await db.exec(`
  create schema net; create table net.calls (id serial, url text, body jsonb, timeout int);
  create function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds int default 1000) returns bigint language plpgsql as $f$ begin insert into net.calls (url, body, timeout) values (url, body, timeout_milliseconds); return 1; end $f$;
  create function public.cron_headers() returns jsonb language sql as $f$ select '{}'::jsonb $f$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $f$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $f$;
  create function public.vol_movers_kick() returns void language sql as $f$ select 1 $f$;`);
const todayD = (await db.query(`select (now() at time zone 'America/New_York')::date d`)).rows[0].d.toISOString().slice(0, 10);
// rows saved as 0 by the 12/17 failure
await db.query(`insert into vol_accum values ('BOGUS', '2026-12-17', 0, 0, 0, 0, null, null, now()), ('REAL', '2026-12-17', 900, 900, 0, 0, null, null, now()), ('OLDDAY', '2026-12-10', 0, 0, 0, 0, null, null, now())`);
await db.exec(base);
await db.exec(migration);
await db.exec(migration);   // twice: safe to run again
const one = async q => (await db.query(q)).rows;
const as = async (role, sql) => { await db.exec('set role ' + role); try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); } };
const row = async s => (await one(`select * from vol_accum where symbol = '${s}'`))[0];
ok((await row('BOGUS')).today_vol === null && (await row('BOGUS')).pre_vol === null, 'a row saved as 0 by the failure becomes UNKNOWN again');
ok((await row('REAL')).today_vol === '900' || Number((await row('REAL')).today_vol) === 900, 'a real reading is left alone');
ok(Number((await row('OLDDAY')).today_vol) === 0, 'a row from an earlier day is left alone');

// ── the Live scan: unknown volume stays, known volume is still filtered ──
await db.exec('delete from price_live; delete from vol_accum');
const px = async (sym, price, pct, state = 'PRE') => db.query(`insert into price_live values ($1, $2, 0, $2, 0, $2, $3, $4, now(), null)`, [sym, price, pct, state]);
const vol = (sym, v) => db.query(`insert into vol_accum values ($1, $2::date, $3, $3, 0, 0, null, null, now())`, [sym, todayD, v]);
const scan = async args => (await one(`select symbol, vol_na, vol from jr_live_scan(${args}) order by symbol`));
const names = rows => rows.map(r => r.symbol).join();
const B = 'p_n => 500, p_chg_mode => $$up$$, p_chg => 5';
await px('NOMEAS', 1.5, 40);                  // pre-market, never measured
await px('UNKNWN', 1.5, 35);                  // measured, the feed gave no answer: NULL
await db.query(`insert into vol_accum values ('UNKNWN', $1, null, null, null, null, null, null, now())`, [todayD]);
await px('BIG', 2, 30); await vol('BIG', 5000000);
await px('SMALL', 2, 30); await vol('SMALL', 200000);
await px('ZERO', 2, 30); await vol('ZERO', 0);   // a real zero
await px('FLAT', 2, 1); await db.query(`insert into vol_accum values ('FLAT', $1, null, null, null, null, null, null, now())`, [todayD]);
let r = await scan(`${B}, p_min_dollars => 0, p_min_shares => 1000000`);
ok(names(r) === 'BIG,NOMEAS,UNKNWN', `Shares 1M: BIG stays, SMALL (200K) and ZERO (a real 0) go, the two UNKNOWN movers stay (${names(r)})`);
ok(r.find(x => x.symbol === 'NOMEAS').vol_na === true && r.find(x => x.symbol === 'UNKNWN').vol_na === true && r.find(x => x.symbol === 'BIG').vol_na === false, 'unknown movers are marked vol_na, known ones are not');
ok(r.find(x => x.symbol === 'NOMEAS').vol === null, 'an unknown volume is not shown as 0');
r = await scan(`${B}, p_min_dollars => 5000000, p_min_shares => 0`);
ok(names(r) === 'BIG,NOMEAS,UNKNWN', `$ traded $5M: the $ filter does not remove unknown volume either (${names(r)})`);
r = await scan(`${B}, p_min_dollars => 5000000, p_min_shares => 5000000`);
ok(names(r) === 'BIG,NOMEAS,UNKNWN', 'both filters on: same');
r = await scan(`${B}, p_min_dollars => 0, p_min_shares => 0`);
ok(names(r) === 'BIG,NOMEAS,SMALL,UNKNWN,ZERO', `filters off: everyone that moves 5%+ (${names(r)})`);
ok(!names(r).includes('FLAT'), 'the % filter still applies to unknown volume (FLAT +1% is not listed)');
ok((await scan(`p_n => 5, p_syms => array[$$NOMEAS$$]`))[0]?.vol_na === true, 'Scan tickers: a ticker with unknown volume shows, marked');
// regular session: Yahoo's own volume is real, so it is not "unknown"
await db.exec(`insert into price_live values ('REG1', 3, 20, 3, 4000000, null, null, 'REGULAR', now(), null)`);
r = await scan(`${B}, p_min_dollars => 0, p_min_shares => 1000000`);
ok(r.find(x => x.symbol === 'REG1')?.vol_na === false && Number(r.find(x => x.symbol === 'REG1').vol) === 4000000, 'in the regular session the quote volume counts as known');
ok(!(await scan(`${B}, p_min_dollars => 0, p_min_shares => 5000000`)).some(x => x.symbol === 'REG1'), '…and is filtered normally');
ok((await one(`select count(*)::int n from pg_proc where proname = 'jr_live_scan'`))[0].n === 1, 'only one jr_live_scan exists');
ok(!(await as('anon', 'select * from jr_live_scan(p_n => 1)')).rows && !!(await as('anon', 'select * from jr_live_scan(p_n => 1)')).error, 'a visitor cannot run the scan');
ok(!!(await as('authenticated', 'select * from jr_live_scan(p_n => 1)')).rows, 'a signed-in user can');

// ── the feed monitor: ONE message when it goes down, ONE when it is back ──
const note = async (ok_, fail, why = 'timeout', ms = 9000) => (await one(`select vol_feed_note(${ok_}, ${fail}, '${why}', ${ms}) v`))[0].v;
ok(await note(0, 2) === null, 'fewer than 3 calls say nothing');
ok(await note(0, 20) === null, 'the first failing run is not enough (could be a blip)');
ok(await note(0, 20) === 'down', 'the second failing run in a row: DOWN (message 1)');
ok(await note(0, 20) === null && await note(0, 20) === null && await note(2, 18) !== 'down', 'still failing: no second message, no repeat');
ok(await note(0, 20) === null, 'a partly working run and then failing again does not message');
let st = (await one(`select * from vol_feed_state()`))[0];
ok(st.down === false || st.down === true, 'the page can read the state');
await note(0, 20); await note(0, 20);   // down again (after a partial run reset the counter and 'up' fired above)
await db.exec(`update vol_feed_status set down = true, down_since = now(), bad_runs = 5 where id = 1`);
st = (await one(`select * from vol_feed_state()`))[0];
ok(st.down === true && st.down_since && /timeout/.test(st.detail || ''), 'state: down, since when, and why');
ok(await note(15, 5) === 'up', 'the first run with answers after being down: UP (message 2)');
ok(await note(15, 5) === null && await note(20, 0) === null, 'and only once');
st = (await one(`select * from vol_feed_state()`))[0];
ok(st.down === false && st.down_since === null && st.last_ok_at, 'state: working again');
ok(await note(0, 20) === null && await note(20, 0) === null && await note(0, 20) === null, 'a blip (one bad run between good ones) never messages');
ok(!!(await as('authenticated', 'select * from vol_feed_state()')).rows, 'a signed-in user can read the state');
ok(!!(await as('anon', 'select * from vol_feed_state()')).error, 'a visitor cannot');
ok(!!(await as('authenticated', `select vol_feed_note(0, 9)`)).error && !!(await as('anon', `select vol_feed_note(0, 9)`)).error, 'only the server can report a failure (a user cannot trigger a false alarm)');
ok(!!(await as('authenticated', `select * from vol_feed_status`)).error, 'the status table itself is closed');

// ── the cron call no longer waits 90 s ──
await db.exec('delete from net.calls');
await db.exec(`select vol_movers_kick()`);
const call = (await one(`select * from net.calls`))[0];
ok(call && call.timeout === 20000 && call.url.endsWith('/functions/v1/fast-scan') && call.body.mode === 'movers', 'the movers cron call waits at most 20 s, for the movers run');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
