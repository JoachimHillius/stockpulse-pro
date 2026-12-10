// "Best time" for MAG 7+: the 30-minute windows, the ranking, saving, who may read, and the column in the Scan window.
// Made-up bars and stocks, fixed clock, no real database or network.
// The in-memory Postgres (PGlite) is not a project dependency: it is used from tests/node_modules or the npm cache when present.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { register } from 'node:module';
import { sessionsOf, windowStats, topWindows, fetchChart, runStock, runAll, newYorkTime } from '../../supabase/functions/_shared/mag7-timing.js';
import { isUsTradingDay, isUsHalfDay } from '../../supabase/functions/_shared/market-days.ts';
import { DB, createClient } from '../lib/stub-supabase.mjs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- made-up Yahoo data ----
const tradingDays = (from, count) => {
  const out = [], d = new Date(from + 'T12:00:00Z');
  while (out.length < count) { const iso = d.toISOString().slice(0, 10); if (isUsTradingDay(iso) && !isUsHalfDay(iso)) out.push(iso); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
};
const stamp = (date, time, offset) => Date.parse(`${date}T${time}:00${offset}`) / 1000;
// bars: [seconds, low, high, open, close, volume]
const chartOf = (bars, previous = 100) => {
  const sorted = [...bars].sort((a, b) => a[0] - b[0]), col = (i) => sorted.map((b) => b[i]);
  return { meta: { chartPreviousClose: previous }, timestamp: col(0), indicators: { quote: [{ low: col(1), high: col(2), open: col(3), close: col(4), volume: col(5) }] } };
};
// one bar for a window: moves `move` % around 100 and closes up or down
const bar = (date, time, move, offset = '-04:00', { up = true, volume = 1000 } = {}) => [stamp(date, time, offset), 100, 100 + move, up ? 100 : 100 + move / 2, up ? 100 + move / 2 : 100, volume];
const noon = (date) => bar(date, '15:55', 0.2);   // keeps the regular close at about 100

// ---- New York time, winter and summer ----
for (const [season, date, offset] of [['summer', '2026-07-15', '-04:00'], ['winter', '2026-12-08', '-05:00']]) {
  const chart = chartOf(['03:55', '04:00', '09:30', '09:55', '19:55', '20:00'].map((t) => bar(date, t, 1, offset)));
  const w = windowStats(sessionsOf(chart, Date.parse('2026-12-31T12:00:00Z')));
  ok(w.map((x) => `${x.window_start}-${x.window_end}`).join() === '04:00-04:30,09:30-10:00,19:30-20:00', `${season}: windows are New York 4:00 AM – 8:00 PM (${w.map((x) => x.window_start).join()})`);
}
ok(newYorkTime(Date.parse('2026-11-02T14:30:00Z')).minute === 570 && newYorkTime(Date.parse('2026-10-30T13:30:00Z')).minute === 570, 'the clock change in between does not shift the 9:30 window');

{
  // the quick conversion gives the same answer as asking Intl for every bar, also around both clock changes, and barely asks
  const slow = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  let wrong = 0, seen = 0;
  for (const around of ['2026-03-08T07:00:00Z', '2026-11-01T06:00:00Z']) for (let m = -2880; m <= 2880; m += 5) {
    const ms = Date.parse(around) + m * 60000, [date, time] = slow.format(ms).split(' '), got = newYorkTime(ms); seen++;
    if (got.date !== date || got.minute !== Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) wrong++;
  }
  ok(!wrong && seen > 2000, `New York time matches around both clock changes (${seen} bars, ${wrong} wrong)`);
  const real = Intl.DateTimeFormat.prototype.formatToParts; let asked = 0;
  Intl.DateTimeFormat.prototype.formatToParts = function (...a) { asked++; return real.apply(this, a); };
  const bars = [];
  for (let day = 0; day < 100; day++) for (let m = 0; m < 192; m++) bars.push([Date.parse('2026-06-01T08:00:00Z') / 1000 + day * 86400 + m * 300, 100, 101, 100, 100, 1]);
  const started = process.cpuUsage(); const sessions = sessionsOf(chartOf(bars), Date.parse('2026-12-09T17:00:00Z')); topWindows(sessions);
  const cpu = (process.cpuUsage(started).user + process.cpuUsage(started).system) / 1000;
  Intl.DateTimeFormat.prototype.formatToParts = real;
  ok(sessions.length === 60 && asked > 0 && asked <= 100 * 16, `one stock (${bars.length} bars) asks for the time zone ${asked} times, once an hour, not once a bar (${Math.round(cpu)} ms CPU here)`);
}

// ---- market calendar ----
ok(isUsHalfDay('2026-11-27') && isUsHalfDay('2026-12-24') && isUsHalfDay('2025-07-03') && !isUsHalfDay('2026-07-02') && !isUsHalfDay('2027-12-24') && !isUsHalfDay('2026-11-25'), 'half days: after Thanksgiving, Christmas Eve, July 3');
{
  const chart = chartOf(['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30'].map((d) => bar(d, '10:00', 1, '-05:00')));
  ok(sessionsOf(chart, Date.parse('2026-12-31T12:00:00Z')).map((s) => s.date).join() === '2026-11-25,2026-11-30', 'holiday and half day are left out');
  ok(sessionsOf(chart, Date.parse('2026-11-30T20:00:00Z')).map((s) => s.date).join() === '2026-11-25', 'today is left out until 8 PM');
}

// ---- previous close, minimum days, ranking ----
const days = tradingDays('2026-08-03', 61).slice(1);
{
  const bars = [];
  days.forEach((d, i) => {
    bars.push(noon(d), bar(d, '09:30', 1, '-04:00', { up: i % 4 !== 0 }), bar(d, '10:00', 0.5), bar(d, '11:00', i < 12 ? 20 : 0.1), bar(d, '12:00', 0.3), bar(d, '13:00', 0.25), bar(d, '14:00', 0.22));
    if (i < 39) bars.push(bar(d, '04:00', 1.5));    // thin premarket: 39 days only
    if (i < 40) bars.push(bar(d, '16:00', 0.7, '-04:00', { volume: 0 }));
  });
  const chart = chartOf(bars), now = Date.parse('2026-12-09T17:00:00Z');
  const all = windowStats(sessionsOf(chart, now)), top = topWindows(sessionsOf(chart, now)), names = top.map((w) => w.window_start);
  ok(all.find((w) => w.window_start === '04:00').days === 39 && !names.includes('04:00'), 'a window with data on 39 days is not ranked, even with the biggest move');
  ok(top.find((w) => w.window_start === '16:00')?.days === 40, 'a window with data on 40 days is ranked');
  ok(names.join() === '09:30,16:00,10:00,12:00,13:00' && top.map((w) => w.rank).join() === '1,2,3,4,5', `ranked by the typical (median) move, top 5 (${names.join()})`);
  const spiky = all.find((w) => w.window_start === '11:00'), open = top[0];
  ok(spiky.avg_move_pct > 3.9 && spiky.median_move_pct < 0.11 && !names.includes('11:00'), `12 huge days lift the average to ${spiky.avg_move_pct}% but the window is not ranked (typical ${spiky.median_move_pct}%)`);
  ok(open.avg_move_pct > 0 && open.up_pct === 75 && open.days === 60 && open.vol_share > 0 && top[1].vol_share === null, `% up, days, volume share; no reported volume shows as unknown (${open.up_pct}% ${open.days}d ${open.vol_share}%)`);
}
{
  // bad after-hours prints: no volume outside regular hours, so the size against the opening half hour decides
  const quiet = { volume: 0 };
  const top = topWindows(sessionsOf(chartOf(days.flatMap((d) => [noon(d), bar(d, '09:30', 1.5), bar(d, '11:00', 4), bar(d, '04:00', 3, '-04:00', quiet),
    bar(d, '09:00', 3.1, '-04:00', quiet), bar(d, '16:30', 6.6, '-04:00', quiet), bar(d, '17:00', 5.5, '-04:00', quiet)])), Date.parse('2026-12-09T17:00:00Z')));
  const names = top.map((w) => w.window_start);
  ok(!names.includes('16:30') && !names.includes('17:00'), `after-hours windows moving over 2x the opening half hour are not ranked (${names.join()})`);
  ok(names.includes('04:00') && !names.includes('09:00'), 'outside regular hours exactly 2x is kept, just over 2x is not');
  ok(names[0] === '11:00', 'a window in regular hours is ranked however big it is');
}
{
  const chart = chartOf([bar('2026-12-07', '15:55', 0, '-05:00'), [stamp('2026-12-08', '09:30', '-05:00'), 199, 201, 200, 200, 1]], 50);
  ok(windowStats(sessionsOf(chart, Date.parse('2026-12-31T12:00:00Z'))).find((w) => w.window_start === '09:30').avg_move_pct === 2, 'move is measured against the previous day\'s regular close');
}

// ---- Yahoo: retry, and saving ----
const full = chartOf(days.flatMap((d) => [noon(d), bar(d, '09:30', 1), bar(d, '10:00', 0.5)]));
const answer = (chart) => Response.json({ chart: { result: [chart] } });
{
  let calls = 0; const waits = [];
  const got = await fetchChart('AAA', { fetchImpl: async () => (++calls < 3 ? new Response('', { status: 429 }) : answer(full)), sleep: async (ms) => waits.push(ms) });
  ok(calls === 3 && waits.join() === '4000,8000' && got.timestamp.length, 'rate limit: waits longer each time, then succeeds');
}

// ---- one stock at a time ----
const now = Date.parse('2026-12-09T17:00:00Z'), quick = async () => {};
{
  DB.tables.mag7_timing = [{ symbol: 'AAA', rank: 5, window_start: '19:00' }, { symbol: 'LIMITED', rank: 1, window_start: '10:00' }];
  const saved = (s) => DB.tables.mag7_timing.filter((r) => r.symbol === s);
  const dry = await runStock(createClient(), 'AAA', { fetchImpl: async () => answer(full), sleep: quick, now, dry: true });
  ok(dry.windows.length === 3 && DB.tables.mag7_timing.length === 2, 'dry run works the windows out and saves nothing');
  await runStock(createClient(), 'AAA', { fetchImpl: async () => answer(full), sleep: quick, now });
  ok(saved('AAA').map((r) => r.rank).sort().join() === '1,2,3' && saved('AAA').every((r) => r.computed_at), 'saved ranks replace the old ones, leftovers removed');
  const limited = await runStock(createClient(), 'LIMITED', { fetchImpl: async () => new Response('', { status: 429 }), sleep: quick, now });
  const young = await runStock(createClient(), 'NEWCO', { fetchImpl: async () => answer(chartOf([bar('2026-12-07', '09:30', 1, '-05:00')])), sleep: quick, now });
  ok(/rate limit/.test(limited.skipped) && saved('LIMITED').length === 1 && /full days/.test(young.skipped) && !saved('NEWCO').length, 'a stock that fails keeps its old rows; one with too little history is skipped');
  let running = 0, most = 0; const calls = [];
  const out = await runAll(['A', 'B', 'C'], async (s) => {
    calls.push(s); most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 5)); running--;
    if (s === 'B') throw new Error('546');
    return { windows: [{ rank: 1 }] };
  }, { sleep: quick });
  ok(calls.join() === 'A,B,B,C' && most === 1 && Object.keys(out.results).join() === 'A,C' && out.skipped.B === '546', 'one call per stock, one at a time; a call that dies is tried once more and the rest still run');
  ok((await runAll(['A'], async () => ({ windows: [] }), { sleep: quick, deadline: -1 })).skipped.A === 'out of time', 'a run that is out of time says which stocks were left');
}

