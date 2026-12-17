// 12/17: volume across the session changes (9:29-9:31, 15:59-16:01, 20:00), Nasdaq down in each session, and every share counted once.
// (old header) STEP 283: the volume feed in fast-scan. The real function file runs against a stub database and fake Yahoo / Nasdaq / Telegram.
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
const keepAlive = setInterval(() => {}, 1000);
const todayTxt = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
// the session clock is the chart's own: "now" sits at offsetFromOpen seconds after the regular session opened (negative = before)
let sinceOpen = -3600, metaVol = 0, regBars = 0, nasPre = 33150858, nasPost = 5000000, nas = 'ok', nasCalls = 0, flushes = 0;
const chart = sym => { const n = Math.floor(Date.now() / 1000), open = n - sinceOpen, ts = [n - 120, n - 60];
  const bars = sinceOpen < 0 ? [0, 0] : [regBars / 2, regBars / 2];
  if (sinceOpen >= 0) { ts[0] = open + 1; ts[1] = open + 2; }   // the regular-session bars stay in the day's data after the close
  return Response.json({ chart: { result: [{ meta: { symbol: sym, regularMarketVolume: metaVol, currentTradingPeriod: { pre: { start: open - 19800, end: open }, regular: { start: open, end: open + 23400 }, post: { start: open + 23400, end: open + 37800 } } }, timestamp: ts, indicators: { quote: [{ volume: bars }] } }] } }); };
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('api.nasdaq.com')) {
    nasCalls++;
    if (nas === 'down') throw new TypeError('fetch failed');
    const type = /markettype=post/.test(url) ? 'post' : 'pre';
    return Response.json({ data: { lastUpdateInfo: ['Data last updated ' + todayTxt + ' 04:23 AM ET.'], infoTable: { rows: [{ volume: String(type === 'post' ? nasPost : nasPre).replace(/\B(?=(\d{3})+(?!\d))/g, ',') }] } } });
  }
  if (url.includes('/v8/finance/chart/')) return chart(decodeURIComponent(url.match(/chart\/([^?]+)/)[1]));
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('telegram-outbox')) { flushes++; return Response.json({}); }
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
let notes = [], verdict = null;
const setup = (rows = []) => { DB.calls = []; DB.tables = { price_history: [], vol_accum: rows, telegram_outbox: [] };
  DB.rpc = { vol_movers_list: () => [{ symbol: 'SESA' }], vol_feed_note: a => { notes.push(a); return verdict; } }; notes = []; flushes = 0; nasCalls = 0; };
const row = () => DB.tables.vol_accum.find(r => r.symbol === 'SESA');
const texts = () => DB.tables.telegram_outbox.map(r => r.text);
const saved = (o = {}) => ({ symbol: 'SESA', d: todayET, pre_vol: 131695490, reg_vol: 0, post_vol: 0, today_vol: 131695490, prev_vol: 5e6, ...o });
const run = async () => call({ mode: 'movers' });
const sess = (t, extra = {}) => { sinceOpen = t; Object.assign(globalThis, extra); };

