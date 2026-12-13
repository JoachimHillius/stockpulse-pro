// bars-15m-sync: the rules (which range, which bars) and the function with a fake database and a fake Yahoo. Made-up data; nothing leaves the test.
// The clock is frozen at Wed 2026-12-09 12:00 New York (freeze.mjs), so "today" is 12-09 and its bars are unfinished.
import { register } from 'node:module';
import { barsFromChart, rangeFor, nyParts } from '../../supabase/functions/bars-15m-sync/rules.js';

let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
// epoch seconds of a New York wall-clock time; offset = hours behind UTC (5 winter, 4 summer)
const at = (date, hhmm, offset = 5) => { const [h, m] = hhmm.split(':').map(Number); return Date.UTC(...date.split('-').map((x, i) => i === 1 ? +x - 1 : +x), h + offset, m) / 1000; };
const chart = (times, extra = {}) => ({ chart: { result: [{ timestamp: times, indicators: { quote: [{
  open: times.map((_, i) => 10 + i), high: times.map((_, i) => 11 + i), low: times.map((_, i) => 9 + i), close: times.map((_, i) => 10.5 + i), volume: times.map(() => 1000), ...extra }] } }] } });

// ---- rules
const NOW = new Date(at('2026-12-09', '12:00') * 1000);
ok(rangeFor(null, NOW) === '60d' && rangeFor(undefined, NOW) === '60d', 'a stock never synced asks for 60d');
ok(rangeFor('2026-12-08T01:00:00Z', NOW) === '5d' && rangeFor('2026-10-25T00:00:00Z', NOW) === '5d', 'a stock synced recently (even 45 days ago) asks for 5d');
ok(rangeFor('2026-10-15T00:00:00Z', NOW) === '60d', 'last bar older than 50 days → 60d again');
// winter: 04:00 EST = 09:00Z
ok(nyParts(at('2026-12-08', '04:00')).minutes === 240 && nyParts(at('2026-12-08', '04:00')).date === '2026-12-08', 'winter: 09:00Z is 04:00 New York');
// summer: 04:00 EDT = 08:00Z
ok(nyParts(at('2026-07-08', '04:00', 4)).minutes === 240 && nyParts(at('2026-07-08', '04:00', 4)).date === '2026-07-08', 'summer: 08:00Z is 04:00 New York');
const winter = ['03:45', '04:00', '09:30', '19:45', '20:00', '23:45'].map(t => at('2026-12-08', t));
const w = barsFromChart('AAA', chart(winter), NOW);
ok(w.length === 3 && w.map(r => nyParts(new Date(r.ts)).minutes).join() === '240,570,1185', `winter: only 04:00-19:45 starts are kept (04:00, 09:30, 19:45) → ${w.length} bars`);
const summer = ['03:45', '04:00', '09:30', '19:45', '20:00'].map(t => at('2026-07-08', t, 4));
const su = barsFromChart('AAA', chart(summer), new Date(at('2026-07-09', '12:00', 4) * 1000));
ok(su.length === 3 && su[0].ts === '2026-07-08T08:00:00.000Z' && su[2].ts === '2026-07-08T23:45:00.000Z', `summer: the same New York window (08:00Z … 23:45Z) → ${su.map(r => r.ts.slice(11, 16))}`);
// the winter/summer switch week: Sunday 2026-11-01 (clocks back) and Sunday 2026-03-08 (clocks forward)
const fall = barsFromChart('AAA', chart([at('2026-10-30', '04:00', 4), at('2026-11-02', '04:00', 5)]), new Date(at('2026-11-05', '12:00') * 1000));
ok(fall.length === 2, 'both sides of the autumn clock change keep their 04:00 bar');
const nulls = barsFromChart('AAA', chart([at('2026-12-08', '10:00'), at('2026-12-08', '10:15'), at('2026-12-08', '10:30')], { close: [10, null, 11], open: [1, 2, 3] }), NOW);
ok(nulls.length === 2 && nulls.every(r => r.c != null), 'a bar without a value is skipped');
const today = barsFromChart('AAA', chart([at('2026-12-09', '09:30'), at('2026-12-09', '11:45')]), NOW);
ok(today.length === 0, "today's bars are not saved while the session is running (12:00 New York)");
const after = barsFromChart('AAA', chart([at('2026-12-09', '09:30'), at('2026-12-09', '19:45')]), new Date(at('2026-12-09', '20:00') * 1000));
ok(after.length === 2, "today's bars are saved once it is 20:00 New York or later");
const lateNight = barsFromChart('AAA', chart([at('2026-12-09', '15:00')]), new Date(at('2026-12-10', '00:30') * 1000));
ok(lateNight.length === 1, "after midnight New York the day before counts as finished");
ok(barsFromChart('AAA', { chart: { result: null } }, NOW).length === 0 && barsFromChart('AAA', {}, NOW).length === 0, 'an empty or error answer gives no bars');

// ---- the function (fake database, fake Yahoo)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true };
  if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true };
  return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
