// mag-1m-sync: the candle rules and the function with a fake database and a fake Yahoo. Made-up candles; nothing leaves the test.
import { register } from 'node:module';
import { candles, rangeOf } from '../../supabase/functions/mag-1m-sync/rules.js';

let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const chart = (times, q = {}) => ({ chart: { result: [{ timestamp: times, indicators: { quote: [{
  open: times.map((_, i) => 10 + i), high: times.map((_, i) => 11 + i), low: times.map((_, i) => 9 + i), close: times.map((_, i) => 10.5 + i), volume: times.map(() => 1000), ...q }] } }] } });

// ---- rules
const t0 = Date.UTC(2026, 11, 15, 20, 58) / 1000;   // 15:58 New York (winter)
const rows = candles('AAA', chart([t0, t0 + 60, t0 + 120], { close: [10, null, 12], open: [1, 2, 3] }));
ok(rows.length === 2 && rows[0].ts === '2026-12-15T20:58:00.000Z' && rows[1].ts === '2026-12-15T21:00:00.000Z', 'a candle with a missing value is skipped, the others keep their own minute');
ok(candles('AAA', chart([t0], { low: [0] })).length === 0 && candles('AAA', chart([t0], { open: [-1] })).length === 0, 'a zero or negative price is skipped');
ok(candles('AAA', chart([t0], { volume: [null] }))[0].v === 0 && candles('AAA', chart([t0], { volume: [12.4] }))[0].v === 12, 'no volume = 0; volume is a whole number');
ok(candles('AAA', { chart: { result: null } }).length === 0 && candles('AAA', {}).length === 0 && candles('AAA', null).length === 0, 'an empty or error answer gives no candles');
ok(candles('AAA', chart([t0 - 20 * 3600, t0 + 5 * 3600])).length === 2, 'pre-market and after-hours candles are kept (the whole answer)');
ok(rangeOf({ range: '7d' }) === '7d' && rangeOf({ range: '1d' }) === '1d' && rangeOf({ range: '60d' }) === '1d' && rangeOf(null) === '1d' && rangeOf({}) === '1d', 'range: 7d or 1d only; anything else is a normal one-day run');

// ---- the function
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true };
  if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true };
  return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
let asked = [], yahoo = {}, sessionFails = false, failFirst = new Set();
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('fc.yahoo.com')) { if (sessionFails) throw new Error('no session'); return new Response('', { status: 404 }); }
  if (!url.includes('/v8/finance/chart/')) throw new Error('no network in tests: ' + url);
  const symbol = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
  asked.push({ symbol, url });
  if (failFirst.has(symbol) && asked.filter(a => a.symbol === symbol).length === 1) return new Response('', { status: 500 });
  const answer = yahoo[symbol];
  if (typeof answer === 'number') return new Response('', { status: answer });
  return Response.json(answer);
};
const run = async body => (await handler(new Request('http://stub.invalid', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: body ? JSON.stringify(body) : undefined }))).json();
await import('../../supabase/functions/mag-1m-sync/index.ts');
const good = chart([t0, t0 + 60, t0 + 120]);
const saved = s => DB.tables.bars_1m.filter(r => r.symbol === s);

// 1: the list comes from sp_compare mag7 (not hard-coded); 1d range; interval 1m with pre / after-hours; a dot becomes "-"; one empty answer
DB.tables.bars_1m = []; DB.tables.sp_compare = [{ list: 'mag7', symbol: 'AAA' }, { list: 'mag7', symbol: 'BRK.B' }, { list: 'mag7', symbol: 'EMP' }, { list: 'other', symbol: 'NOT' }, { list: 'mag7', symbol: 'bad symbol!' }];
yahoo = { AAA: good, 'BRK-B': good, EMP: { chart: { result: null } } };
const r1 = await run();
ok(asked.map(a => a.symbol).join() === 'AAA,BRK-B,EMP', `only the mag7 list is asked, one request each, a dot becomes "-" and a bad symbol is dropped (${asked.map(a => a.symbol)})`);
ok(asked.every(a => /interval=1m/.test(a.url) && /includePrePost=true/.test(a.url) && /range=1d/.test(a.url)), 'interval 1m, pre/after-hours included, normal run = range 1d');
ok(saved('AAA').length === 3 && saved('BRK.B').length === 3 && saved('EMP').length === 0, 'candles are saved under the list\'s own symbol; an empty answer saves nothing');
ok(r1.ok === true && r1.candles.AAA === 3 && r1.candles['BRK.B'] === 3 && r1.candles.EMP === 0 && r1.failed.length === 0, `the answer counts candles per stock: ${JSON.stringify(r1.candles)}`);

// 2: running it again does not duplicate; the same minute gets its final value
asked = []; yahoo.AAA = chart([t0, t0 + 60, t0 + 120], { close: [99, 99, 99] });
await run();
ok(saved('AAA').length === 3 && saved('AAA').every(r => r.c === 99), 'a second run replaces the same minutes (3 rows, final values), no duplicates');

// 3: backfill = range 7d
asked = []; await run({ range: '7d' });
ok(asked.length === 3 && asked.every(a => /range=7d/.test(a.url)), 'the backfill asks for range 7d');
asked = []; await run({ range: 'max' });
ok(asked.every(a => /range=1d/.test(a.url)), 'an unknown range is a normal one-day run');

// 4: one retry per stock; a stock that fails twice is reported, the others still run
asked = []; failFirst = new Set(['AAA']); yahoo = { AAA: good, 'BRK-B': 404, EMP: good };
const r4 = await run(); failFirst = new Set();
ok(asked.filter(a => a.symbol === 'AAA').length === 2 && r4.candles.AAA === 3, 'one retry: a stock that fails once is asked again and saved');
ok(asked.filter(a => a.symbol === 'BRK-B').length === 2 && r4.failed.join() === 'BRK.B' && r4.ok === false && r4.candles.EMP === 3, `a stock that fails twice is listed as failed, the others are done (${JSON.stringify(r4.failed)})`);

// 5: 429 stops at once, no retry, no more calls
asked = []; yahoo = { AAA: 429, 'BRK-B': good, EMP: good };
const r5 = await run();
ok(r5.ok === false && r5.reason === 'rate limit' && asked.length === 1, `429: the run stops with no retry and no more requests (${asked.length} request)`);

// 6: no Yahoo session; no list
asked = []; sessionFails = true; const r6 = await run(); sessionFails = false;
ok(r6.ok === false && asked.length === 0, 'no Yahoo session: nothing is asked');
DB.tables.sp_compare = []; const r7 = await run();
ok(r7.ok === true && r7.symbols === 0 && asked.length === 0, 'an empty list: nothing to do');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