// ---- the real server function calling itself (made-up keys, no network) ----
{
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
    if (/^(npm:|jsr:|https:\\/\\/esm\\.sh\\/)/.test(s)) return { url: s.includes('edge-runtime') ? 'data:text/javascript,' : ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true };
    return n(s, c);
  }`));
  const ENV = { SUPABASE_URL: 'http://stub.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service-key-for-tests', CRON_SECRET: 'server-secret-for-tests' };
  let handler; const stocks = [], realFetch = globalThis.fetch;
  globalThis.Deno = { serve: (h) => { handler = h; }, env: { get: (k) => ENV[k] } };
  const send = (body, headers) => handler(new Request('http://stub.invalid/functions/v1/mag7-timing', { method: 'POST', headers, body: JSON.stringify(body) }));
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/functions/v1/mag7-timing')) { stocks.push(JSON.parse(options.body).symbol); return send(JSON.parse(options.body), options.headers); }
    if (String(url).includes('finance.yahoo.com')) return answer(full);
    throw new Error('no network in tests: ' + url);
  };
  await import('../../supabase/functions/mag7-timing/index.ts');
  DB.tables.sp_compare = ['AAA', 'BBB'].map((symbol) => ({ symbol, list: 'mag7' }));
  DB.tables.mag7_timing = [];
  const secret = { 'x-cron-secret': ENV.CRON_SECRET };
  const result = await (await send({}, secret)).json();
  ok(stocks.join() === 'AAA,BBB' && Object.keys(result.results).join() === 'AAA,BBB' && new Set(DB.tables.mag7_timing.map((r) => r.symbol)).size === 2, `the nightly call runs each stock as its own call, with the server headers (${stocks.join()})`);
  ok((await send({ symbol: 'ZZZ' }, secret)).status === 400 && (await send({}, { Authorization: 'Bearer public-key' })).status === 401, 'a stock outside MAG 7+ and a caller without the secret are refused');
  globalThis.fetch = realFetch;
}

// ---- who may read, and the nightly job ----
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261221_mag7_timing.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(migration), 'no key or project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find((f) => fs.existsSync(f));
if (!found) console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)');
else {
  const { PGlite } = await import(pathToFileURL(found).href);
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema test; create schema net; create schema cron;
    create function test.now() returns timestamptz language sql stable as $f$ select current_setting('test.now')::timestamptz $f$;
    create table us_market_holidays (d date primary key);
    insert into us_market_holidays values ('2026-12-25');
    create table net.calls (url text, headers jsonb);
    create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $f$ insert into net.calls values (url, headers); select 1::bigint $f$;
    create table cron.jobs (name text, schedule text, command text);
    create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ insert into cron.jobs values (a, b, c); select 1::bigint $f$;
    create function public.cron_headers() returns jsonb language sql as $f$ select '{"x-cron-secret":"made-up"}'::jsonb $f$;
    create function public.trigger_price_sync_batch() returns void language plpgsql as $f$ begin perform 'https://testproject.supabase.co/x', 'Bearer made-up-key'; end $f$;
  `);
  await db.exec(migration.replaceAll('now() at time zone', 'test.now() at time zone'));
  await db.exec("insert into mag7_timing (symbol, window_start, window_end, rank, avg_move_pct, median_move_pct, up_pct, days) values ('AAA', '09:30', '10:00', 1, 1, 1, 50, 60)");
  const as = async (role, sql) => { await db.exec('set role ' + role); try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); } };
  ok((await as('anon', 'select * from mag7_timing')).error, 'anon cannot read the table');
  ok((await as('authenticated', 'select * from mag7_timing')).rows?.length === 1, 'a signed-in user can read it');
  ok((await as('authenticated', "delete from mag7_timing")).error && (await as('authenticated', "update mag7_timing set days = 1")).error, 'a signed-in user cannot change it');
  ok((await as('authenticated', 'select trigger_mag7_timing()')).error && (await as('anon', 'select trigger_mag7_timing()')).error, 'only the server can start the job');
  const fired = async (iso) => { await db.exec(`truncate net.calls; set test.now = '${iso}'`); await db.query('select trigger_mag7_timing()'); return (await db.query('select * from net.calls')).rows; };
  const summer = [await fired('2026-07-15T00:30:00Z'), await fired('2026-07-15T01:30:00Z')], winter = [await fired('2026-12-10T00:30:00Z'), await fired('2026-12-10T01:30:00Z')];
  ok(summer[0].length === 1 && !summer[1].length && !winter[0].length && winter[1].length === 1, 'the job runs once, at 8:30 PM New York, summer and winter');
  ok(winter[1][0].url === 'https://testproject.supabase.co/functions/v1/mag7-timing' && winter[1][0].headers['x-cron-secret'] === 'made-up', 'it sends the server secret');
  ok(!(await fired('2026-12-26T01:30:00Z')).length && !(await fired('2026-12-13T01:30:00Z')).length, 'no run on a holiday or a weekend');
}

