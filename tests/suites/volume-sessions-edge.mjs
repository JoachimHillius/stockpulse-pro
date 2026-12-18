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
let sinceOpen = -3600, metaVol = 0, regBars = 0, firstBarV = 0, nasPre = 33150858, nasPost = 5000000, nas = 'ok', nasCalls = 0, flushes = 0, postBarV = 0;
const chart = sym => { const n = Math.floor(Date.now() / 1000), open = n - sinceOpen, ts = [n - 120, n - 60];
  const bars = sinceOpen < 0 ? [0, 0] : [firstBarV, Math.max(regBars - firstBarV, 0)];   // the first regular bar holds the pre-market shares when Yahoo includes them
  if (sinceOpen >= 0) { ts[0] = open + 1; ts[1] = open + 2; }   // the regular-session bars stay in the day's data after the close
  if (postBarV > 0 && sinceOpen >= 23400 + 120) { ts.push(open + 23400 + 120); bars.push(postBarV); }   // 12/17: ONE bar at 16:02 carried the whole regular-session count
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

const ctx = (o) => { sinceOpen = o.since; metaVol = o.meta ?? 0; regBars = o.bars ?? 0; firstBarV = o.first ?? 0; nas = o.nas ?? 'ok'; nasPre = o.nasPre ?? nasPre; nasPost = o.nasPost ?? nasPost; postBarV = o.postBar ?? 0; };
const near = (a, b, pct = 0.5) => Math.abs(a - b) <= b * pct / 100;
// 9:29 — still pre-market: Nasdaq's number is the total
ctx({ since: -60, nasPre: 131700000 }); setup([saved()]); await run();
ok(row().pre_vol === 131700000 && row().today_vol === 131700000 && row().reg_vol === 0, `9:29: pre-market 131.7M, total 131.7M (${JSON.stringify(row())})`);
ctx({ since: -60, nas: 'down' }); setup([saved()]); await run();
ok(row().pre_vol === 131695490 && row().today_vol === 131695490, `9:29, Nasdaq down: the saved pre-market number stays (${row().pre_vol})`);
// 9:30:03 — the session changed, the first bar does not exist yet; Yahoo's total (151.0M) already holds the pre-market shares
ctx({ since: 3, meta: 151003921, bars: 0, first: 0 }); setup([saved()]); await run();
ok(row().pre_vol === 131695490 && nasCalls === 0, `9:30: the pre-market number is NOT lost (${row().pre_vol}) and Nasdaq is not asked (${nasCalls})`);
ok(row().today_vol === 151003921 && row().reg_vol === 151003921 - 131695490, `9:30:03: no bar yet, Yahoo's total covers pre-market: total 151.0M, regular ${row().reg_vol} (not 131.7M + 151.0M)`);
// WIMI 12:25: Nasdaq pre 133.3M, first bar 135.0M, regular bars 167.8M, Yahoo total 167.8M
ctx({ since: 10500, nasPre: 133252070, meta: 167800000, bars: 167800000, first: 135000000 }); setup([saved({ pre_vol: 133252070, today_vol: 133252070 })]); await run();
ok(near(row().today_vol, 167800000, 2) && row().pre_vol === 133252070 && near(row().reg_vol, 34547930, 1), `WIMI: total ${row().today_vol} = Yahoo's 167.8M (not 301M); pre 133.3M, regular ${row().reg_vol}`);
ok(row().pre_vol + row().reg_vol + row().post_vol === row().today_vol, 'WIMI: pre + regular + after-hours = the total');
// LVWR: pre 131.7M, first bar 153.6M, regular bars 239.2M, total 239.3M
ctx({ since: 10500, meta: 239300000, bars: 239200000, first: 153600000 }); setup([saved()]); await run();
ok(near(row().today_vol, 239300000, 2), `LVWR: total ${row().today_vol} = Yahoo's 239.3M`);
// IMCC: pre 83.7M, first bar 85.5M, regular bars 112.7M
ctx({ since: 10500, meta: 112700000, bars: 112700000, first: 85500000 }); setup([saved({ pre_vol: 83702367, today_vol: 83702367 })]); await run();
ok(near(row().today_vol, 112700000, 2), `IMCC: total ${row().today_vol} = Yahoo's 112.7M`);
// LVWR 12/17: Yahoo's minute bars sum to 499.6M, exactly double the day total (255.7M). The total is the truth: never the larger of the two
ctx({ since: 10500, meta: 255747631, bars: 499622712, first: 153649868 }); setup([saved()]); await run();
ok(row().today_vol === 255747631 && row().pre_vol === 131695490 && row().reg_vol === 255747631 - 131695490, `LVWR: bars exactly double the total -> today_vol is the total ${row().today_vol} (255.7M), not 499.6M`);
// ...and the wrong number already saved goes DOWN (it was stored as 499.5M with a pre-market of 0 by the old code)
ctx({ since: 10500, meta: 255747631, bars: 499622712, first: 153649868 }); setup([saved({ pre_vol: 0, reg_vol: 499504976, today_vol: 499504976 })]); await run();
ok(row().today_vol === 255747631, `a wrong saved number is corrected downwards: 499.5M -> ${row().today_vol}`);
// Yahoo's total missing: the bars are used (and only then)
ctx({ since: 10500, meta: 0, bars: 167800000, first: 135000000 }); setup([saved({ pre_vol: 133252070, today_vol: 133252070 })]); await run();
ok(row().today_vol === 167800000, `no Yahoo total: the minute bars are used (${row().today_vol})`);
// the total only slightly different from the bars: the total wins, not the larger
ctx({ since: 10500, meta: 100000000, bars: 101500000, first: 90000000 }); setup([saved({ pre_vol: 83702367, today_vol: 83702367 })]); await run();
ok(row().today_vol === 100000000, `total 100.0M vs bars 101.5M: the total (${row().today_vol})`);
// HUBC 12/16: pre 63M, Yahoo's total only 4.1M, first bar 0.5M: Yahoo clearly does not hold it, so it is added
ctx({ since: 10500, meta: 4144501, bars: 4144501, first: 500000 }); setup([saved({ pre_vol: 63000161, today_vol: 63000161 })]); await run();
ok(row().today_vol === 63000161 + 4144501 && row().reg_vol === 4144501 && row().pre_vol === 63000161, `HUBC: pre-market 63.0M is added to the regular 4.1M = 67.1M (${row().today_vol})`);
// Nasdaq down in regular hours: nothing lost, no calls, no report
ctx({ since: 10500, nas: 'down', meta: 167800000, bars: 167800000, first: 135000000 }); setup([saved({ pre_vol: 133252070, today_vol: 133252070 })]); await run();
ok(row().pre_vol === 133252070 && near(row().today_vol, 167800000, 0.1) && nasCalls === 0 && notes.every(n => n.p_ok === 0 && n.p_fail === 0) && texts().length === 0, 'regular hours, Nasdaq down: pre-market kept, total right, no calls, no report');
// 9:31
ctx({ since: 70, meta: 160000000, bars: 160000000, first: 135000000 }); setup([saved({ pre_vol: 131695490, today_vol: 151003921 })]); await run();
ok(row().pre_vol === 131695490 && row().today_vol === 160000000, `9:31: total follows Yahoo (${row().today_vol}), pre-market unchanged`);
// pre-market never measured, regular hours, Nasdaq down: pre unknown (NULL), asked again later; nothing is reported
ctx({ since: 10500, nas: 'down', meta: 50000000, bars: 50000000, first: 1000000 }); setup([saved({ pre_vol: null, reg_vol: null, today_vol: null })]); await run();
ok(row().pre_vol === null && row().today_vol === 50000000, `regular hours, pre-market never measured, Nasdaq down: pre stays unknown, total from Yahoo (${row().pre_vol} / ${row().today_vol})`);
ok(notes.length === 1 && notes[0].p_ok === 0 && notes[0].p_fail === 0 && texts().length === 0, `...and the feed monitor hears nothing: ${JSON.stringify(notes[0])}`);
verdict = 'down'; setup([saved({ pre_vol: null, reg_vol: null, today_vol: null })]); await run(); ok(texts().length === 0, 'regular hours: even if the monitor said "down", NO Telegram message'); verdict = null;
// 15:59 / 16:00 / 16:01
ctx({ since: 23400 - 60, nas: 'down', meta: 340000000, bars: 340000000, first: 101000000 }); setup([saved({ pre_vol: 100000000, post_vol: null, today_vol: 340000000 })]); await run();
ok(row().today_vol === 340000000 && row().pre_vol === 100000000 && notes[0].p_ok === 0 && notes[0].p_fail === 0 && texts().length === 0 && nasCalls === 0, `15:59, Nasdaq down: no warning, no Nasdaq calls (${nasCalls})`);
// 16:01 AMOD-like: the quote grew only by late closing prints (9M), after-hours 80M is added on top
ctx({ since: 23400 + 60, nas: 'ok', nasPost: 80000000, meta: 349000000, bars: 340000000, first: 101000000 }); setup([saved({ pre_vol: 100000000, post_vol: null, today_vol: 340000000 })]); await run();
ok(row().pre_vol === 100000000 && row().post_vol === 80000000 && row().reg_vol === 249000000 && row().today_vol === 429000000, `16:01: pre 100M + regular 249M + after-hours 80M = 429M, once (${JSON.stringify(row())})`);
// ... and if Yahoo's total DID grow by the after-hours amount, it is not added twice
ctx({ since: 23400 + 600, nas: 'ok', nasPost: 80000000, meta: 420000000, bars: 340000000, first: 101000000 }); setup([saved({ pre_vol: 100000000, post_vol: null, today_vol: 340000000 })]); await run();
ok(row().post_vol === 80000000 && row().reg_vol === 240000000 && row().today_vol === 420000000, `Yahoo's total already holds the after-hours shares: total stays 420M, not 500M (${row().today_vol})`);
ctx({ since: 23400 + 60, nas: 'down', meta: 349000000, bars: 340000000, first: 101000000 }); setup([saved({ pre_vol: 100000000, post_vol: 40000000, reg_vol: 249000000, today_vol: 389000000 })]); verdict = 'down'; await run();
ok(row().post_vol === 40000000 && row().pre_vol === 100000000 && row().today_vol === 389000000, `16:01, Nasdaq down: the saved pre and after-hours numbers stay (${row().pre_vol} / ${row().post_vol})`);
ok(notes[0].p_fail === 1 && texts().length === 1 && /after-hours/.test(texts()[0]) && !/pre-market/.test(texts()[0]), `16:01, Nasdaq down: the message says AFTER-HOURS volume (${texts()[0] && texts()[0].slice(0, 90)})`);
verdict = null;
// 20:00 and later: after-hours is final
ctx({ since: 37800 + 5, nas: 'down', meta: 349000000, bars: 340000000, first: 101000000 }); setup([saved({ pre_vol: 100000000, post_vol: 40000000, reg_vol: 249000000, today_vol: 389000000 })]); await run();
ok(nasCalls === 0 && row().post_vol === 40000000 && row().pre_vol === 100000000 && row().today_vol === 389000000, `20:00: both totals final and kept, Nasdaq not asked, nothing counted twice (${JSON.stringify(row())})`);
// pre-market down: message names PRE-MARKET
sinceOpen = -600; metaVol = 0; regBars = 0; firstBarV = 0; nas = 'down'; verdict = 'down'; setup([]); DB.rpc.vol_movers_list = () => ['A1', 'A2', 'A3', 'A4'].map(symbol => ({ symbol })); await run();
ok(texts().length === 1 && /pre-market/.test(texts()[0]) && !/after-hours/.test(texts()[0]), `pre-market, Nasdaq down: message says PRE-MARKET volume (${texts()[0] && texts()[0].slice(0, 90)})`);
verdict = 'up'; nas = 'ok'; setup([]); DB.rpc.vol_movers_list = () => ['A1', 'A2', 'A3', 'A4'].map(symbol => ({ symbol })); await run();
ok(texts().length === 1 && /back/.test(texts()[0]) && /pre-market/i.test(texts()[0]), 'pre-market, Nasdaq back: ONE "back" message');
verdict = null;
// gentle: a refusing Nasdaq is not asked 48 times
sinceOpen = -600; nas = 'down'; setup([]); DB.rpc.vol_movers_list = () => Array.from({ length: 48 }, (_, i) => 'G' + String(i).padStart(2, '0')).map(symbol => ({ symbol })); await run();
ok(nasCalls <= 14, `Nasdaq refusing: the run stops asking after the first failures (${nasCalls} calls for 48 stocks, not 48+)`);
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/MOVERS_PARALLEL = 12/.test(src) && /MOVERS_PER_RUN = 48/.test(src), 'movers run: 12 at a time, 48 per run');

