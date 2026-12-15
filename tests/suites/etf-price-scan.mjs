// STEP 270: price-scan and the ETFs. The priced leveraged / inverse ETFs are fetched with the stocks (from 4 AM, early when their underlying is on the
// priority list) but written to etf_live, never to price_live — except the nextday ETFs (SQQQ…) that other features read from price_live.
// Made-up symbols, fake Yahoo, stub database; the real function file is run.
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase') || s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const EV = []; DB.calls = { push: x => EV.push(['db', ...x]) };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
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
const setup = (priority, priced) => {
  EV.length = 0;
  DB.tables = { user_watchlist: [{ symbol: 'WATCHA' }], rsi_universe: [{ symbol: 'ORCL' }, { symbol: 'RSIONE' }, { symbol: 'TSLA' }],
    nextday_etf: [{ long_etf: 'TQQQ', inverse_etf: 'SQQQ' }], sp_compare: [],
    etf_symbols: [{ symbol: 'ORCU', underlying: 'ORCL', active: true }, { symbol: 'TSLL', underlying: 'TSLA', active: true }, { symbol: 'SQQQ', underlying: 'QQQ', active: true }, { symbol: 'DEAD', underlying: 'XYZ', active: false }, { symbol: 'THIN', underlying: 'XYZ', active: true }] };
  DB.rpc = { price_priority_symbols: () => priority.map(symbol => ({ symbol })), etf_priced_symbols: () => priced.map(symbol => ({ symbol })) };
};
setup(['ORCL'], ['ORCU', 'TSLL', 'SQQQ']);
const out = await call({ force: true });
const fetches = EV.filter(e => e[0] === 'fetch').map(e => e[1]), writes = EV.filter(e => e[0] === 'db' && (e[2] === 'price_live' || e[2] === 'etf_live'));
const into = table => writes.filter(e => e[2] === table).flatMap(e => e[3].map(r => r.symbol));
ok(out.ran === true && out.missing === 0, `the scan runs and prices everyone (${out.ok} of ${out.symbols})`);
ok(['ORCU', 'TSLL', 'SQQQ'].every(s => into('etf_live').includes(s)) && into('etf_live').length === 3, `the priced ETFs are written to etf_live (${into('etf_live')})`);
ok(!into('price_live').includes('ORCU') && !into('price_live').includes('TSLL'), 'a leveraged ETF nobody else uses is NOT written to price_live (stock scans, alerts, meters and alarms never see it)');
ok(into('price_live').includes('SQQQ') && into('price_live').includes('ORCL') && into('price_live').includes('WATCHA'), 'SQQQ (a nextday ETF other features read) and the stocks still go to price_live');
ok(!fetches.flat().includes('DEAD') && !fetches.flat().includes('THIN'), 'an inactive ETF and one that is not in the priced list are never fetched');
ok(fetches[0].includes('ORCL') && fetches[0].includes('ORCU') && !fetches[0].includes('TSLL'), `4 AM priority: the ETF of a stock on the priority list is in the first request (${fetches[0]})`);
const lastAt = fetches.findIndex(f => f.includes('RSIONE')), before = fetches.slice(0, lastAt).flat();
ok(lastAt > 0 && before.includes('TSLL') && before.includes('WATCHA') && before.includes('ORCU'), 'the other priced ETFs come right after, with the Watchlist page, before everyone else');
ok(EV.findIndex(e => e[0] === 'db' && e[2] === 'etf_live') < EV.findIndex(e => e[0] === 'fetch' && e[1].includes('RSIONE')), 'the first ETF rows are written before the last group is even requested');
// no ETF list at all (function missing / error): the scan still runs as before
setup(['ORCL'], []); DB.rpc.etf_priced_symbols = () => { throw new Error('boom'); };
const out2 = await call({ force: true });
ok(out2.ran === true && out2.missing === 0 && !EV.some(e => e[0] === 'db' && e[2] === 'etf_live'), 'if the ETF list cannot be read, the stock scan still runs and nothing is written to etf_live');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