// ---- the page ----
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const win = (symbol, rank, start, end, move, extra = {}) => ({ symbol, rank, window_start: start + ':00', window_end: end + ':00', avg_move_pct: move, median_move_pct: move - 0.1, up_pct: 55, vol_share: 8.4, days: 60, computed_at: '2026-12-09T01:31:00Z', ...extra });
// the test clock is Wednesday 12:00 New York
const TIMING = [win('NVDA', 1, '09:30', '10:00', 0.624), win('NVDA', 2, '04:00', '04:30', 0.5, { vol_share: null, days: 44, up_pct: 45 }),
  win('NVDA', 3, '10:00', '10:30', 0.4, { up_pct: 54.7 }), win('NVDA', 4, '11:00', '11:30', 0.3, { up_pct: 45.4 }), win('NVDA', 5, '13:00', '13:30', 0.2, { up_pct: 56.9 }),
  win('TSLA', 1, '12:00', '12:30', 1.2, { up_pct: 44.8 }), win('AAPL', 1, '16:00', '16:30', 0.4, { up_pct: 50 })];

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`, browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [];
  await ctx.addInitScript((s) => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (p.endsWith('/mag7_timing')) return route.fulfill({ json: TIMING });
    if (p.endsWith('/rpc/jr_big_live_scan')) return route.fulfill({ json: [{ symbol: 'NVDA', close: 100, chg: 1, level: 1, rv: 1.2, step: 1, score: 9, d: '2026-12-09' }] });
    if (p.endsWith('/rpc/jr_eod_scan')) return route.fulfill({ json: [{ symbol: 'NVDA', close: 100, chg: 1, rv: 1, dollars: 1e9, score: 9, d: '2026-12-08' }] });
    return route.fulfill({ status: route.request().method() === 'POST' ? 201 : 200, json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`http://localhost:${srv.address().port}/`);
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  const view = () => page.evaluate(() => {
    const table = document.getElementById('jr-eod-tbl'), heads = [...table.querySelectorAll('th')].map((t) => t.textContent), at = heads.indexOf('Best time');
    const rows = [...table.querySelectorAll('tr')].slice(1);
    // a row without a quote merges cells, so find the cell by column, not by position
    const cellAt = (r) => { let column = 0; for (const c of r.cells) { if (column === at) return c; column += c.colSpan; } return null; };
    return { at, widths: [...new Set(rows.map((r) => [...r.cells].reduce((n, c) => n + c.colSpan, 0)))].join(), heads: heads.length,
      cells: Object.fromEntries(rows.map((r) => [r.cells[2]?.querySelector('b')?.textContent, [cellAt(r)?.textContent.trim(), !!cellAt(r)?.querySelector('.mt-now')]])) };
  });
  for (const mode of ['live', 'close']) {
    await page.evaluate((m) => jrEodScan('mag', m), mode);
    await page.waitForSelector('#jr-eod .mt-best');
    const v = await view();
    ok(v.at > 0 && v.cells.NVDA?.[0] === '9:30–10:00 · 0.5% ↑55%' && v.cells.AAPL?.[0] === '4:00–4:30 PM · 0.3% →50%' && v.cells.TSLA?.[0] === '12:00–12:30 · 1.1% ↓45%' && v.cells.MSFT?.[0] === '—', `${tag} MAG 7+ ${mode}: Best time column (${v.cells.NVDA?.[0]} | ${v.cells.AAPL?.[0]})`);
    ok(v.cells.TSLA?.[1] === true && v.cells.NVDA?.[1] === false && v.widths === String(v.heads), `${tag} MAG 7+ ${mode}: only the window running now is highlighted; columns line up (${v.widths}/${v.heads})`);
  }
  const look = await page.evaluate(() => {
    const table = document.getElementById('jr-eod-tbl'), at = [...table.querySelectorAll('th')].findIndex((t) => t.textContent === '$ traded');
    const font = (el) => { const c = getComputedStyle(el); return `${c.fontSize} ${c.fontWeight}`; };
    const buttons = [...table.querySelectorAll('.mt-best')], traded = buttons[0].closest('tr').cells[at];
    return { traded: font(traded), best: [...new Set(buttons.map(font))].join(), now: buttons.some((b) => b.classList.contains('mt-now')),
      white: buttons.every((b) => getComputedStyle(b).color === 'rgb(255, 255, 255)'),
      oneLine: buttons.every((b) => b.offsetHeight < 2 * parseFloat(getComputedStyle(b).fontSize) + 8 && b.scrollWidth <= b.clientWidth + 1) };
  });
  ok(look.best === look.traded && look.white && look.now, `${tag} Best time text is white, same size and weight as $ traded (${look.best} / ${look.traded}), also in the running window`);
  ok(look.oneLine, `${tag} Best time stays on one line`);
  await page.click('#jr-eod .mt-best >> text=9:30–10:00');
  const inPop = await page.evaluate(() => [...document.querySelectorAll('#mt-pop tr')].slice(1).flatMap((r) => [r.cells[1], r.cells[2]].map((c) => {
    const s = getComputedStyle(c); return `${s.fontSize} ${s.fontWeight} ${s.color}${c.querySelector('b') ? ' bold' : ''}${c.offsetHeight < 34 ? '' : ' wraps ' + c.offsetHeight}`;
  })));
  ok(inPop.length === 10 && inPop.every((v) => v === `${look.traded} rgb(255, 255, 255)`), `${tag} click table: window and typical move are white, same size as $ traded, one line (${[...new Set(inPop)].join(' | ')})`);
  const pop = await page.evaluate(() => { const m = document.getElementById('mt-pop'); return m && { rows: [...m.querySelectorAll('tr')].slice(1).map((r) => [...r.cells].map((c) => c.textContent).join('|')), text: m.textContent }; });
  ok(pop?.rows[0] === '1|9:30–10:00|0.52% ↑55%|0.62%|8.4%|60' && pop.rows[1] === '2|4:00–4:30 AM|0.40% ↓45%|0.50%|—|44' && pop.rows.length === 5 && /Typical.*Average/.test(pop.text) && /NVDA/.test(pop.text) && /Updated 12\/8\/2026/.test(pop.text), `${tag} click: top times table with update date (${pop?.rows.join(' / ')})`);
  const arrows = await page.evaluate(() => {
    const paint = (name) => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = `var(${name})`; const c = getComputedStyle(probe).color; probe.remove(); return c; };
    const names = { [paint('--green')]: 'green', [paint('--red')]: 'red', [paint('--text')]: 'white' };
    return [...document.querySelectorAll('#mt-pop .mt-up')].map((a) => [a.textContent, names[getComputedStyle(a).color], a.title]);
  });
  ok(arrows.map((a) => a.slice(0, 2).join(' ')).join() === '↑55% green,↓45% red,→54% white,→46% white,↑57% green', `${tag} arrow and colour at the 55 / 45 edges, on all 5 rows (${arrows.map((a) => a[0]).join(' ')})`);
  ok(arrows[4]?.[2] === 'up on 57% of the last 60 days in this window' && arrows[1]?.[2] === 'up on 45% of the last 44 days in this window', `${tag} arrow tooltip says how often and over how many days`);
  await page.keyboard.press('Escape');
  ok(await page.evaluate(() => !document.getElementById('mt-pop') && !!document.getElementById('jr-eod')), `${tag} Esc closes the small table, the Scan window stays`);
  await page.evaluate(() => jrEodScan('small', 'close'));
  await page.waitForTimeout(500);
  ok(await page.evaluate(() => ![...document.querySelectorAll('#jr-eod-tbl th')].some((t) => t.textContent === 'Best time')), `${tag} other tabs have no Best time column`);
  // the pop-out never visits the Journal: it needs the same styles, or the white text sits on a pale default button
  await page.goto(`http://localhost:${srv.address().port}/?view=scan`);
  await page.waitForSelector('#jr-eod', { timeout: 20000 });
  await page.evaluate(() => jrEodScan('mag', 'live'));
  await page.waitForSelector('#jr-eod .mt-best');
  const out = await page.evaluate(() => { const b = document.querySelector('#jr-eod .mt-best:not(.mt-now)'), c = getComputedStyle(b); return { color: c.color, back: c.backgroundColor, size: c.fontSize }; });
  ok(out.color === 'rgb(255, 255, 255)' && out.back === 'rgba(0, 212, 255, 0.1)' && out.size === '11.5px', `${tag} pop-out window: white text on the dark button, same size (${out.size} on ${out.back})`);
  ok(!errs.length, `${tag} no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close();
process.exit(fails ? 1 : 0);
