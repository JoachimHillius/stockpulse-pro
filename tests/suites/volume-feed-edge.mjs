// STEP 283: the volume feed in fast-scan. The real function file runs against a stub database and fake Yahoo / Nasdaq / Telegram.
// Source down, slow, blocked, rate-limited, unreadable, and recovered; a real zero is not the same as "no answer"; a slow source never holds the answer. Made-up stocks only.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : k === 'NASDAQ_TIMEOUT_MS' ? '3000' : 'x') } };   // the tests give Nasdaq 3 s, not 20
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const todayTxt = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
const keepAlive = setInterval(() => {}, 1000);   // Node does not keep the process alive for AbortSignal.timeout timers
let slowMs = 0, nas = 'ok', nasCalls = 0, flushes = 0, yahooBars = 0;
// pre-market right now: the pre-market window started an hour ago, the regular session starts in an hour
const chart = sym => { const n = Math.floor(Date.now() / 1000), ts = [n - 600, n - 540, n - 480];
  return Response.json({ chart: { result: [{ meta: { symbol: sym, regularMarketVolume: 0, currentTradingPeriod: { pre: { start: n - 3600, end: n + 3600 }, regular: { start: n + 3600, end: n + 3600 + 23400 }, post: { start: n + 3600 + 23400, end: n + 3600 + 37800 } } }, timestamp: ts, indicators: { quote: [{ volume: [yahooBars, yahooBars, yahooBars] }] } }] } }); };
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('api.nasdaq.com')) {
    nasCalls++;
    if (nas === 'down') throw new TypeError('fetch failed');
    if (slowMs) await new Promise(r => setTimeout(r, slowMs));
    if (nas === 'slow') return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
    if (nas === 'blocked') return new Response('denied', { status: 403 });
    if (nas === 'limited') return new Response('Too Many Requests', { status: 429 });
    if (nas === 'error') return new Response('oops', { status: 503 });
    if (nas === 'junk') return Response.json({ message: 'something else' });
    if (nas === 'zero') return Response.json({ data: { lastUpdateInfo: ['Data last updated ' + todayTxt + ' 04:23 AM ET.'], infoTable: { rows: [] } } });
    if (nas === 'yesterday') return Response.json({ data: { lastUpdateInfo: ['Data last updated Dec 1, 2020 04:23 AM ET.'], infoTable: { rows: [{ volume: '5,000,000' }] } } });
    return Response.json({ data: { lastUpdateInfo: ['Data last updated ' + todayTxt + ' 04:23 AM ET.'], infoTable: { rows: [{ volume: '33,150,858' }] } } });
  }
  if (url.includes('/v8/finance/chart/')) return chart(decodeURIComponent(url.match(/chart\/([^?]+)/)[1]));
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('telegram-outbox')) { flushes++; return Response.json({}); }
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const names = Array.from({ length: 8 }, (_, i) => 'FD' + String.fromCharCode(65 + i));
let notes = [], verdict = null;
const setup = (rows = []) => { DB.calls = []; DB.tables = { price_history: [], vol_accum: rows, telegram_outbox: [] };
  DB.rpc = { vol_movers_list: () => names.map(symbol => ({ symbol })), vol_feed_note: a => { notes.push(a); return verdict; } }; notes = []; flushes = 0; nasCalls = 0; };
const va = s => DB.tables.vol_accum.filter(r => r.symbol === s);
const all = () => names.map(s => va(s)[0]);
const texts = () => DB.tables.telegram_outbox.map(r => r.text);

// 1) the feed works
nas = 'ok'; yahooBars = 0; setup();
let res = await call({ mode: 'movers' });
ok(res.measured === 8 && res.unknown === 0 && res.nasdaq_ok === 8 && res.nasdaq_failed === 0, `working: 8 measured, none unknown (${JSON.stringify(res)})`);
ok(all().every(r => r && r.pre_vol === 33150858 && r.today_vol === 33150858), 'working: Nasdaq\'s pre-market volume is saved (Yahoo has none: its bars are 0)');
ok(notes.length === 1 && notes[0].p_ok === 8 && notes[0].p_fail === 0 && texts().length === 0, 'working: the monitor hears about it, no message is sent');

