// bars-5m-sync: the rules (finished bars, which days are kept) and the function with a fake database and a fake Yahoo. Made-up data; nothing leaves the test.
// The clock is frozen at Wed 2026-12-09 12:00 New York (freeze.mjs), so "today" is 12-09 and its bars are unfinished.
import { register } from 'node:module';
import { finishedBars, keepBars, rangeFor, nyParts } from '../../supabase/functions/bars-5m-sync/rules.js';

let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const at = (date, hhmm, offset = 5) => { const [h, m] = hhmm.split(':').map(Number); return Date.UTC(...date.split('-').map((x, i) => i === 1 ? +x - 1 : +x), h + offset, m) / 1000; };
const chart = (times, extra = {}) => ({ chart: { result: [{ timestamp: times, indicators: { quote: [{
  open: times.map((_, i) => 10 + i), high: times.map((_, i) => 11 + i), low: times.map((_, i) => 9 + i), close: times.map((_, i) => 10.5 + i), volume: times.map(() => 1000), ...extra }] } }] } });

// ---- rules
const NOW = new Date(at('2026-12-09', '12:00') * 1000);
ok(rangeFor(null, NOW) === '60d' && rangeFor('2026-12-08T01:00:00Z', NOW) === '5d' && rangeFor('2026-10-15T00:00:00Z', NOW) === '60d', 'range: never synced or stale → 60d, recent → 5d');
const winter = ['03:55', '04:00', '09:30', '19:55', '20:00', '23:55'].map(t => at('2026-12-08', t));
const w = finishedBars('AAA', chart(winter), NOW);
ok(w.length === 3 && w.map(r => nyParts(new Date(r.ts)).minutes).join() === '240,570,1195', `only 04:00-19:55 starts are kept (04:00, 09:30, 19:55) → ${w.length} bars`);
const summer = ['03:55', '04:00', '19:55', '20:00'].map(t => at('2026-07-08', t, 4));
const su = finishedBars('AAA', chart(summer), new Date(at('2026-07-09', '12:00', 4) * 1000));
ok(su.length === 2 && su[0].ts === '2026-07-08T08:00:00.000Z' && su[1].ts === '2026-07-08T23:55:00.000Z', `summer time: the same New York window (${su.map(r => r.ts.slice(11, 16))})`);
ok(finishedBars('AAA', chart([at('2026-12-09', '09:30'), at('2026-12-09', '11:55')]), NOW).length === 0, "today's bars are not saved while the session is running");
ok(finishedBars('AAA', chart([at('2026-12-09', '09:30'), at('2026-12-09', '19:55')]), new Date(at('2026-12-09', '20:00') * 1000)).length === 2, "today's bars are saved once it is 20:00 New York or later");
ok(finishedBars('AAA', chart([at('2026-12-08', '10:00'), at('2026-12-08', '10:05'), at('2026-12-08', '10:10')], { close: [10, null, 11], open: [1, 2, 3] }), NOW).length === 2, 'a bar without a value is skipped');
ok(finishedBars('AAA', { chart: { result: null } }, NOW).length === 0 && finishedBars('AAA', {}, NOW).length === 0, 'an empty or error answer gives no bars');
// keep filter: only the days asked for
const three = finishedBars('AAA', chart([at('2026-12-04', '10:00'), at('2026-12-07', '10:00'), at('2026-12-08', '10:00'), at('2026-12-08', '10:05')]), NOW);
ok(keepBars(three, ['2026-12-07', '2026-12-08']).length === 3 && keepBars(three, ['2026-12-08']).length === 2, 'keep: only bars of the asked-for New York days');
ok(keepBars(three, []).length === 0 && keepBars(three, null).length === 0 && keepBars(three, undefined).length === 0, 'keep: no days asked for → nothing is saved');
const lateBar = finishedBars('AAA', chart([at('2026-12-08', '19:55')]), NOW);   // 00:55Z on the 9th, but still the 8th in New York
ok(lateBar[0].ts.startsWith('2026-12-09T00:55') && keepBars(lateBar, ['2026-12-08']).length === 1 && keepBars(lateBar, ['2026-12-09']).length === 0, 'keep: the New York date counts, not the UTC date');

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
globalThis.fetch = async (url) => {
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
const D8 = ['04:00', '09:30', '19:55'].map(t => at('2026-12-08', t));
const D7 = [at('2026-12-07', '10:00')];
const good = chart([at('2026-12-08', '03:55'), ...D7, ...D8, at('2026-12-08', '20:00'), at('2026-12-09', '09:30')]);
const state = (symbol, extra = {}) => ({ symbol, active: true, last_ts: null, last_try: 'claimed', last_ok: '2026-12-01T00:00:00Z', error: null, ...extra });
const get = s => DB.tables.bars_5m_state.find(r => r.symbol === s);
const bars = s => DB.tables.bars_5m.filter(r => r.symbol === s);
await import('../../supabase/functions/bars-5m-sync/index.ts');

// 1: range choice, symbol with a dot, interval, the keep filter, saved rows never change, a failed symbol
DB.tables.bars_5m = [{ symbol: 'NEW', ts: new Date(D8[0] * 1000).toISOString(), o: 999, h: 999, l: 999, c: 999, v: 5 }];
DB.tables.bars_5m_state = [state('NEW'), state('OLD', { last_ts: '2026-09-01T00:00:00Z' }), state('REC', { last_ts: '2026-12-07T21:00:00Z' }), state('BRK.B'), state('BAD'), state('NOKEEP')];
const keepFor = { NEW: ['2026-12-08'], OLD: ['2026-12-08'], REC: ['2026-12-08'], 'BRK.B': ['2026-12-08'], BAD: ['2026-12-08'], NOKEEP: ['2026-11-02'] };
DB.rpc = { bars_5m_list: () => DB.tables.bars_5m_state.map(r => ({ symbol: r.symbol, last_ts: r.last_ts, keep_days: keepFor[r.symbol] })) };
yahoo = { NEW: good, OLD: good, REC: good, 'BRK-B': good, BAD: 404, NOKEEP: good };
const r1 = await run();
const range = s => asked.find(a => a.symbol === s)?.url.match(/range=(\w+)/)?.[1];
ok(range('NEW') === '60d' && range('OLD') === '60d' && range('REC') === '5d', `60d for never-synced and stale stocks, 5d for a recent one (NEW ${range('NEW')}, OLD ${range('OLD')}, REC ${range('REC')})`);
ok(asked.some(a => a.symbol === 'BRK-B') && asked.every(a => /interval=5m/.test(a.url) && /includePrePost=true/.test(a.url)), 'a dot in the symbol becomes "-" for Yahoo; 5m bars with pre / after-hours');
ok(bars('REC').length === 3 && bars('REC').every(r => r.ts.startsWith('2026-12-08') || r.ts.startsWith('2026-12-09T00:55')), `only the 3 finished bars of the kept day are saved, not 12-07 (${bars('REC').map(r => r.ts.slice(5, 16))})`);
ok(bars('NOKEEP').length === 0 && get('NOKEEP').last_ok !== '2026-12-01T00:00:00Z' && get('NOKEEP').last_ts === new Date(D8[2] * 1000).toISOString(), 'a stock with nothing to keep saves nothing, but is marked done and its last_ts follows the newest finished bar (not asked for 60 days every night)');
ok(bars('NEW').length === 3 && bars('NEW').find(r => r.o === 999) && bars('NEW').filter(r => r.o !== 999).length === 2, 'a bar that was already saved is never changed (still o=999), the other two are added');
ok(r1.ok === true && r1.asked === 6 && r1.saved_symbols === 5 && r1.failed === 1 && r1.bars === 12, `answer: ${JSON.stringify(r1)}`);
ok(get('BAD').error === 'HTTP 404' && get('BAD').last_ok === '2026-12-01T00:00:00Z' && get('BAD').last_try === 'claimed', 'a failed stock gets its error, keeps its old last_ok, and is tried again after 10 minutes (claim stays)');
ok(bars('REC').every(r => typeof r.o === 'number' && Number.isInteger(r.v)), 'bars are numbers; volume is a whole number');

// 2: a rate limit stops the run and puts the unfinished stocks back in the queue
asked = [];
const names = ['S1', 'S2', 'S3', 'S4', 'LIM', 'S6', 'S7', 'S8'];
DB.tables.bars_5m = []; DB.tables.bars_5m_state = names.map(s => state(s));
Object.assign(keepFor, Object.fromEntries(names.map(s => [s, ['2026-12-08']])));
yahoo = Object.fromEntries(names.map(s => [s, good])); yahoo.LIM = 429;
const r2 = await run();
const released = names.filter(s => get(s).last_try === null), kept = names.filter(s => get(s).last_try === 'claimed');
ok(r2.ok === false && r2.reason === 'rate limit', `429: the run stops with ok:false, reason "rate limit" (${JSON.stringify(r2)})`);
ok(released.includes('LIM') && ['S6', 'S7', 'S8'].every(s => released.includes(s)) && !asked.some(a => ['S6', 'S7', 'S8'].includes(a.symbol)), `429: the rate-limited stock and the ones not started go back in the queue (${released})`);
ok(['S1', 'S2', 'S3', 'S4'].every(s => kept.includes(s) && bars(s).length === 3 && get(s).last_ok !== '2026-12-01T00:00:00Z'), '429: stocks finished before the stop keep their bars and their sync time');

// 3: no Yahoo session
DB.tables.bars_5m_state = names.map(s => state(s)); asked = []; sessionFails = true;
const r3 = await run(); sessionFails = false;
ok(r3.ok === false && asked.length === 0 && names.every(s => get(s).last_try === null), 'no Yahoo session: nothing is asked, every claim is released');
// 4: nothing due
DB.rpc = { bars_5m_list: () => [] };
const r4 = await run();
ok(r4.ok === true && r4.asked === 0, 'nothing due: answers at once');
// 5: a server problem is a failed stock, not a stop
DB.tables.bars_5m_state = [state('X1')]; DB.rpc = { bars_5m_list: () => [{ symbol: 'X1', last_ts: null, keep_days: [] }] }; yahoo = { X1: 500 };
const r5 = await run();
ok(r5.failed === 1 && get('X1').error === 'HTTP 500', 'an HTTP 500 is a failed stock (error saved), not a stop');
// 6: the function never calls the old 15-minute list or table
ok(!JSON.stringify(DB.calls || []).includes('bars_15m'), 'the 5-minute function never touches the 15-minute list or table');
globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
