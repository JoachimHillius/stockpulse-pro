// STEP 261: the price sync's queue. A "partial" symbol never blocks the others; a day before today is final (Yahoo's bar overwrites an intraday close);
// today without a real open still never gets open = close. Made-up symbols and prices, fake Yahoo, stub database; the real function files are run.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
const loaderSrc = fs.readFileSync(new URL('./sync-price-history.mjs', import.meta.url), 'utf8').split('\n').find(l => l.startsWith('register('));
eval(loaderSrc);   // the same import hook the sibling suite uses: the esm.sh supabase import is answered by the stub
const { DB } = await import('../lib/stub-supabase.mjs');
const { orderSyncQueue, PARTIAL_COOLDOWN_MS } = await import('../../supabase/functions/_shared/sync-queue.ts');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };

// ── 1) the ordering, as a pure function ─────────────────────────────────────────────
const NOW = Date.parse('2026-12-15T12:00:00Z');
const names = Array.from({ length: 60 }, (_, i) => 'S' + String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));   // SAA… (letters only: valid symbols)
const partial = names.slice(0, 14), fresh = names.slice(14);
const state = new Map(partial.map(s => [s, { last_status: 'partial', last_synced_at: new Date(NOW - 60_000).toISOString() }]));
let order = orderSyncQueue(names, state, new Set(), NOW);
ok(order.slice(0, 30).every(s => !partial.includes(s)) && order.slice(-14).every(s => partial.includes(s)), '14 partial symbols tried a minute ago go to the back: the first 30 slots are 30 other symbols');
state.set('SAA', { last_status: 'partial', last_synced_at: new Date(NOW - PARTIAL_COOLDOWN_MS - 1000).toISOString() });
order = orderSyncQueue(names, state, new Set(), NOW);
ok(!order.slice(-13).includes('SAA') && order.indexOf('SAA') < order.length - 13, 'a partial symbol whose cool-down has passed is back in the normal order (not behind the others)');
const st2 = new Map([['SZZ', { last_status: 'pending', last_synced_at: null }], ['SBB', { last_status: 'pending', last_synced_at: null }], ['SCC', { last_status: 'success', last_synced_at: '2026-12-01T00:00:00Z' }]]);
order = orderSyncQueue(['SAA', 'SBB', 'SCC', 'SZZ'], st2, new Set(['SZZ']), NOW);
ok(order[0] === 'SZZ' && order.indexOf('SAA') < order.indexOf('SCC'), 'pending watch-list symbols first; never-synced before long-ago-synced');

// ── 2) the real function, cron path: 30 slots, 14 partial symbols ────────────────────
const tsOf = day => Math.floor(Date.parse(day + 'T17:00:00Z') / 1000);
const DAYS = ['2026-12-10', '2026-12-11', '2026-12-14'];
const missing = new Set(partial);   // Yahoo has no bar for the newest session (12-14) for these
globalThis.fetch = async url => {
  url = String(url);
  const sym = decodeURIComponent((url.match(/\/chart\/([^?]+)\?/) || [])[1] || '');
  const days = DAYS.filter(d => !(missing.has(sym) && d === '2026-12-14'));
  const bar = d => ({ o: d === '2026-12-14' ? 11 : 10, h: 12, l: 9.5, c: d === '2026-12-14' ? 10.5 : 10 });   // 12-14: real open 11, final close 10.5
  return Response.json({ chart: { result: [{ meta: {}, timestamp: days.map(tsOf), indicators: { quote: [{ open: days.map(d => bar(d).o), high: days.map(d => bar(d).h), low: days.map(d => bar(d).l), close: days.map(d => bar(d).c), volume: days.map(() => 1000) }] } }] } });
};
await import('../../supabase/functions/sync-price-history/index.ts');
const Real = Date;
const at = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const run = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const status = s => DB.tables.price_sync_status.find(r => r.symbol === s);
at('2026-12-15T11:00:00Z');   // 06:00 New York, before the open: the newest session is 12-14
DB.tables = { price_history: [], scanner_watchlist: [], price_sync_status: names.map(symbol => ({ symbol, last_status: 'pending', last_synced_at: null, full_history_loaded: true })) };
DB.rpc = { get_sync_universe: () => names.map(symbol => ({ symbol })) };
let out = await run({ max_batch: 30, force_refresh: false });
ok(out.processed === 30 && out.partial === 14 && out.succeeded === 16, `run 1 takes the first 30 symbols: 16 succeed, 14 are partial (${out.succeeded}/${out.partial})`);
at('2026-12-15T11:03:00Z');
out = await run({ max_batch: 30, force_refresh: false });
const second = out.results.map(r => r.symbol);
ok(out.processed === 30 && !second.some(s => partial.includes(s)) && out.partial === 0, `run 2, three minutes later: 30 NEW symbols, none of the 14 partial ones (${out.partial} partial)`);
ok(new Set(second).size === 30 && out.results.every(r => r.status === 'success'), 'and all 30 are fresh and succeed');
ok(partial.every(s => status(s).last_status === 'partial'), 'the 14 partial symbols stay "partial" (not lost), waiting for their cool-down');
at('2026-12-15T11:06:00Z');
out = await run({ max_batch: 30, force_refresh: false });
ok(out.processed === 14, `run 3: the queue has moved on (${out.processed} symbols left to do), the partial ones are tried last`);

