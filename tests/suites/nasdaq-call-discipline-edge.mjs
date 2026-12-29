// 12/18: how often the pre-market / after-hours volume source is asked. Nasdaq refused everything from 12/17 10:06 ET, and the movers run kept knocking every 2 minutes.
// DOWN (3 failed calls in a row, across runs) = ONE test call per 30 minutes; UP = 6 at a time, 60 calls per run, biggest movers first, the same stock once per 10 minutes.
// If the state table cannot be read, no call is made. The real function file runs against a stub database and fake Yahoo / Nasdaq. Made-up stocks only.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : k === 'NASDAQ_TIMEOUT_MS' ? '3000' : 'x') } };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const keepAlive = setInterval(() => {}, 1000);
const todayTxt = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
let nas = 'ok', calls = [], inflight = 0, maxInflight = 0, delayMs = 0;
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('api.nasdaq.com')) {
    const sym = decodeURIComponent(url.match(/quote\/([^/]+(?:\/[^/]+)?)\/extended-trading/)[1]);
    calls.push({ sym, cls: /assetclass=etf/.test(url) ? 'etf' : 'stocks' }); inflight++; maxInflight = Math.max(maxInflight, inflight);
    try {
      if (delayMs) await new Promise(r => setTimeout(r, delayMs));
      if (nas === 'down') throw new TypeError('fetch failed');
      const rows = nas === 'zero' ? [{}] : [{ volume: '1,500,000' }];   // 'zero': Nasdaq answers but has no volume row (the stocks -> etf second try)
      return Response.json({ data: { lastUpdateInfo: ['Data last updated ' + todayTxt + ' 04:23 AM ET.'], infoTable: { rows } } });
    } finally { inflight--; }
  }
  if (url.includes('/v8/finance/chart/')) { const n = Math.floor(Date.now() / 1000), open = n + 3600;   // 1 hour before the open: pre-market
    return Response.json({ chart: { result: [{ meta: { symbol: 'X', regularMarketVolume: 0, currentTradingPeriod: { pre: { start: open - 19800, end: open }, regular: { start: open, end: open + 23400 }, post: { start: open + 23400, end: open + 37800 } } }, timestamp: [n - 60], indicators: { quote: [{ volume: [0] }] } }] } }); }
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('telegram-outbox')) return Response.json({});
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const names = Array.from({ length: 20 }, (_, i) => 'DSC' + String.fromCharCode(65 + i));   // biggest mover first: DSCA, DSCB, ...
const setup = ({ log = [], rows = [], list = names.slice(0, 10) } = {}) => { DB.calls = []; DB.failTables = undefined; DB.tables = { price_history: [], vol_accum: rows, telegram_outbox: [], nasdaq_ask_log: log, vol_feed_status: [{ id: 1, down: false }] };
  DB.rpc = { vol_movers_list: () => list.map(symbol => ({ symbol })), vol_feed_note: () => null }; calls = []; maxInflight = 0; };
const run = async () => call({ mode: 'movers' });
const feed = () => DB.tables.nasdaq_ask_log.find(r => r.symbol === '*' && r.kind === 'nasdaq:feed');
const minsAgo = m => new Date(Date.now() - m * 60_000).toISOString();
const feedRow = (fails, m) => ({ symbol: '*', kind: 'nasdaq:feed', fails, asked_at: minsAgo(m) });

