// STEP 179: the MAG 7+ stocks, their bull / bear ETFs and the index / sector ETFs are scanned whatever the watchlist says.
// Runs the real price-scan against a made-up database (empty watchlist) and a fake quote service. No network.
import { register } from 'node:module';
import fs from 'node:fs';
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.includes('supabase-js')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true };
  if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true };
  return n(s, c); }`));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const { DB } = await import('../lib/stub-supabase.mjs');
const { loadMag7 } = await import('../../supabase/functions/_shared/mag7.js');
const { createClient } = await import('../lib/stub-supabase.mjs');

const MAG = ['TSLA', 'NVDA', 'AAPL', 'AMZN', 'MSFT', 'GOOGL', 'META', 'AMD', 'MU', 'TSM', 'AVGO', 'SNDK', 'SPCX', 'ANT'];
const INDEX = ['QQQ', 'SPY', 'SQQQ', 'PSQ', 'SMH', 'XLK', 'XLC', 'XLY'];
const asked = new Set();
let handler;
globalThis.Deno = { serve: (h) => { handler = h; }, env: { get: () => 'x' } };
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; path=/' } });
  if (url.includes('getcrumb')) return new Response('testcrumb');
  if (url.includes('/v7/finance/quote')) { for (const s of new URL(url).searchParams.get('symbols').split(',')) asked.add(s); return Response.json({ quoteResponse: { result: [] } }); }
  throw new Error('unexpected fetch ' + url);
};
DB.tables = { user_watchlist: [], rsi_universe: [], sp_compare: [...MAG.map((symbol) => ({ symbol, list: 'mag7' })), { symbol: 'ZZZZ', list: 'penny' }],
  nextday_etf: [{ long_etf: 'TSLL', inverse_etf: 'TSLS' }, { long_etf: 'SNXX', inverse_etf: null }], price_live: [] };
await import('../../supabase/functions/price-scan/index.ts');
await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify({ force: true }) }));
const missing = [...MAG, ...INDEX, 'TSLL', 'TSLS', 'SNXX'].filter((s) => !asked.has(s));
ok(!missing.length && !asked.has('ZZZZ'), `price-scan with an empty watchlist asks for all 14, the index / sector ETFs and the bull / bear ETFs (missing: ${missing.join(', ') || 'none'})`);

ok((await loadMag7(createClient())).length === 14, 'the shared list is the sp_compare "mag7" rows only');
DB.tables.sp_compare = [];
ok(await loadMag7(createClient()).then(() => false, (e) => /empty/.test(e.message)), 'an empty MAG 7+ list is an error, not a silent scan of nothing');
asked.clear();
await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify({ force: true }) }));
ok(asked.has('AAPL') && asked.has('QQQ'), 'if the list cannot be read, price-scan still scans the rest');

const rsi = fs.readFileSync(new URL('../../supabase/functions/rsi-scan/index.ts', import.meta.url), 'utf8');
ok(/mag = await loadMag7\(supa\)/.test(rsi) && /new Set\(\[\.\.\.base, \.\.\.extras\.keys\(\), \.\.\.mag\]\)/.test(rsi), 'rsi-scan adds the same list to its universe');
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