// 2) the feed is DOWN: unknown, never 0
for (const [mode, why] of [['down', 'no connection'], ['slow', 'timeout'], ['blocked', 'blocked'], ['limited', 'rate limit'], ['error', 'server error'], ['junk', 'unreadable answer']]) {
  nas = mode; setup(); const t0 = Date.now(); res = await call({ mode: 'movers' }); const secs = (Date.now() - t0) / 1000;
  ok(res.measured === 0 && res.unknown === 8 && res.nasdaq_failed === 3 && res.nasdaq_ok === 0, `${mode}: nothing measured, 8 UNKNOWN (${JSON.stringify(res)})`);
  ok(all().every(r => r && r.today_vol === null && r.pre_vol === null && r.reg_vol === null && r.post_vol === null), `${mode}: every reading is saved as unknown (NULL), not 0`);
  ok(notes.length === 1 && notes[0].p_ok === 0 && notes[0].p_fail === 3 && notes[0].p_why === why, `${mode}: the monitor is told every call failed, with the reason "${why}" (${notes[0] && notes[0].p_why})`);
  if (mode === 'slow') ok(secs < 8 && secs >= 2.5, `slow: each call gives up at the limit, all 8 in parallel (${secs.toFixed(1)} s, not one after the other)`);
  if (mode === 'junk') ok(nasCalls === 3, 'junk: an unreadable answer is not retried as another kind (3 calls, then the run stops)');
}
nas = 'down'; setup(); await call({ mode: 'movers' }); ok(nasCalls === 3, 'down: 3 failed calls in a row and the run stops (a failure does not trigger a second request)');

// 3) a real zero is not unknown
nas = 'zero'; setup(); res = await call({ mode: 'movers' });
ok(res.unknown === 0 && all().every(r => r && r.today_vol === 0 && r.pre_vol === 0), 'zero: Nasdaq answered and reported no trades → a real 0 is saved');
nas = 'yesterday'; setup(); res = await call({ mode: 'movers' });
ok(res.unknown === 0 && all().every(r => r && r.today_vol === 0), 'yesterday: Nasdaq still shows yesterday\'s numbers → today\'s volume is a real 0, not yesterday\'s 5M');

// 4) an earlier real reading is never lowered or erased by a failure
nas = 'down'; setup([{ symbol: 'FDA', d: todayET, pre_vol: 700, reg_vol: 0, post_vol: 0, today_vol: 700, updated_at: '2026-01-01T00:00:00.000Z' }]);
await call({ mode: 'movers' });
ok(va('FDA')[0].today_vol === 700 && va('FDA')[0].pre_vol === 700 && va('FDA')[0].updated_at !== '2026-01-01T00:00:00.000Z', 'a failure keeps the earlier reading (700) and marks it as tried now');
nas = 'zero'; setup([{ symbol: 'FDA', d: todayET, pre_vol: 700, reg_vol: 0, post_vol: 0, today_vol: 700, updated_at: '2026-01-01T00:00:00.000Z' }]);
await call({ mode: 'movers' }); ok(va('FDA')[0].today_vol === 700, 'a later "no trades" answer does not lower an earlier reading');

// 5) recovered: the unknown readings are measured again and become numbers
nas = 'down'; setup(); await call({ mode: 'movers' });
const unknownRows = DB.tables.vol_accum.map(r => ({ ...r })); DB.tables.nasdaq_ask_log.forEach(r => { r.asked_at = new Date(Date.now() - 31 * 60_000).toISOString(); });   // 31 minutes later: the test call is due
nas = 'ok'; DB.rpc.vol_feed_note = a => { notes.push(a); return 'up'; }; notes = [];
res = await call({ mode: 'movers' });
ok(res.measured === 8 && all().every(r => r.today_vol === 33150858) && unknownRows.every(r => r.today_vol === null), 'recovered: the same stocks now have real numbers');
ok(texts().length === 1 && /back/i.test(texts()[0]) && flushes === 1, `recovered: ONE "volume feed is back" message, sent at once (${texts().join(' | ').slice(0, 80)})`);

// 6) the messages: one when it goes down, none when the monitor says nothing
nas = 'down'; setup(); verdict = 'down'; await call({ mode: 'movers' });
ok(texts().length === 1 && /down/i.test(texts()[0]) && /n\/a/.test(texts()[0]) && /not affected/i.test(texts()[0]) && flushes === 1, `down: ONE message that says what is wrong and what still works (${texts()[0] && texts()[0].slice(0, 110)})`);
verdict = null; setup(); await call({ mode: 'movers' }); ok(texts().length === 0 && flushes === 0, 'the monitor says nothing (already told): no message');
verdict = 'down'; DB.rpc = { vol_movers_list: () => names.map(symbol => ({ symbol })), vol_feed_note: () => { throw new Error('database says no'); } }; DB.tables = { price_history: [], vol_accum: [], telegram_outbox: [] };
res = await call({ mode: 'movers' }); ok(res.unknown === 8, 'a failing monitor never stops the measuring');

// 7) a slow source never holds the answer: with a background runner the movers run answers at once
verdict = null; nas = 'slow'; setup(); const pending = []; globalThis.EdgeRuntime = { waitUntil: p => pending.push(p) };
let t0 = Date.now(); res = await call({ mode: 'movers' }); const answered = Date.now() - t0;
ok(res.accepted === true && answered < 500, `the movers run answers at once (${answered} ms) while Nasdaq is slow`);
ok(all().every(r => !r), 'the work has not finished yet at that moment');
await Promise.all(pending);
ok(all().every(r => r && r.today_vol === null) && notes.length === 1, 'and it finishes in the background: unknown readings saved, the monitor told');
delete globalThis.EdgeRuntime;