// 12/17 MRK / OPTU: Yahoo's one bar at 16:02 holds the whole regular-session count (14,193,989). It is NOT after-hours trading.
ctx({ since: 23400 + 25 * 60, nas: 'down', meta: 14571015, bars: 11312612, first: 2312928, postBar: 14193989 }); setup([saved({ pre_vol: 0, reg_vol: 10931652, post_vol: null, today_vol: 10931652 })]); await run();
ok(row().post_vol === null && row().today_vol === 14571015 && row().reg_vol === 14571015, `MRK 16:25, Nasdaq down: after-hours unknown (NULL), total = Yahoo's 14,571,015 (${JSON.stringify(row())})`);
ctx({ since: 23400 + 25 * 60, nas: 'down', meta: 14571015, bars: 11312612, first: 2312928, postBar: 14193989 }); setup([saved({ pre_vol: 0, reg_vol: 14193989, post_vol: 14193989, today_vol: 28387978 })]); await run();
ok(row().post_vol === null && row().today_vol === 14571015, `MRK: the WRONG saved after-hours 14,193,989 does not survive max() (${JSON.stringify(row())})`);
ctx({ since: 23400 + 25 * 60, nas: 'ok', nasPost: 2500000, meta: 14571015, bars: 11312612, first: 2312928, postBar: 14193989 }); setup([saved({ pre_vol: 0, reg_vol: 14193989, post_vol: 14193989, today_vol: 28387978 })]); await run();
ok(row().post_vol === 2500000 && row().today_vol === 14571015, `MRK, Nasdaq answers 2.5M: after-hours 2.5M (the replaced wrong 14.19M is gone); Yahoo's total already grew by more than that past the bar sum, so it holds it: total stays 14,571,015 (${JSON.stringify(row())})`);
ctx({ since: 23400 + 25 * 60, nas: 'down', meta: 20000000, bars: 15000000, first: 2000000, postBar: 1000000 }); setup([saved({ pre_vol: 0, reg_vol: 20000000, post_vol: 4000000, today_vol: 24000000 })]); await run();
ok(row().post_vol === 4000000 && row().today_vol === 20000000, `a real saved Nasdaq after-hours number (4M: above any Yahoo bar, far below the day total) still stays when Nasdaq is down (${JSON.stringify(row())})`);
ctx({ since: 23400 + 25 * 60, nas: 'down', meta: 47481544, bars: 129285520, first: 988422, postBar: 47211229 }); setup([saved({ pre_vol: 0, reg_vol: 47211229, post_vol: 47211229, today_vol: 94422458 })]); await run();
ok(row().post_vol === null && row().today_vol === 47481544, `OPTU: broken bars + one 16:02 bar -> after-hours NULL, total = Yahoo's 47,481,544 (${JSON.stringify(row())})`);
ctx({ since: 23400 + 25 * 60, nas: 'down', meta: 10701293, bars: 9171525, first: 1000000 }); setup([saved({ pre_vol: 0, reg_vol: 10701293, post_vol: 10590261, today_vol: 21291554 })]); await run();
ok(row().post_vol === null && row().today_vol === 10701293, `EQT/TTI: Yahoo later dropped the big bar, the wrong saved after-hours (99% of the day total) is still dropped (${JSON.stringify(row())})`);
clearInterval(keepAlive); process.exit(fails ? 1 : 0);