// ── 3) a day before today is final: Yahoo's bar overwrites an intraday close; no open keeps the stored open ──
at('2026-12-15T15:00:00Z');
DB.tables = { price_history: [{ symbol: 'XTLB', trading_date: '2026-12-14', open: 1.88, high: 2.05, low: 1.8, close: 2.02, volume: 5 }], scanner_watchlist: [], price_sync_status: [{ symbol: 'XTLB', last_status: 'pending', last_synced_at: null, full_history_loaded: true }] };
await run({ tickers: ['XTLB'] });
const x = DB.tables.price_history.find(r => r.symbol === 'XTLB' && r.trading_date === '2026-12-14');
ok(x.open === 11 && x.high === 12 && x.low === 9.5 && x.close === 10.5 && x.volume === 1000, 'a past day with a real open: the full final bar (O 11 H 12 L 9.5 C 10.5 V 1000) replaces the intraday write (close 2.02)');
// a past bar that has no open at all must not wipe the stored open
const noOpenFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json({ chart: { result: [{ meta: {}, timestamp: [tsOf('2026-12-14')], indicators: { quote: [{ open: [null], high: [12], low: [9.5], close: [10.5], volume: [1000] }] } }] } });
DB.tables = { price_history: [{ symbol: 'NOOP', trading_date: '2026-12-14', open: 1.88, high: 2.05, low: 1.8, close: 2.02, volume: 5 }], scanner_watchlist: [], price_sync_status: [{ symbol: 'NOOP', last_status: 'pending', last_synced_at: null, full_history_loaded: true }] };
await run({ tickers: ['NOOP'] });
const n = DB.tables.price_history.find(r => r.symbol === 'NOOP');
ok(n.open === 1.88 && n.close === 10.5 && n.high === 12, 'a past bar with no open: the stored open (1.88) stays, close / high / low / volume still move');
globalThis.fetch = noOpenFetch;

// ── 4) today without a real open: still never open = close ──
at('2026-12-14T17:00:00Z');   // Monday 12:00 New York, during the session
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('interval=1m')) return new Response('{}', { status: 429 });
  return Response.json({ chart: { result: [{ meta: {}, timestamp: [tsOf('2026-12-11'), tsOf('2026-12-14')], indicators: { quote: [{ open: [10, 10.5], high: [11, 11], low: [9, 10], close: [10, 10.5], volume: [1000, 1000] }] } }] } });
};
DB.tables = { price_history: [], scanner_watchlist: [], price_sync_status: [{ symbol: 'TODY', last_status: 'pending', last_synced_at: null, full_history_loaded: true }] };
out = await run({ tickers: ['TODY'] });
ok(!DB.tables.price_history.some(r => r.symbol === 'TODY' && r.trading_date === '2026-12-14') && status('TODY').last_status === 'partial', 'today, open = close and no 1-minute bars: the row is left out (never open = close) and the symbol is "partial"');
globalThis.Date = Real;
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASS');