// 7b) slow but working (the real case on 12/17: Nasdaq answers after ~10 s): the numbers arrive
nas = 'ok'; slowMs = 1500; setup(); t0 = Date.now(); res = await call({ mode: 'movers' });
ok(res.measured === 8 && res.unknown === 0 && all().every(r => r.today_vol === 33150858) && Date.now() - t0 < 6000, `a slow but working Nasdaq (1.5 s here, 10 s live): all 8 measured in parallel (${Date.now() - t0} ms)`);
slowMs = 0;
// 7c) a total that is already final is not asked for again
const finalChart = globalThis.fetch; let askedFinal = 0;
globalThis.fetch = async (url, init) => { if (String(url).includes('api.nasdaq.com')) askedFinal++; if (String(url).includes('/v8/finance/chart/')) { const n = Math.floor(Date.now() / 1000); return Response.json({ chart: { result: [{ meta: { symbol: 'X', regularMarketVolume: 1000, currentTradingPeriod: { pre: { start: n - 40000, end: n - 7200 }, regular: { start: n - 7200, end: n + 7200 }, post: { start: n + 7200, end: n + 20000 } } }, timestamp: [n - 600], indicators: { quote: [{ volume: [5] }] } }] } }); } return finalChart(url, init); };
setup([{ symbol: 'FDA', d: todayET, pre_vol: 900, reg_vol: 0, post_vol: 0, today_vol: 900, updated_at: '2020-01-01T00:00:00.000Z' }]); DB.rpc.vol_movers_list = () => [{ symbol: 'FDA' }, { symbol: 'FDB' }]; await call({ mode: 'movers' });
ok(askedFinal === 1, `in the regular session a stock with a pre-market reading is not asked about its pre-market again; one without is (${askedFinal} Nasdaq call)`);
globalThis.fetch = finalChart;

// 8) probe: read-only look at every source from this server
nas = 'ok'; yahooBars = 1000; setup(); DB.calls = []; res = await call({ mode: 'probe', symbol: 'lvwr', nasdaq: true });
ok(res.symbol === 'LVWR' && res.nasdaq_pre.ok === true && res.nasdaq_pre.volume === 33150858 && typeof res.nasdaq_pre.ms === 'number' && res.yahoo_chart.premarket_volume === 3000 && res.yahoo_chart.bars_in_premarket === 3 && res.yahoo_session.session === true, `probe: shows each source's answer and time (${JSON.stringify(res).slice(0, 150)}…)`);
ok(!DB.calls.some(c => ['insert', 'upsert', 'update', 'delete'].includes(c[0])), 'probe: saves nothing');
nas = 'slow'; res = await call({ mode: 'probe', symbol: 'LVWR', nasdaq: true }); ok(res.nasdaq_pre.ok === false && res.nasdaq_pre.why === 'timeout', 'probe: a slow Nasdaq is reported as a timeout');
nas = 'ok'; res = await call({ mode: 'probe', symbol: '../../etc', nasdaq: true }); ok(/^[A-Z.\-]{1,7}$/.test(res.symbol), 'probe: the symbol is cleaned');

// 9) Yahoo has volume: it still counts when Nasdaq is down (a number is better than n/a)
nas = 'down'; yahooBars = 1000; setup(); res = await call({ mode: 'movers' });
ok(res.unknown === 8 && all().every(r => r.today_vol === null), 'Nasdaq down and Yahoo has some pre-market volume: still UNKNOWN (a partial number would be wrong, not just late)');

// 10) the source: the slow parts never hold prices, alarms or alerts
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/within\(volAccum\(.*budgetMs: 4_000/.test(src), 'an alert waits at most about 5 s for a volume');
ok(!/vol_refreshed: await refreshP/.test(src) && /background\(refreshP\)/.test(src), 'the end-of-run volume refresh runs in the background');
ok(!/AbortSignal\.timeout\(8_000\)/.test(src) && /NASDAQ_TIMEOUT_MS'\)\) \|\| 20_000/.test(src), 'Nasdaq gets 20 s (it answers in about 10), once per stock');
ok(/MOVERS_PARALLEL = 12/.test(src), 'the movers run asks 12 at a time (it was 30 on 12/17, the day Nasdaq stopped answering)');
ok(!/pre_vol: 0, reg_vol: 0, post_vol: 0, today_vol: 0/.test(src), 'no code writes a blanket zero row for "no answer" any more');
clearInterval(keepAlive); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
