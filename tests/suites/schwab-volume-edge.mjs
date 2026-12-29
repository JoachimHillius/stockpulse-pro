// STEP 326: Schwab first, Nasdaq second, unknown third — the real fast-scan movers run against a stub database and fake Schwab / Nasdaq / Yahoo. Made-up stock, made-up numbers.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
const ENV = { SUPABASE_URL: 'http://stub.invalid', NASDAQ_TIMEOUT_MS: '3000', SCHWAB_BASE_URL: 'http://schwab.invalid', SCHWAB_CLIENT_ID: 'cid', SCHWAB_CLIENT_SECRET: 'csec', SCHWAB_CALLBACK_URL: 'http://site.invalid/cb' };
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => ENV[k] ?? 'x' } };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const keepAlive = setInterval(() => {}, 1000);
const todayTxt = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
let sinceOpen = -3600, metaVol = 0, regBars = 0, firstBarV = 0, nasPre = 7000000, nasPost = 5000000, nas = 'ok', nasCalls = 0, postBarV = 0, schwabCalls = 0, schwab = 'ok', schwabPre = 4200000;
const chart = sym => { const n = Math.floor(Date.now() / 1000), open = n - sinceOpen, ts = [n - 120, n - 60];
  const bars = sinceOpen < 0 ? [0, 0] : [firstBarV, Math.max(regBars - firstBarV, 0)];   // the first regular bar holds the pre-market shares when Yahoo includes them
  if (sinceOpen >= 0) { ts[0] = open + 1; ts[1] = open + 2; }   // the regular-session bars stay in the day's data after the close
  if (postBarV > 0 && sinceOpen >= 23400 + 120) { ts.push(open + 23400 + 120); bars.push(postBarV); }   // 12/17: ONE bar at 16:02 carried the whole regular-session count
  return Response.json({ chart: { result: [{ meta: { symbol: sym, regularMarketVolume: metaVol, currentTradingPeriod: { pre: { start: open - 19800, end: open }, regular: { start: open, end: open + 23400 }, post: { start: open + 23400, end: open + 37800 } } }, timestamp: ts, indicators: { quote: [{ volume: bars }] } }] } }); };
const etDay = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const at = (h, m) => Date.parse(etDay + 'T00:00:00Z') + (h * 60 + m) * 60_000 + 5 * 3600_000;   // winter clock: ET = UTC-5 (the frozen test day is in December)
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.startsWith(ENV.SCHWAB_BASE_URL + '/marketdata/v1/pricehistory')) {
    schwabCalls++;
    if (schwab === 'down') throw new TypeError('fetch failed');
    if (schwab === '503') return new Response('{}', { status: 503 });
    return Response.json({ symbol: 'SESA', empty: false, candles: [{ open: 1, high: 1, low: 1, close: 1, volume: schwabPre, datetime: at(5, 0) }, { open: 1, high: 1, low: 1, close: 1, volume: 900, datetime: at(11, 0) }] });
  }
  if (url.includes('api.nasdaq.com')) {
    nasCalls++;
    if (nas === 'down') throw new TypeError('fetch failed');
    const type = /markettype=post/.test(url) ? 'post' : 'pre';
    return Response.json({ data: { lastUpdateInfo: ['Data last updated ' + todayTxt + ' 04:23 AM ET.'], infoTable: { rows: [{ volume: String(type === 'post' ? nasPost : nasPre).replace(/\B(?=(\d{3})+(?!\d))/g, ',') }] } } });
  }
  if (url.includes('/v8/finance/chart/')) return chart(decodeURIComponent(url.match(/chart\/([^?]+)/)[1]));
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('telegram-outbox')) return Response.json({});
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
let notes = [];
const soon = new Date(Date.now() + 3600_000).toISOString();
const setup = (connected = true) => { DB.calls = []; DB.tables = { price_history: [], vol_accum: [], telegram_outbox: [], nasdaq_ask_log: [],
  schwab_tokens: connected ? [{ id: 1, access_token: 'tok', access_expires_at: soon, refresh_token: 'rt', refresh_expires_at: soon, connected: true }] : [] };
  DB.rpc = { vol_movers_list: () => [{ symbol: 'SESA' }], vol_feed_note: a => { notes.push(a); return null; } }; notes = []; nasCalls = 0; schwabCalls = 0; };
const row = () => DB.tables.vol_accum.find(r => r.symbol === 'SESA');
const run = () => call({ mode: 'movers' });

// 1) pre-market, Schwab connected and answering: Schwab's number is used, Nasdaq is never asked
sinceOpen = -3600; schwab = 'ok'; nas = 'ok'; setup(); await run();
ok(row() && row().pre_vol === 4200000 && schwabCalls === 1 && nasCalls === 0, `Schwab answers: pre-market ${row()?.pre_vol} (one Schwab request, ${nasCalls} Nasdaq calls)`);
ok(notes.length >= 1 && notes.every(n => n.p_source === 'schwab'), `the feed monitor is told the source: ${[...new Set(notes.map(n => n.p_source))]}`);
ok(DB.tables.nasdaq_ask_log.some(r => r.kind === 'schwab:pre'), 'the knocking rules remember Schwab by its own name');
// 2) Schwab down: Nasdaq answers
schwab = '503'; setup(); await run();
ok(row() && row().pre_vol === 7000000 && nasCalls >= 1 && notes.some(n => n.p_source === 'nasdaq'), `Schwab fails → Nasdaq's ${row()?.pre_vol} is used, source reported nasdaq`);
// 3) Schwab not connected: Schwab is not even called, Nasdaq as before
schwab = 'ok'; setup(false); await run();
ok(schwabCalls === 0 && row() && row().pre_vol === 7000000, `not connected: no Schwab call (${schwabCalls}), Nasdaq answers ${row()?.pre_vol}`);
// 4) both down: unknown (NULL), never 0
schwab = 'down'; nas = 'down'; setup(); await run();
ok(!row() || (row().pre_vol === null && row().today_vol === null), `both down: unknown, not 0 (${JSON.stringify(row() && { pre: row().pre_vol, total: row().today_vol })})`);
clearInterval(keepAlive);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