// 1) DOWN, last call 5 minutes ago: nothing at all
setup({ log: [feedRow(3, 5)] }); nas = 'down'; await run();
ok(calls.length === 0, `down, last test 5 min ago: no Nasdaq call at all (${calls.length})`);
ok(DB.tables.vol_accum.every(r => r.today_vol === null), 'down: the movers show "volume n/a" (unknown, never 0)');
// 2) DOWN, 31 minutes since the last call: exactly ONE test call, then quiet again
setup({ log: [feedRow(3, 31)] }); nas = 'down'; await run();
ok(calls.length === 1 && calls[0].sym === 'DSCA', `down, 31 min: ONE test call, on the biggest mover (${JSON.stringify(calls)})`);
ok(feed().fails >= 3 && Date.now() - Date.parse(feed().asked_at) < 60_000, 'the failed test is remembered: next test in 30 minutes');
const before = calls.length; calls = []; await run();
ok(calls.length === 0, `right after a failed test: no call (${calls.length}); before it: ${before}`);
// 3) DOWN, the test works: back to normal rules in the same run
setup({ log: [feedRow(3, 31)] }); nas = 'ok'; delayMs = 30; await run(); delayMs = 0;
ok(calls.length === 10 && DB.tables.vol_accum.filter(r => r.pre_vol === 1500000).length === 10, `down + test answers: the 10 movers are measured (${calls.length} calls)`);
ok(feed().fails === 0, 'the feed is marked up again');
ok(maxInflight <= 6, `at most 6 calls at the same time (${maxInflight})`);
// 4) UP: at most 6 at a time, biggest movers first
setup({ list: names.slice(0, 20) }); nas = 'ok'; delayMs = 30; await run(); delayMs = 0;
ok(maxInflight <= 6 && maxInflight >= 2, `up: ${maxInflight} at the same time, never more than 6`);
ok(calls[0].sym === 'DSCA' && calls[1].sym === 'DSCB', `the biggest movers are asked first (${calls.slice(0, 3).map(c => c.sym).join(', ')})`);
// 5) the same stock is not asked again within 10 minutes
calls = []; await run();
ok(calls.length === 0, `second run 2 minutes later: nobody is asked again (${calls.length})`);
ok(DB.tables.vol_accum.filter(r => r.pre_vol === 1500000).length === 20, 'they keep their readings');
DB.tables.nasdaq_ask_log.forEach(r => { r.asked_at = minsAgo(11); }); calls = []; await run();
ok(calls.length === 20, `11 minutes later they may be asked again (${calls.length})`);
// 6) a stock that is skipped and has no reading shows "volume n/a"; one with a reading keeps it
setup({ log: [{ symbol: 'DSCA', kind: 'nasdaq:pre', fails: 0, asked_at: minsAgo(2) }, { symbol: 'DSCB', kind: 'nasdaq:pre', fails: 0, asked_at: minsAgo(2) }], rows: [{ symbol: 'DSCB', d: todayET, pre_vol: 700, reg_vol: 0, post_vol: null, today_vol: 700, updated_at: '2020-01-01T00:00:00.000Z' }], list: ['DSCA', 'DSCB', 'DSCC'] }); nas = 'ok'; await run();
const r = s => DB.tables.vol_accum.find(x => x.symbol === s);
ok(calls.length === 1 && calls[0].sym === 'DSCC' && r('DSCA').today_vol === null && r('DSCB').today_vol === 700, `asked 2 min ago: DSCA is "volume n/a", DSCB keeps its 700, only DSCC is asked (${calls.map(c => c.sym)})`);
// 7) at most 60 calls per run (the stocks -> etf second try counts as a call)
setup({ list: names.slice(0, 20) }); nas = 'zero';
const bigList = Array.from({ length: 48 }, (_, i) => 'ZZ' + String.fromCharCode(65 + (i % 26)) + (i > 25 ? 'X' : '')); DB.rpc.vol_movers_list = () => bigList.map(symbol => ({ symbol })); await run();
ok(calls.length >= 50 && calls.length <= 66, `48 stocks, each needing 2 calls: stops near 60 calls, not 96 (${calls.length})`);
// 8) three failures in a row (across runs) = down again
setup({ log: [feedRow(2, 1)], list: ['DSCA'] }); nas = 'down'; await run();
ok(calls.length === 1 && feed().fails === 3, `2 failed before + 1 now = 3 in a row: down (${feed().fails})`);
calls = []; await run(); ok(calls.length === 0, 'and the next run does not ask');
setup({ list: names.slice(0, 10) }); nas = 'down'; await run();
ok(calls.length >= 3 && calls.length <= 8 && feed().fails >= 3, `up, then every call fails: stops after the first few failures, not 10 (${calls.length})`);
// 9) the state table cannot be read: no call at all
setup(); DB.failTables = ['nasdaq_ask_log']; nas = 'ok'; await run();
ok(calls.length === 0, `state table missing: no Nasdaq call (${calls.length})`);
// 10) the read-only check never calls a source; the probe only with nasdaq:true
setup(); nas = 'ok'; await call({ mode: 'measure_dry', symbols: ['DSCA', 'DSCB'] });
ok(calls.length === 0, 'measure_dry: no Nasdaq call');
setup(); await call({ mode: 'probe', symbol: 'DSCA' });
ok(calls.length === 0, 'probe without nasdaq:true: no Nasdaq call');
// 11) the code: sources are a list, nothing else changes who we are
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/volumeSources = \(supa: any\): VolumeSource\[\] => \[schwabVolumeSource\(supa\), \{ name: 'nasdaq', ext: nasdaqExt \}\]/.test(src), 'two sources (STEP 326): Schwab first, Nasdaq as the fallback, the list is where another one goes');
ok(/SRC_PARALLEL = 6, SRC_CALLS_PER_RUN = 60, SRC_RESPACE_MS = 10 \* 60_000, SRC_TEST_EVERY_MS = 30 \* 60_000, SRC_FAILS_TO_DOWN = 3/.test(src), 'the limits: 6 at a time, 60 per run, 10 minutes per stock, test every 30 minutes, 3 failures');
ok(!/proxy|HTTPS_PROXY|createHttpClient|X-Forwarded/i.test(src.split('\n').filter(l => !l.trim().startsWith('//')).join('\n')), 'no proxy, no forwarded address, no custom client');
ok((src.match(/api\.nasdaq\.com/g) || []).length === 1, 'one place talks to Nasdaq');
const mig = fs.readFileSync(new URL('../../supabase/migrations/20261245_nasdaq_ask_log.sql', import.meta.url), 'utf8');
ok(/enable row level security/.test(mig) && /revoke all on public\.nasdaq_ask_log from public, anon, authenticated/.test(mig) && !/create policy|grant /i.test(mig), 'migration: row level security on, nobody but the server can read or write');
ok(!/secret|Bearer|eyJ|sb_|api_key|https:\/\//i.test(mig), 'migration: no key, no address');
console.log(fails ? `FAILED ${fails}` : 'ALL PASS'); clearInterval(keepAlive); process.exit(fails ? 1 : 0);
