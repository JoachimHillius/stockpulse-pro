// Same-day pattern inside the REAL fast-scan file: stub database, fake Yahoo, frozen clock. Nothing is sent anywhere.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const keepAlive = setInterval(() => {}, 1000);
let pct = 40, px = 2.12, secCalls = 0;
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('api.nasdaq.com')) throw new TypeError('fetch failed');
  if (url.includes('sec.gov')) { secCalls++; return new Response('', { status: 503 }); }   // EDGAR does not answer: "not checked"
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('/v7/finance/quote')) return Response.json({ quoteResponse: { result: [{ symbol: 'TKLF', marketState: 'REGULAR', regularMarketPrice: px, regularMarketChangePercent: pct, regularMarketPreviousClose: 1.45, regularMarketVolume: 824000 }] } });
  if (url.includes('/v8/finance/chart/') || url.includes('interval=15m')) return new Response('', { status: 404 });
  if (url.includes('telegram-outbox')) return Response.json({});
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const nowS = Math.floor(Date.now() / 1000), aligned = Math.floor(nowS / 300) * 300;
// TKLF's shape (5-minute buckets) ending at the current bucket: 06:00 ... 06:35 -> the setup is found at the last one
const hl = [[1.90, 1.55], [1.90, 1.45], [1.95, 1.58], [2.13, 1.59], [2.15, 1.94], [2.11, 1.88], [2.18, 1.98], [2.14, 2.00]];
const pts = (upto = hl.length) => hl.slice(0, upto).map(([hi, lo], i, a) => ({ t: aligned - (a.length - 1 - i) * 300, hi, lo, low0: 1.45 }));
const sent = new Set(); let boxCalls = 0, flagSaves = [];
const setup = ({ series = [{ symbol: 'TKLF', pts: pts() }], mute = false } = {}) => {
  DB.calls = []; boxCalls = 0;
  DB.tables = { fast_watch: [{ symbol: 'TKLF' }], tg_mute: mute ? [{ symbol: 'TKLF' }] : [], telegram_outbox: [], fast_ticks: [{ symbol: 'TKLF', at: new Date(Date.now() - 60_000).toISOString(), px: 2.12 }], fast_alerts: [], fast_session: [{ symbol: 'TKLF', d: new Date().toISOString().slice(0, 10), sess: 'reg', hi: 2.12, lo: 2.0, hi_sent: null, lo_sent: null }], vol_accum: [], tg_state: [], intraday_px: [] };   // the stock is already being watched (not a first sighting, STEP 302)
  DB.rpc = { alarm_eval: () => 0, breakout_live: () => [], intraday_series: () => series, intraday_claim: a => { const k = a.p_symbol + a.p_kind; if (sent.has(k) || mute) return false; sent.add(k); return true; },
    intraday_boxes: () => { boxCalls++; return { boxes: 2, float_shares: 364000, flag_state: flagSaves.length ? 'none' : 'not checked' }; }, breakout_flag_save: a => { flagSaves.push(a); return null; } };
};
const texts = () => DB.tables.telegram_outbox.map(r => r.text);
sent.clear(); setup(); await call({ force: true });
ok(DB.tables.intraday_px.length === 1 && DB.tables.intraday_px[0].symbol === 'TKLF' && DB.tables.intraday_px[0].px === 2.12 && DB.tables.intraday_px[0].day_low != null, 'a stock up 40% today: one price is written to the memory (price, the day\'s low)');
ok(DB.tables.intraday_px[0].at.endsWith(':00.000Z'), 'one price per minute (the time is cut to the minute)');
ok(texts().length === 1 && texts()[0].startsWith('⭐⭐⭐ SETUP TODAY TKLF · $2.12 · breakout above $2.18') && texts()[0].includes('Boxes: 2 of 5 · Float 364K') && texts()[0].includes('volume 824K'), 'the SETUP TODAY message goes into the outbox');
ok(flagSaves.length === 1 && flagSaves[0].p_state === 'not checked' && secCalls > 0 && boxCalls === 2, 'no fresh EDGAR check: it is run now (identified, a few calls); EDGAR did not answer -> "not checked" is saved and the boxes are read again');
const n1 = texts().length; setup(); await call({ force: true });
ok(texts().length === 0 && n1 === 1, 'the next minute (or a job that runs twice): no second message');
pct = 10; sent.clear(); setup(); await call({ force: true });
ok(DB.tables.intraday_px.length === 0, 'a stock up only 10%: nothing is written to the memory');
pct = 40; sent.clear(); setup({ mute: true }); await call({ force: true });
ok(texts().length === 0, 'a muted ticker gets nothing');
sent.clear(); setup(); DB.rpc.intraday_series = () => { throw new Error('function does not exist'); }; DB.rpc.intraday_claim = () => { throw new Error('nope'); };
const r = await call({ force: true });
ok(texts().length === 0 && r && !r.error, 'SQL not run yet: no message, no crash, the scan carries on');
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/intraday_series/.test(src) && src.indexOf('intraday_series') > src.indexOf("rpc('alarm_eval')"), 'the pattern pass runs after the prices are stored and the alarms are evaluated');
ok(/'User-Agent': SEC_UA/.test(src) && /setTimeout\(r, 200\)/.test(src), 'EDGAR calls say who we are and wait 200 ms between requests');
const abcd = fs.readFileSync(new URL('../../supabase/functions/abcd-scan/index.ts', import.meta.url), 'utf8');
ok(/intraday_has/.test(abcd) && abcd.indexOf('intraday_has') < abcd.indexOf("claim('c_alerted_at'"), 'abcd-scan asks first: a stock with a pattern message today gets no A-B-C-D message');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); clearInterval(keepAlive); process.exit(fails ? 1 : 0);
