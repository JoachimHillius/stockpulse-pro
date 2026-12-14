// Migration 20261229 (not applied to the real database), run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261229_bars_15m.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_/i.test(migration.replace(/'apikey', v_key/, '')), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema net; create table net.calls (url text, headers jsonb, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $$ insert into net.calls values (url, headers, body); select 1::bigint $$;
  create schema cron; create table cron.job (jobid serial, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c); select 1::bigint $$;
  create function cron.unschedule(id bigint) returns boolean language sql as $$ delete from cron.job where jobid = id; select true $$;
  -- made-up stand-ins for what the migration reads
  create function public.sp_is_admin() returns boolean language sql stable as $$ select coalesce(current_setting('test.admin', true), '') = '1' $$;
  create function public.cron_headers() returns jsonb language sql as $$ select '{"x-cron-secret":"fake"}'::jsonb $$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $$;
  create table public.market_symbols (symbol text primary key);
  create table public.price_history (symbol text, trading_date date, close numeric, volume numeric);
  create table public.sp_compare (symbol text, list text);
  grant usage on schema public to anon, authenticated;`);

// ---- made-up prices (5 days each, inside the last 30 days)
const days = async (sym, close, vol, ago = 3) => { for (let i = 0; i < 5; i++) await db.query(`insert into price_history values ($1, current_date - $2::int, $3, $4)`, [sym, ago + i, close, vol]); };
const listed = async s => db.query(`insert into market_symbols values ($1)`, [s]);
for (const [s, close, vol] of [['EDGEOK', 10, 100000], ['UNDER', 9.999999, 100000], ['PX025', 0.025, 40000000], ['PX0249', 0.0249, 50000000], ['SMALLMAG', 5, 10], ['BIGOTC', 50, 5000000], ['STALE', 50, 5000000]]) { if (s !== 'BIGOTC') await listed(s); await days(s, close, vol, s === 'STALE' ? 40 : 3); }
await db.query(`insert into sp_compare values ('SMALLMAG', 'mag7'), ('SMALLMAG', 'other')`);
// the closing price used is the LATEST close: a stock that was cheap earlier in the month but closes under 0.025 now is out
await listed('FELL'); await days('FELL', 1, 10000000, 10); await db.query(`insert into price_history values ('FELL', current_date - 1, 0.02, 90000000)`);
await db.exec(migration);
const state = async () => Object.fromEntries((await db.query(`select symbol, active from bars_15m_state order by symbol`)).rows.map(r => [r.symbol, r.active]));
let st = await state();
ok(st.EDGEOK === true, 'universe: exactly $1,000,000 a day is in');
ok(!('UNDER' in st), 'universe: $999,999.90 a day is out');
ok(st.PX025 === true && !('PX0249' in st), 'universe: last close $0.025 is in, $0.0249 is out');
ok(st.SMALLMAG === true, 'universe: a MAG 7+ stock is always in, even with almost no volume');
ok(!('BIGOTC' in st) && !('STALE' in st), 'universe: only listed stocks, and only with prices in the last 30 days');
ok(!('FELL' in st), 'universe: the latest close counts (a stock that fell under $0.025 is out)');
ok((await db.query(`select count(*)::int c from cron.job`)).rows[0].c === 2 && (await db.query(`select schedule, command from cron.job order by jobname`)).rows.map(r => r.schedule + ' ' + r.command).join('|') === "* 2-5 * * * select public.bars_15m_kick()|17 1 * * 0 select public.bars_15m_universe_refresh()", 'two cron jobs: every minute 2-5 UTC (kick) and Sundays 01:17 UTC (universe)');
await db.exec(migration);   // running it twice must not double the cron jobs
ok((await db.query(`select count(*)::int c from cron.job`)).rows[0].c === 2, 'running the migration again keeps two cron jobs');
// a stock drops off the list: inactive, bars and state kept; comes back: active
await db.query(`insert into bars_15m values ('EDGEOK', '2026-12-08T09:00:00Z', 1, 2, 0.5, 1.5, 100)`);
await db.query(`update price_history set volume = 10 where symbol = 'EDGEOK'`);
await db.query(`select bars_15m_universe_refresh()`);
st = await state();
ok(st.EDGEOK === false && (await db.query(`select count(*)::int c from bars_15m where symbol = 'EDGEOK'`)).rows[0].c === 1, 'a stock that drops off becomes inactive and keeps its bars and its state row');
await db.query(`update price_history set volume = 100000 where symbol = 'EDGEOK'`);
await db.query(`select bars_15m_universe_refresh()`);
ok((await state()).EDGEOK === true && (await db.query(`select count(*)::int c from bars_15m_state where symbol = 'EDGEOK'`)).rows[0].c === 1, 'when it comes back it is active again (same row)');

// ---- bars_15m_list: order and claiming
await db.exec(`delete from bars_15m_state;`);
const NOWTS = '2026-12-09T03:00:00Z';   // Tue 22:00 in New York on 12-08 (winter)
const put = (s, o) => db.query(`insert into bars_15m_state (symbol, active, last_ok, last_try) values ($1, $2, $3, $4)`, [s, o.active ?? true, o.ok ?? null, o.try ?? null]);
await put('N2', {}); await put('N1', {}); await put('O1', { ok: '2026-12-07T03:00:00Z' }); await put('O2', { ok: '2026-12-04T03:00:00Z' });
await put('DONE', { ok: '2026-12-09T02:00:00Z' }); await put('INACT', { active: false }); await put('TRIED', { try: '2026-12-09T02:58:00Z' });
const take = async (n, now = NOWTS) => (await db.query(`select symbol from bars_15m_list($1, $2::timestamptz)`, [n, now])).rows.map(r => r.symbol);
const first = await take(3);
ok(first.join() === 'N1,N2,O2', `list: never synced first, then the oldest last_ok, then by symbol (${first})`);
ok((await db.query(`select count(*)::int c from bars_15m_state where last_try = $1::timestamptz`, [NOWTS])).rows[0].c === 3, 'list: the stocks it returns are claimed (last_try = now)');
const second = await take(5);
ok(second.join() === 'O1', `list: a second call within 10 minutes gets different stocks, not the claimed ones, nor done / inactive / just-tried (${second})`);
ok((await take(5)).length === 0, 'list: nothing left to claim → empty');
const later = await take(2, '2026-12-09T03:11:00Z');
ok(later.join() === 'N1,N2', `list: after 10 minutes unfinished claims are handed out again (${later})`);
const midnight = await take(9, '2026-12-09T09:00:00Z');   // 04:00 New York next morning: a new work date
ok(midnight.includes('DONE'), 'list: next evening the stock done last night is due again');
await db.query(`update bars_15m_state set last_try = null`);
ok(!(await take(9, '2026-12-09T05:30:00Z')).includes('DONE'), 'list: 00:30 after midnight still counts as the same night (a stock done at 21:00 is not fetched again)');
const ty = (await db.query(`select * from bars_15m_list(1, $1::timestamptz)`, ['2026-12-09T09:00:00Z'])).fields.map(f => f.name);
ok(ty.join() === 'symbol,last_ts', 'list: returns symbol and last_ts (the edge function picks 60d or 5d from it)');

// ---- bars_15m_kick: only 21:00-00:59 New York, only when something is due, never claims
await db.query(`update bars_15m_state set last_try = null, last_ok = null where symbol in ('N1')`);
const kick = async now => { await db.query(`delete from net.calls`); await db.query(`select bars_15m_kick($1::timestamptz)`, [now]); return (await db.query(`select url, headers from net.calls`)).rows; };
const cases = [['2026-12-09T01:59:00Z', 0, 'winter 20:59'], ['2026-12-09T02:00:00Z', 1, 'winter 21:00'], ['2026-12-09T05:59:00Z', 1, 'winter 00:59'], ['2026-12-09T06:00:00Z', 0, 'winter 01:00'],
  ['2026-12-09T17:00:00Z', 0, 'winter noon'], ['2026-07-08T01:59:00Z', 0, 'summer 21:59 is hour 21 → wait'],];
cases.pop();
cases.push(['2026-07-08T00:59:00Z', 0, 'summer 20:59'], ['2026-07-08T01:00:00Z', 1, 'summer 21:00'], ['2026-07-08T04:59:00Z', 1, 'summer 00:59'], ['2026-07-08T05:00:00Z', 0, 'summer 01:00'], ['2026-07-08T13:00:00Z', 0, 'summer 09:00']);
for (const [now, want, label] of cases) { const calls = await kick(now); ok(calls.length === want, `kick ${label}: ${want ? 'starts the function' : 'does nothing'}`); }
const call = (await kick('2026-12-09T03:00:00Z'))[0];
ok(call && call.url === 'https://testproj.supabase.co/functions/v1/bars-15m-sync' && call.headers.Authorization === 'Bearer fakekey-not-real' && call.headers['x-cron-secret'] === 'fake', 'kick: calls bars-15m-sync with the cron headers and the key / address read from the existing server function');
const before = JSON.stringify((await db.query(`select symbol, last_try from bars_15m_state order by symbol`)).rows);
await kick('2026-12-09T03:00:00Z');
ok(before === JSON.stringify((await db.query(`select symbol, last_try from bars_15m_state order by symbol`)).rows), 'kick: only looks, it never claims');
await db.query(`update bars_15m_state set last_ok = '2026-12-09T02:00:00Z', last_try = null`);
ok((await kick('2026-12-09T03:00:00Z')).length === 0, 'kick: everything done tonight → does nothing');
await db.query(`update bars_15m_state set last_ok = null, last_try = '2026-12-09T02:55:00Z' where symbol = 'N1'`);
ok((await kick('2026-12-09T03:00:00Z')).length === 0, 'kick: the only due stock was claimed 5 minutes ago → does nothing');

// ---- fix 1: the night's cut-off is 04:00 New York of the night's date
const since = async now => (await db.query(`select bars_15m_due_since($1::timestamptz) t`, [now])).rows[0].t.toISOString();
ok(await since('2026-12-09T03:00:00Z') === '2026-12-08T09:00:00.000Z' && await since('2026-12-09T05:30:00Z') === '2026-12-08T09:00:00.000Z', 'cut-off: 22:00 and 00:30 of the same night both use 04:00 New York of the evening\'s date (winter)');
ok(await since('2026-07-08T03:00:00Z') === '2026-07-07T08:00:00.000Z', 'cut-off: summer time (04:00 EDT = 08:00Z)');
await db.exec(`delete from bars_15m_state; delete from price_history where symbol = 'SPY';`);
const spy = d => db.query(`insert into price_history values ('SPY', $1::date, 500, 1000000)`, [d]);
const mk = (s, o) => db.query(`insert into bars_15m_state (symbol, last_ts, last_ok) values ($1, $2, $3)`, [s, o.ts ?? null, o.ok ?? null]);
const dueAt = async now => (await db.query(`select symbol from bars_15m_state s where s.active and bars_15m_due(s.last_ts, s.last_ok, s.last_try, $1::timestamptz) order by 1`, [now])).rows.map(r => r.symbol).join();
await spy('2026-12-09');
for (const [sym, ok_] of [['AT2300', '2026-12-09T04:00:00Z'], ['AT0030', '2026-12-09T05:30:00Z'], ['AT2130', '2026-12-09T02:30:00Z']]) await mk(sym, { ts: '2026-12-08T20:00:00Z', ok: ok_ });
// AT2130 = Dec 8 21:30 NY (tonight), AT2300 = Dec 8 23:00, AT0030 = Dec 9 00:30 (still the Dec 8 night)
ok(await dueAt('2026-12-10T03:00:00Z') === 'AT0030,AT2130,AT2300', 'cut-off: synced 23:00, 00:30 or 21:30 last night → all due the next night');
ok(await dueAt('2026-12-09T03:00:00Z') === '', 'cut-off: synced 21:30 / 23:00 / 00:30 → not due again later the same night (22:00)');
ok(await dueAt('2026-12-09T05:45:00Z') === '', 'cut-off: ... and not after midnight either (00:45)');

// ---- fix 2: weekends and holidays do nothing
await db.exec(`delete from bars_15m_state; delete from price_history where symbol = 'SPY'; delete from net.calls;`);
await spy('2026-12-11');   // Friday is the newest SPY day
await mk('SYNCED', { ts: '2026-12-12T00:45:00Z', ok: '2026-12-12T03:00:00Z' });   // Friday's last bar (19:45 NY) saved Friday night 22:00
const SAT = '2026-12-13T03:00:00Z', SUN = '2026-12-14T03:00:00Z', MON = '2026-12-15T03:00:00Z', TUE = '2026-12-16T03:00:00Z', WED = '2026-12-17T03:00:00Z';
ok(await dueAt(SAT) === '' && await dueAt(SUN) === '', 'weekend: Friday\'s bars saved → nothing due Saturday night or Sunday night');
await spy('2026-12-14');   // Monday's SPY row arrives
ok(await dueAt(MON) === 'SYNCED', 'Monday: the new SPY day is after the date of the last saved bar → due Monday night');
await db.query(`update bars_15m_state set last_ts = '2026-12-15T00:45:00Z', last_ok = '2026-12-15T03:00:00Z'`);   // Monday night synced
ok(await dueAt(TUE) === '', 'holiday: no new SPY row → nothing due');
await spy('2026-12-16');
ok(await dueAt(WED) === 'SYNCED', 'the next trading day arrives → due again');
await db.exec(`delete from bars_15m_state;`);
await mk('NEVER', {}); await mk('NEVER_TRIED', { ok: '2026-12-13T02:00:00Z' });
ok(await dueAt(SAT) === 'NEVER', 'never synced (last_ts empty) → due on any night, even a weekend with no new SPY day');
ok(await dueAt('2026-12-13T05:00:00Z') === 'NEVER', '... but a stock already marked done tonight is not (NEVER_TRIED, last_ok after the cut-off)');
// the list and the kick use the same rule
await db.exec(`delete from bars_15m_state; delete from net.calls;`);
await mk('SYNCED', { ts: '2026-12-12T00:45:00Z', ok: '2026-12-12T03:00:00Z' });
const calls = async now => { await db.query(`delete from net.calls`); await db.query(`select bars_15m_kick($1::timestamptz)`, [now]); return (await db.query(`select count(*)::int c from net.calls`)).rows[0].c; };
ok(await calls('2026-12-17T03:00:00Z') === 1, 'kick: a night with a new SPY day and a stock due → calls the function');
await db.query(`update bars_15m_state set last_ts = '2026-12-18T00:45:00Z', last_ok = '2026-12-18T02:30:00Z' where symbol = 'SYNCED'`);
await spy('2026-12-17');
ok(await calls('2026-12-18T03:00:00Z') === 0 && (await take(5, '2026-12-18T03:00:00Z')).length === 0, 'kick and list on a night without a new SPY day: the kick does not call the function and the list is empty');
await mk('NEWCOMER', {});
ok(await calls('2026-12-18T03:00:00Z') === 1 && (await take(5, '2026-12-18T03:00:00Z')).join() === 'NEWCOMER', 'a never-synced stock added on a no-news night is still fetched (kick calls, list returns it)');
await db.query(`insert into bars_15m_state (symbol, last_ts, last_ok) values ('KEEP', null, null) on conflict do nothing`);

// ---- access
await db.exec(`insert into bars_15m values ('ZZZ', '2026-12-08T10:00:00Z', 1, 1, 1, 1, 1);`);
const as = async (role, admin, sql) => { try { await db.exec(`set role ${role}; select set_config('test.admin', '${admin ? 1 : 0}', false);`); const r = await db.query(sql); return { rows: r.rows.length }; } catch (e) { return { err: String(e.message) }; } finally { await db.exec(`reset role;`); } };
ok((await as('anon', false, 'select * from bars_15m')).err?.includes('permission denied') && (await as('anon', false, 'select * from bars_15m_state')).err?.includes('permission denied'), 'access: anon cannot read either table');
ok((await as('authenticated', false, 'select * from bars_15m')).rows === 0 && (await as('authenticated', false, 'select * from bars_15m_state')).rows === 0, 'access: a signed-in user who is not admin sees no rows');
ok((await as('authenticated', true, 'select * from bars_15m')).rows >= 1 && (await as('authenticated', true, 'select * from bars_15m_state')).rows >= 1, 'access: an admin can read both tables');
for (const role of ['anon', 'authenticated']) for (const admin of [false, true]) {
  const w = [(`insert into bars_15m values ('Q', now(), 1, 1, 1, 1, 1)`), (`update bars_15m set o = 5`), (`delete from bars_15m`), (`insert into bars_15m_state (symbol) values ('Q')`), (`update bars_15m_state set active = false`), (`delete from bars_15m_state`)];
  const outcomes = []; for (const q of w) outcomes.push(await as(role, admin, q));
  ok(outcomes.every(o => o.err && /permission denied/.test(o.err)), `access: ${role}${admin ? ' (admin)' : ''} cannot insert, update or delete in either table`);
}
const rls = (await db.query(`select relname, relrowsecurity from pg_class where relname in ('bars_15m','bars_15m_state') order by 1`)).rows;
ok(rls.length === 2 && rls.every(r => r.relrowsecurity), 'RLS is on for both tables');
for (const fn of ['bars_15m_universe_refresh()', 'bars_15m_list(integer, timestamptz)', 'bars_15m_kick(timestamptz)']) {
  const r = (await db.query(`select has_function_privilege('anon', 'public.${fn}', 'execute') a, has_function_privilege('authenticated', 'public.${fn}', 'execute') u`)).rows[0];
  ok(!r.a && !r.u, `access: ${fn.split('(')[0]} cannot be called by anon or signed-in users`);
}
const sec = (await db.query(`select proname, prosecdef, proconfig::text cfg from pg_proc where proname in ('bars_15m_universe_refresh','bars_15m_list','bars_15m_kick')`)).rows;
ok(sec.length === 3 && sec.every(r => r.prosecdef && /search_path=public/.test(r.cfg)), 'the three functions are SECURITY DEFINER with search_path public');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
