// STEP 281: migration 20261239 (final 4 PM closes + fast 5-minute list; NOT applied to the real database) run in an in-memory Postgres (PGlite)
// against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const read = f => fs.readFileSync(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8');
const migration = read('20261239_close_final_5m_fast.sql');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema net; create table net.calls (url text, headers jsonb, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $$ insert into net.calls values (url, headers, body); select 1::bigint $$;
  create schema cron; create table cron.job (jobid serial, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c); select 1::bigint $$;
  create function cron.unschedule(id bigint) returns boolean language sql as $$ delete from cron.job where jobid = id; select true $$;
  create function public.sp_is_admin() returns boolean language sql stable as $$ select true $$;
  create function public.cron_headers() returns jsonb language sql as $$ select '{"x-cron-secret":"fake"}'::jsonb $$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $$;
  create table public.market_symbols (symbol text primary key);
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint, unique (symbol, trading_date));
  create table public.sp_compare (symbol text, list text);
  create table public.symbol_float (symbol text primary key, float_shares numeric, shares_out numeric);
  create table public.runner_alerts (symbol text, d date);
  create table public.fast_alerts (symbol text, at timestamptz);
  create table public.price_live (symbol text primary key, price numeric, prev_close numeric, quote_date date);
  create table public.price_sync_status (symbol text primary key, last_synced_at timestamptz, last_status text, latest_date date, error_message text, fail_streak integer);
  grant usage on schema public to anon, authenticated;`);
await db.exec(read('20261229_bars_15m.sql'));
await db.exec(read('20261234_runner_playbook.sql'));
// the real runner_day_rows needs full price bars; a stand-in with the same signature reads made-up runner days instead
await db.exec(`
  create table public.fake_runner (symbol text, d date);
  create or replace function public.runner_day_rows(p_from date, p_symbol text default null, p_runner_symbols_only boolean default false)
  returns table (symbol text, d date, idx integer, prev_close numeric, o numeric, h numeric, l numeric, c numeric, v bigint, dollars numeric, hi_pct numeric, close_pct numeric, is_runner boolean)
  language sql stable as $$ select f.symbol, f.d, null::integer, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric, null::bigint, null::numeric, null::numeric, null::numeric, true
    from fake_runner f where f.d >= p_from and (p_symbol is null or f.symbol = p_symbol) $$;`);
await db.exec(migration);
ok(true, 'migration 20261239 runs on the stand-ins without errors');

// ======================================================= PART A — the reset
const q = async (sql, args) => (await db.query(sql, args)).rows;
await db.exec(`insert into price_history (symbol, trading_date, open, high, low, close, volume) values ('SPY', '2026-12-14', 1, 2, 1, 1, 1), ('SPY', '2026-12-15', 1, 2, 1, 1, 1)`);
const seed = async rows => { await db.exec('delete from price_sync_status'); for (const r of rows) await db.query(`insert into price_sync_status values ($1,$2,$3,$4,$5,$6)`, [r.s, r.at ?? null, r.st ?? 'success', r.latest ?? null, r.msg ?? null, r.fs ?? 0]); };
const status = async () => Object.fromEntries((await q(`select symbol, last_status from price_sync_status order by 1`)).map(r => [r.symbol, r.last_status]));
// winter: 16:05 New York = 21:05 UTC. cut = 2026-12-15 21:05Z
const rows = [
  { s: 'INTRA', at: '2026-12-15T18:00:00Z', latest: '2026-12-15' },            // synced at 1 PM → close may be intraday
  { s: 'LATE1', at: '2026-12-15T20:59:00Z', latest: '2026-12-15' },            // 15:59 → still before the close
  { s: 'EDGE1', at: '2026-12-15T21:04:59Z', latest: '2026-12-15' },            // one second before 16:05
  { s: 'EDGE2', at: '2026-12-15T21:05:00Z', latest: '2026-12-15' },            // exactly 16:05 → final
  { s: 'FINAL', at: '2026-12-15T21:30:00Z', latest: '2026-12-15' },            // after the close → final, never again
  { s: 'LIVEQ', at: '2026-12-15T21:30:00Z', latest: '2026-12-15', msg: 'live_quote' },   // a live quote, not the daily bar
  { s: 'PARTD', at: '2026-12-15T22:00:00Z', latest: '2026-12-14', st: 'partial' },       // partial: no bar for the day yet
  { s: 'PARTT', at: '2026-12-15T19:00:00Z', latest: '2026-12-15', st: 'partial' },       // partial for today, written before the close
  { s: 'PARTF', at: '2026-12-15T22:00:00Z', latest: '2026-12-15', st: 'partial' },       // partial for today but already synced after the close → done
  { s: 'NEVER', latest: null },                                                           // never synced
  { s: 'DEAD', at: '2026-12-15T10:00:00Z', latest: '2026-12-14', st: 'error', fs: 5 },    // dead symbol stays skipped
  { s: 'ERR2', at: '2026-12-15T10:00:00Z', latest: '2026-12-14', st: 'error', fs: 2 },    // error with a low streak is retried
  { s: 'WAIT', at: '2026-12-15T10:00:00Z', latest: '2026-12-14', st: 'pending' }];       // already queued
await seed(rows);
let n = (await q(`select daily_price_sync_reset('2026-12-15T21:06:00Z') n`))[0].n;
let st = await status();
const queued = ['INTRA', 'LATE1', 'EDGE1', 'LIVEQ', 'PARTD', 'PARTT', 'NEVER', 'ERR2'], kept = ['EDGE2', 'FINAL', 'PARTF', 'DEAD'];
ok(queued.every(s => st[s] === 'pending'), `16:06 New York: re-queued ${queued.join(', ')}`);
ok(st.EDGE2 === 'success' && st.FINAL === 'success' && st.PARTF === 'partial' && st.DEAD === 'error', `16:06: left alone: synced at/after 16:05 (${kept.join(', ')})`);
ok(n === queued.length, `16:06: counted ${n} changed rows (WAIT was already pending)`);
n = (await q(`select daily_price_sync_reset('2026-12-15T21:07:00Z') n`))[0].n;
ok(n === 0, `a second run in the same window changes nothing (${n}): every symbol is queued once`);
// the sync would now run: pending rows get a fresh last_synced_at after 16:05
await db.exec(`update price_sync_status set last_status = 'success', last_synced_at = '2026-12-15T21:20:00Z', latest_date = '2026-12-15', error_message = null where last_status = 'pending'`);
n = (await q(`select daily_price_sync_reset('2026-12-15T23:01:00Z') n`))[0].n;
ok(n === 0, `18:01: everything already has its final close → nothing re-queued (${n})`);
await db.exec(`update price_sync_status set last_status = 'partial', latest_date = '2026-12-14' where symbol = 'WAIT'`);
n = (await q(`select daily_price_sync_reset('2026-12-16T01:02:00Z') n`))[0].n;
ok(n === 1 && (await status()).WAIT === 'pending', `20:02: a symbol that still has no bar for the day is asked again (${n})`);
// times outside the windows, weekend, session not over
await seed(rows);
const none = async (t, why) => ok((await q(`select daily_price_sync_reset($1::timestamptz) n`, [t]))[0].n === 0 && Object.values(await status()).filter(v => v === 'pending').length === 1, why);
await none('2026-12-15T15:00:00Z', '10:00 New York: nothing (not a run time, and the session is not over)');
await none('2026-12-15T21:20:00Z', '16:20 New York: not a run time → nothing');
await none('2026-12-19T21:06:00Z', 'Saturday 16:06 → nothing');
// after midnight New York: "today" is the last trading day (SPY's newest date), not the calendar date
await seed(rows);
n = (await q(`select daily_price_sync_reset('2026-12-16T21:06:00Z') n`))[0].n;   // Wed 16:06, but SPY has no 12-16 bar yet: still finishing 12-15
ok(n === queued.length && (await status()).INTRA === 'pending', `no bar for the new calendar day yet → the reset still finishes the last trading day (${n})`);
await db.exec(`insert into price_history values ('SPY', '2026-12-16', 1, 2, 1, 1, 1)`);
await seed(rows.map(r => ({ ...r, at: r.at && r.at.replace('2026-12-15', '2026-12-16'), latest: r.latest && r.latest.replace('2026-12-15', '2026-12-16') })));
n = (await q(`select daily_price_sync_reset('2026-12-16T21:06:00Z') n`))[0].n;
ok(n > 0, `once SPY has the 12-16 bar, 12-16 is the day being closed (${n} queued)`);
await db.exec(`delete from price_history where symbol = 'SPY' and trading_date = '2026-12-16'`);
// summer time: 16:05 New York = 20:05 UTC
await db.exec(`delete from price_history where symbol = 'SPY'; insert into price_history values ('SPY', '2026-07-15', 1, 2, 1, 1, 1)`);
await seed([{ s: 'SUMI', at: '2026-07-15T19:30:00Z', latest: '2026-07-15' }, { s: 'SUMF', at: '2026-07-15T20:10:00Z', latest: '2026-07-15' }]);
ok((await q(`select daily_price_sync_reset('2026-07-15T20:04:00Z') n`))[0].n === 0, 'summer 16:04 New York (20:04 UTC) → too early, nothing');
n = (await q(`select daily_price_sync_reset('2026-07-15T20:06:00Z') n`))[0].n; st = await status();
ok(n === 1 && st.SUMI === 'pending' && st.SUMF === 'success', `summer 16:06 New York (20:06 UTC): intraday sync re-queued, after-close sync left (${n})`);
ok(!/cron\.(schedule|unschedule)/.test(migration), 'the migration schedules / unschedules no cron job');

// ======================================================= PART B — keep_days stored, bars_5m_list is fast
await db.exec(`delete from price_history; delete from price_sync_status;`);
const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15'];
for (const d of days) await db.query(`insert into price_history values ('SPY', $1, 1, 2, 1, 1, 1)`, [d]);
await db.exec(`
  insert into fake_runner values ('RUNA', '2026-12-04'), ('RUNA', '2026-12-10'), ('RUNB', '2026-12-15');
  insert into runner_alerts values ('ALRT', '2026-12-15');
  insert into fast_alerts values ('FAST', '2026-12-15T15:00:00Z');
  delete from bars_5m_state;
  insert into bars_5m_state (symbol, active, last_ok, last_try) values ('OLDX', true, '2026-12-10T10:00:00Z', null);`);
const NOW = '2026-12-16T05:00:00Z';
const old = async s => (await q(`select to_char(d, 'YYYY-MM-DD') d from unnest(bars_5m_keep_days($1, $2::timestamptz)) d order by 1`, [s, NOW])).map(r => r.d);
const all = Object.fromEntries((await q(`select symbol, keep_days from bars_5m_keep_days_all($1::timestamptz)`, [NOW])).map(r => [r.symbol, r.keep_days.map(x => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).slice(0, 10)))]));
for (const s of ['RUNA', 'RUNB', 'ALRT', 'FAST']) ok(JSON.stringify(all[s]) === JSON.stringify(await old(s)), `keep_days for ${s} (one pass) = the old per-symbol result: ${all[s]?.join(' ')}`);
ok(Object.keys(all).sort().join() === 'ALRT,FAST,RUNA,RUNB', 'one pass covers exactly the runner / alert symbols');
// the universe refresh runs on the real clock (it has no clock argument), so the runner / alert days must be recent in REAL time or this check fails a few days after it was written
await db.exec(`update fake_runner set d = (now() at time zone 'America/New_York')::date; update runner_alerts set d = (now() at time zone 'America/New_York')::date; update fast_alerts set at = now() - interval '1 hour'`);
const act = await q(`select bars_5m_universe_refresh() n`);
ok(act[0].n === 4, `universe refresh: ${act[0].n} active symbols (OLDX dropped out)`);
const stRows = Object.fromEntries((await q(`select symbol, active, keep_days_at is not null as at, array_length(keep_days, 1) n from bars_5m_state`)).map(r => [r.symbol, r]));
ok(stRows.RUNA.n > 0 && stRows.RUNA.at && stRows.RUNB.n > 0 && !stRows.OLDX.active, `keep_days stored for every active symbol (RUNA ${stRows.RUNA.n} days, RUNB ${stRows.RUNB.n}); OLDX inactive`);
ok((await q(`select last_ok from bars_5m_state where symbol = 'OLDX'`))[0].last_ok != null, 'the refresh keeps last_ok / last_try (it only stores keep_days)');
// from now on bars_5m_list must not calculate anything: make the old calculation fail loudly
await db.exec(`create or replace function public.bars_5m_keep_days(p_symbol text, p_now timestamptz default now()) returns date[] language plpgsql as $$ begin raise exception 'bars_5m_list must not call this'; end $$`);
await db.exec(`update bars_5m_state set last_ok = null, last_try = null, last_ts = null where active`);
// back to the fixed test day: the original dates, and the stored days worked out for NOW, so the list below can be compared with the per-symbol result
await db.exec(`delete from fake_runner; insert into fake_runner values ('RUNA', '2026-12-04'), ('RUNA', '2026-12-10'), ('RUNB', '2026-12-15'); update runner_alerts set d = '2026-12-15'; update fast_alerts set at = '2026-12-15T15:00:00Z'`);
await db.query(`update bars_5m_state s set keep_days = k.keep_days from bars_5m_keep_days_all($1::timestamptz) k where k.symbol = s.symbol`, [NOW]);
const list = await q(`select symbol, last_ts, keep_days from bars_5m_list(30, $1::timestamptz)`, [NOW]);
ok(list.length === 4 && list.every(r => Array.isArray(r.keep_days) && r.keep_days.length > 0), `bars_5m_list(30) returns the 4 due symbols with their stored keep_days, without the old calculation (${list.length})`);
const listRuna = list.find(r => r.symbol === 'RUNA').keep_days.map(x => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).slice(0, 10)));
ok(JSON.stringify(listRuna) === JSON.stringify(all.RUNA), 'the list returns the same days the per-symbol function gave');
ok((await q(`select count(*) c from bars_5m_list(30, $1::timestamptz)`, [NOW]))[0].c === 0, 'claims still work: a second call right after returns nothing');
await db.exec(`update bars_5m_state set keep_days = null, last_try = null where symbol = 'RUNB'`);
const nul = await q(`select keep_days from bars_5m_list(30, $1::timestamptz)`, [NOW]);
ok(nul.length === 1 && Array.isArray(nul[0].keep_days) && nul[0].keep_days.length === 0, 'a symbol without stored days gets an empty list (not an error, not null)');
ok((await q(`select count(*) c from information_schema.columns where table_name = 'bars_5m_state' and column_name = 'keep_days'`))[0].c === 1, 'bars_5m_state.keep_days exists');
console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