// 9:29 — still pre-market: Nasdaq's number is the total
sinceOpen = -60; metaVol = 0; regBars = 0; nas = 'ok'; nasPre = 131700000; setup([saved()]); await run();
ok(row().pre_vol === 131700000 && row().today_vol === 131700000 && row().reg_vol === 0, `9:29: pre-market 131.7M, total 131.7M (${JSON.stringify(row())})`);
// 9:29, Nasdaq down: the saved number stays
nas = 'down'; setup([saved()]); await run();
ok(row().pre_vol === 131695490 && row().today_vol === 131695490, `9:29, Nasdaq down: the saved pre-market number stays (${row().pre_vol})`);
// 9:30:03 — the session changed. Yahoo's day total (151.0M) already contains the 131.7M pre-market shares
sinceOpen = 3; metaVol = 151003921; regBars = 19000000; nas = 'ok'; setup([saved({ pre_vol: 131695490 })]); await run();
ok(row().pre_vol === 131695490, `9:30: the pre-market number is NOT lost (${row().pre_vol}, it was saved as 0 before the fix)`);
ok(nasCalls === 0, `9:30: pre-market is final, Nasdaq is not asked (${nasCalls} calls)`);
ok(row().today_vol === 151003921 && row().reg_vol === 151003921 - 131695490 && row().post_vol === 0, `9:30: every share once: total = Yahoo's 151.0M, not 131.7M + 151.0M (${row().today_vol} / reg ${row().reg_vol})`);
ok(row().pre_vol + row().reg_vol + row().post_vol === row().today_vol, '9:30: pre + regular + after-hours add up to the total');
nas = 'down'; setup([saved({ pre_vol: 131695490 })]); await run();
ok(row().pre_vol === 131695490 && row().today_vol === 151003921 && notes.every(n => n.p_ok === 0 && n.p_fail === 0) && texts().length === 0 && nasCalls === 0, `9:30, Nasdaq down: nothing lost, nothing reported to the feed monitor`);
// 9:31: it grows, pre stays
sinceOpen = 70; metaVol = 160000000; setup([saved({ pre_vol: 131695490, reg_vol: 19308431, today_vol: 151003921 })]); await run();
ok(row().pre_vol === 131695490 && row().today_vol === 160000000, `9:31: total follows Yahoo (${row().today_vol}), pre-market unchanged`);
// the regular bars are bigger than the pre-market-free part of the quote: the larger honest count wins, still no double count
metaVol = 0; regBars = 30000000; setup([saved({ pre_vol: 100000000, today_vol: 100000000 })]); await run();
ok(row().today_vol === 130000000 && row().reg_vol === 30000000, `a quote that is missing: pre-market + regular bars = 130M (${row().today_vol})`);
// no pre-market number ever saved, regular hours, Nasdaq down: unknown pre stays NULL (asked again later), the total is Yahoo's
metaVol = 50000000; regBars = 20000000; nas = 'down'; setup([saved({ pre_vol: null, reg_vol: null, today_vol: null })]); await run();
ok(row().pre_vol === null && row().today_vol === 50000000, `regular hours, pre-market never measured, Nasdaq down: pre stays unknown (null), total from Yahoo (${row().pre_vol} / ${row().today_vol})`);
ok(notes.length === 1 && notes[0].p_ok === 0 && notes[0].p_fail === 0 && texts().length === 0, `...and the feed monitor hears nothing (a catch-up call is not the live feed): ${JSON.stringify(notes[0])}`);
verdict = 'down'; setup([saved({ pre_vol: null, reg_vol: null, today_vol: null })]); await run(); ok(texts().length === 0, 'regular hours: even if the monitor said "down", NO Telegram message'); verdict = null;
// 10 stocks asking Nasdaq in the regular session: gentle
// 15:59 / 16:00 / 16:01
sinceOpen = 23400 - 60; metaVol = 380000000; regBars = 240000000; nas = 'down'; setup([saved({ pre_vol: 100000000, post_vol: null, today_vol: 380000000 })]); await run();
ok(row().today_vol === 380000000 && row().pre_vol === 100000000 && notes[0].p_ok === 0 && notes[0].p_fail === 0 && texts().length === 0 && nasCalls === 0, `15:59, Nasdaq down: no warning, no Nasdaq calls (${nasCalls})`);
sinceOpen = 23400 + 60; metaVol = 330000000; nas = 'ok'; nasPost = 5000000; setup([saved({ pre_vol: 100000000, post_vol: null, reg_vol: 280000000, today_vol: 380000000 })]); await run();
ok(row().pre_vol === 100000000 && row().post_vol === 5000000 && row().today_vol === 100000000 + 240000000 + 5000000 && row().reg_vol === 240000000, `16:01: after-hours 5M joins pre 100M + regular 240M = 345M, once (${JSON.stringify(row())})`);
nas = 'down'; setup([saved({ pre_vol: 100000000, post_vol: 3000000, reg_vol: 240000000, today_vol: 343000000 })]); verdict = 'down'; await run();
ok(row().post_vol === 3000000 && row().pre_vol === 100000000 && row().today_vol === 343000000, `16:01, Nasdaq down: the saved pre and after-hours numbers stay (${row().pre_vol} / ${row().post_vol})`);
ok(notes[0].p_fail === 1 && texts().length === 1 && /after-hours/.test(texts()[0]) && !/pre-market/.test(texts()[0]), `16:01, Nasdaq down: the message says AFTER-HOURS volume (${texts()[0] && texts()[0].slice(0, 90)})`);
verdict = null;
// 20:00 and later: after-hours is final
sinceOpen = 37800 + 5; nas = 'down'; metaVol = 450000000; regBars = 0; setup([saved({ pre_vol: 100000000, post_vol: 5000000, reg_vol: 240000000, today_vol: 345000000 })]); await run();
ok(nasCalls === 0 && row().post_vol === 5000000 && row().pre_vol === 100000000 && row().today_vol === 450000000, `20:00: both totals final and kept, Nasdaq not asked, total = Yahoo's day total (${JSON.stringify(row())})`);
// pre-market down: message names PRE-MARKET
sinceOpen = -600; metaVol = 0; regBars = 0; nas = 'down'; verdict = 'down'; setup([]); DB.rpc.vol_movers_list = () => ['A1', 'A2', 'A3', 'A4'].map(symbol => ({ symbol })); await run();
ok(texts().length === 1 && /pre-market/.test(texts()[0]) && !/after-hours/.test(texts()[0]), `pre-market, Nasdaq down: message says PRE-MARKET volume (${texts()[0] && texts()[0].slice(0, 90)})`);
verdict = 'up'; nas = 'ok'; setup([]); DB.rpc.vol_movers_list = () => ['A1', 'A2', 'A3', 'A4'].map(symbol => ({ symbol })); await run();
ok(texts().length === 1 && /back/.test(texts()[0]) && /pre-market/i.test(texts()[0]), 'pre-market, Nasdaq back: ONE "back" message');
verdict = null;
// gentle: a refusing Nasdaq is not asked 48 times
sinceOpen = -600; nas = 'down'; setup([]); DB.rpc.vol_movers_list = () => Array.from({ length: 48 }, (_, i) => 'G' + String(i).padStart(2, '0')).map(symbol => ({ symbol })); await run();
ok(nasCalls <= 14, `Nasdaq refusing: the run stops asking after the first failures (${nasCalls} calls for 48 stocks, not 48+)`);
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/MOVERS_PARALLEL = 12/.test(src) && /MOVERS_PER_RUN = 48/.test(src), 'movers run: 12 at a time, 48 per run');
clearInterval(keepAlive); process.exit(fails ? 1 : 0);