const realFetch = globalThis.fetch;
let asked = [], yahoo = {}, sessionFails = false;
globalThis.fetch = async (url, opts) => {
  url = String(url);
  if (url.includes('fc.yahoo.com')) { if (sessionFails) throw new Error('no session'); return new Response('', { status: 404 }); }
  if (!url.includes('/v8/finance/chart/')) throw new Error('no network in tests: ' + url);
  const symbol = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
  asked.push({ symbol, url });
  const answer = yahoo[symbol];
  if (typeof answer === 'number') return new Response('', { status: answer });
  return Response.json(answer);
};
const run = async () => (await handler(new Request('http://stub.invalid', { method: 'POST', headers: { 'x-cron-secret': 'x' } }))).json();
const D8 = ['04:00', '09:30', '19:45'].map(t => at('2026-12-08', t));
const good = chart([at('2026-12-08', '03:45'), ...D8, at('2026-12-08', '20:00'), at('2026-12-09', '09:30')]);
const state = (symbol, extra = {}) => ({ symbol, active: true, last_ts: null, last_try: 'claimed', last_ok: '2026-12-01T00:00:00Z', error: null, ...extra });
const get = s => DB.tables.bars_15m_state.find(r => r.symbol === s);
const bars = s => DB.tables.bars_15m.filter(r => r.symbol === s);
await import('../../supabase/functions/bars-15m-sync/index.ts');

// 1: range choice, symbol with a dot, the filter, upsert never changes saved rows, a failed symbol
DB.tables.bars_15m = [{ symbol: 'NEW', ts: new Date(D8[0] * 1000).toISOString(), o: 999, h: 999, l: 999, c: 999, v: 5 }];   // already saved: must stay as it is
DB.tables.bars_15m_state = [state('NEW'), state('OLD', { last_ts: '2026-09-01T00:00:00Z' }), state('REC', { last_ts: '2026-12-07T21:00:00Z' }), state('BRK.B'), state('BAD')];
DB.rpc = { bars_15m_list: () => DB.tables.bars_15m_state.map(r => ({ symbol: r.symbol, last_ts: r.last_ts })) };
yahoo = { NEW: good, OLD: good, REC: good, 'BRK-B': good, BAD: 404 };
const r1 = await run();
const range = s => asked.find(a => a.symbol === s)?.url.match(/range=(\w+)/)?.[1];
ok(range('NEW') === '60d' && range('OLD') === '60d' && range('REC') === '5d', `60d for never-synced and stale stocks, 5d for a recent one (NEW ${range('NEW')}, OLD ${range('OLD')}, REC ${range('REC')})`);
ok(asked.some(a => a.symbol === 'BRK-B') && asked.every(a => /interval=15m/.test(a.url) && /includePrePost=true/.test(a.url)), 'a dot in the symbol becomes "-" for Yahoo; 15m bars with pre / after-hours');
ok(bars('REC').length === 3 && bars('REC').map(r => r.ts.slice(11, 16)).join() === '09:00,14:30,00:45', `only the 3 finished 04:00-19:45 bars are saved (${bars('REC').map(r => r.ts.slice(11, 16))})`);
ok(bars('NEW').length === 3 && bars('NEW').find(r => r.o === 999) && bars('NEW').filter(r => r.o !== 999).length === 2, 'a bar that was already saved is never changed (still o=999), the other two are added');
ok(r1.ok === true && r1.asked === 5 && r1.saved_symbols === 4 && r1.failed === 1 && r1.bars === 12, `answer: ${JSON.stringify(r1)}`);
ok(get('BAD').error === 'HTTP 404' && get('BAD').last_ok === '2026-12-01T00:00:00Z' && get('BAD').last_try === 'claimed', 'a failed stock gets its error, keeps its old last_ok, and is tried again after 10 minutes (claim stays)');
ok(get('NEW').error === null && get('NEW').last_ok !== '2026-12-01T00:00:00Z' && get('NEW').last_ts === new Date(D8[2] * 1000).toISOString(), 'a good stock: last_ok now, error cleared, last_ts = newest saved bar');
const rows = DB.tables.bars_15m; ok(rows.every(r => typeof r.o === 'number' && Number.isInteger(r.v)), 'bars are numbers; volume is a whole number');

// 2: a rate limit stops the run and puts the unfinished stocks back in the queue
asked = [];
const names = ['S1', 'S2', 'S3', 'S4', 'LIM', 'S6', 'S7', 'S8'];
DB.tables.bars_15m = []; DB.tables.bars_15m_state = names.map(s => state(s));
yahoo = Object.fromEntries(names.map(s => [s, good])); yahoo.LIM = 429;
const r2 = await run();
const released = names.filter(s => get(s).last_try === null), kept = names.filter(s => get(s).last_try === 'claimed');
ok(r2.ok === false && r2.reason === 'rate limit', `429: the run stops with ok:false, reason "rate limit" (${JSON.stringify(r2)})`);
ok(released.includes('LIM') && ['S6', 'S7', 'S8'].every(s => released.includes(s)) && !asked.some(a => ['S6', 'S7', 'S8'].includes(a.symbol)), `429: the rate-limited stock and the ones not started go back in the queue (${released})`);
ok(['S1', 'S2', 'S3', 'S4'].every(s => kept.includes(s) && bars(s).length === 3 && get(s).last_ok !== '2026-12-01T00:00:00Z'), '429: stocks finished before the stop keep their bars and their sync time');

// 3: no Yahoo session
DB.tables.bars_15m_state = names.map(s => state(s)); asked = []; sessionFails = true;
const r3 = await run(); sessionFails = false;
ok(r3.ok === false && asked.length === 0 && names.every(s => get(s).last_try === null), 'no Yahoo session: nothing is asked, every claim is released');
// 4: nothing due
DB.rpc = { bars_15m_list: () => [] };
const r4 = await run();
ok(r4.ok === true && r4.asked === 0, 'nothing due: answers at once');
// 5: a server problem releases the claims too
DB.tables.bars_15m_state = [state('X1')]; DB.rpc = { bars_15m_list: () => [{ symbol: 'X1', last_ts: null }] }; yahoo = { X1: 500 };
const r5 = await run();
ok(r5.failed === 1 && get('X1').error === 'HTTP 500', 'an HTTP 500 is a failed stock (error saved), not a stop');
globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
