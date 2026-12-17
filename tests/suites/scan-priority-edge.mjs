// STEP 257: (1) price-scan prices and WRITES the stocks that matter first; (2) fast-scan's movers run asks for 80 symbols, measures 8 at a time, and a stock with no trades does not hog a slot.
// Made-up stocks, fake Yahoo / Nasdaq, stub database; the real function files are run.
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const EV = []; DB.calls = { push: x => EV.push(['db', ...x]) };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();

// ── 1) price-scan ─────────────────────────────────────────────────────────────────────────────
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('/v7/finance/quote')) {
    const symbols = decodeURIComponent(url.match(/symbols=([^&]+)/)[1]).split(',');
    EV.push(['fetch', symbols]);
    return Response.json({ quoteResponse: { result: symbols.map(symbol => ({ symbol, regularMarketPrice: 2, marketState: 'PRE', regularMarketTime: 1 })) } });
  }
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/price-scan/index.ts');
const setup = priority => {
  EV.length = 0;
  DB.tables = { user_watchlist: [{ symbol: 'WATCHA' }, { symbol: 'WATCHB' }], rsi_universe: [{ symbol: 'AHMOVE' }, { symbol: 'RUNNER' }, { symbol: 'RSIONE' }, { symbol: 'RSITWO' }], nextday_etf: [], sp_compare: [{ symbol: 'TSLA', list: 'mag7' }], price_live: [] };
  DB.rpc = { price_priority_symbols: () => priority.map(symbol => ({ symbol })) };
};
setup([{ symbol: 'AHMOVE' }, { symbol: 'RUNNER' }, { symbol: 'WATCHA' }, { symbol: 'NOTINU' }].map(x => x.symbol));
let out = await call({ force: true });
const fetches = EV.filter(e => e[0] === 'fetch'), dbs = EV.filter(e => e[0] === 'db' && e[2] === 'price_live');
const writtenSyms = dbs.flatMap(e => e[3].map(r => r.symbol));
ok(out.ran === true && out.ok === writtenSyms.length && writtenSyms.length === new Set(writtenSyms).size && out.missing === 0, `every stock is priced and written exactly once (${out.ok} of ${out.symbols})`);
const firstFetch = fetches[0][1];
ok(firstFetch.length === 3 && ['AHMOVE', 'RUNNER', 'WATCHA'].every(s => firstFetch.includes(s)), `the first request holds only the priority stocks (${firstFetch})`);
const idx = EV.findIndex(e => e[0] === 'db' && e[2] === 'price_live');
ok(EV[idx][3].map(r => r.symbol).sort().join() === 'AHMOVE,RUNNER,WATCHA' && EV.slice(0, idx).filter(e => e[0] === 'fetch').length === 1, 'the priority stocks are WRITTEN before the next request is made (their prices show first)');
const idx2 = EV.findIndex((e, i) => i > idx && e[0] === 'db' && e[2] === 'price_live');
const group2 = EV.slice(idx, idx2).filter(e => e[0] === 'fetch').flatMap(e => e[1]);
ok(group2.includes('WATCHB') && group2.includes('AAPL') && !group2.includes('RSIONE') && !group2.includes('WATCHA') && EV[idx2][3].length === group2.length, 'then the Watchlist page (built-in list + user watchlist) is fetched and written — not the priority ones again, not the rest');
const lastWrite = dbs.at(-1)[3].map(r => r.symbol);
ok(lastWrite.includes('RSIONE') && lastWrite.includes('RSITWO') && !lastWrite.includes('WATCHB'), 'everyone else is last');
ok(dbs.length >= 3, `three separate writes (${dbs.length})`);
setup([]);   // no priority list (the function returned nothing): the scan still prices everyone
out = await call({ force: true });
ok(out.ran === true && out.missing === 0 && out.ok === out.symbols, `an empty priority list → everyone is still priced (${out.ok}/${out.symbols})`);
const o2 = await handler(new Request('http://x', { method: 'POST', headers: {}, body: '{}' })); ok(o2.status === 401, 'still server only (no key → 401)');

// ── 2) fast-scan: the movers run ──────────────────────────────────────────────────────────────
const todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const regStart = Math.floor(Date.parse(todayET + 'T14:30:00Z') / 1000);
let running = 0, maxRunning = 0; const zeroSyms = new Set(['NONEA', 'NONEB']);
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('api.nasdaq.com')) return new Response('', { status: 404 });
  if (url.includes('/v8/finance/chart/')) {
    const sym = decodeURIComponent(url.match(/chart\/([^?]+)/)[1]);
    running++; maxRunning = Math.max(maxRunning, running); await new Promise(r => setTimeout(r, 15)); running--;
    const ts = [regStart - 3600, regStart - 3540, regStart - 3480], vol = zeroSyms.has(sym) ? [0, 0, 0] : [1000, 2000, 3000];
    return Response.json({ chart: { result: [{ meta: { symbol: sym, currentTradingPeriod: { pre: { start: regStart - 19800, end: regStart }, regular: { start: regStart, end: regStart + 23400 }, post: { start: regStart + 23400, end: regStart + 37800 } } }, timestamp: ts, indicators: { quote: [{ volume: vol }] } }] } });
  }
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const movers = Array.from({ length: 48 }, (_, i) => 'MV' + String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + i % 26)).slice(0, 46).concat(['NONEA', 'NONEB']);
let askedN = null; EV.length = 0;
DB.tables = { price_history: [], vol_accum: [{ symbol: 'NONEA', d: todayET, pre_vol: 500, reg_vol: 0, post_vol: 0, today_vol: 500, updated_at: '2026-01-01T00:00:00.000Z' }] };
DB.rpc = { vol_movers_list: a => { askedN = a.p_n; return movers.map(symbol => ({ symbol })); } };
const res = await call({ mode: 'movers' });
ok(askedN === 48, `the movers run asks the database for 48 symbols (80 on 12/17 was too many for Nasdaq) (${askedN})`);
ok(maxRunning === 12, `…and measures 12 at a time (30 at once made Nasdaq stop answering) (peak ${maxRunning})`);
ok(res.asked === 48 && res.measured === 47 && res.unknown === 0, `47 measured (the one with an old reading keeps it and counts), 1 answered with no trades, none unknown (${JSON.stringify(res)})`);
const va = DB.tables.vol_accum, rowOf = s => va.filter(r => r.symbol === s);
ok(rowOf('MVAA')[0]?.pre_vol === 6000 && rowOf('MVAA')[0].today_vol === 6000, 'a measured stock gets its pre-market volume (1000 + 2000 + 3000)');
ok(rowOf('NONEB').length === 1 && rowOf('NONEB')[0].today_vol === 0, 'a stock with no trades and no reading yet gets a zero reading (so it is not asked for again for a while)');
ok(rowOf('NONEA')[0].today_vol === 500 && rowOf('NONEA')[0].updated_at !== '2026-01-01T00:00:00.000Z', 'a stock with no trades but an old reading keeps its value, and is marked as tried now (it no longer takes a slot every run)');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASS');
