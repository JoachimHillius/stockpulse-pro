// The real fast-scan file for STEP 287: price / % on the volume readings, the once-a-day price load, the extra price memory,
// and the watch messages going to the outbox. Stub database, fake Yahoo, frozen clock. Made-up stock.
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const keepAlive = setInterval(() => {}, 1000);
let chartCalls = 0;
const nowS = Math.floor(Date.now() / 1000), open = nowS - 9000;
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('/v7/finance/quote')) return Response.json({ quoteResponse: { result: [{ symbol: 'PULL', marketState: 'REGULAR', regularMarketPrice: 2.6, regularMarketChangePercent: 30, regularMarketPreviousClose: 2, regularMarketVolume: 5e6 }] } });
  if (url.includes('/v8/finance/chart/')) { chartCalls++; return Response.json({ chart: { result: [{ meta: { regularMarketVolume: 5e6, previousClose: 2, currentTradingPeriod: { pre: { start: open - 19800, end: open }, regular: { start: open, end: open + 23400 }, post: { start: open + 23400, end: open + 37800 } } }, timestamp: [nowS - 120, nowS - 60], indicators: { quote: [{ volume: [100, 200], close: [2.5, 2.6] }] } }] } }); }
  if (url.includes('telegram-outbox')) return Response.json({});
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const asked = {};
const setup = track => { DB.calls = []; DB.tables = { fast_watch: [{ symbol: 'PULL' }], tg_mute: [], telegram_outbox: [], fast_ticks: [], fast_alerts: [], fast_session: [], vol_accum: [], price_history: [], tg_state: [], intraday_px: [] };
  DB.rpc = { alarm_eval: () => 0, breakout_live: () => [], intraday_series: () => [], vol_movers_list: () => [{ symbol: 'PULL' }], vol_feed_note: () => null,
    pb_track: a => { asked.track = a; return track; }, pb_seed: a => { asked.seed = a; return null; }, pb_eval: () => ({ messages: ['PULL on watch: test line'], skipped: 0 }) }; };

setup({ track: [], seed: ['PULL'] }); await call({ force: true });
ok(asked.track.p_quotes[0].s === 'PULL' && asked.track.p_quotes[0].pc === 2 && asked.track.p_quotes[0].px === 2.6, "the previous close goes to the database with the price");
ok(asked.seed?.p_symbol === 'PULL' && asked.seed.p_pts.length === 2 && asked.seed.p_pts[1].px === 2.6, "today's prices are loaded once for a new stock that is up 20%+");
ok(DB.tables.intraday_px.length === 1 && DB.tables.intraday_px[0].prev_close === 2 && DB.tables.intraday_px[0].same === undefined, 'a stock up 30% keeps the normal price row, now with the previous close');
ok(DB.tables.telegram_outbox.some(r => r.text.startsWith('PULL on watch: test line')), 'the watch message goes to the outbox');

setup({ track: ['PULL'], seed: [] }); asked.seed = null;
const q = DB.rpc; const was = globalThis.fetch;
globalThis.fetch = async (u, i) => String(u).includes('/v7/finance/quote') ? Response.json({ quoteResponse: { result: [{ symbol: 'PULL', marketState: 'REGULAR', regularMarketPrice: 2.2, regularMarketChangePercent: 10, regularMarketPreviousClose: 2, regularMarketVolume: 5e6 }] } }) : was(u, i);
await call({ force: true });
ok(asked.seed === null && DB.tables.intraday_px.length === 1 && DB.tables.intraday_px[0].same === false && DB.tables.intraday_px[0].px === 2.2, 'a watched stock back at +10%: price kept, marked so the same-day pattern ignores it');
globalThis.fetch = was;

setup({ track: [], seed: [] }); await call({ mode: 'movers' });
const row = DB.tables.vol_accum[0];
ok(row && row.px === 2.6 && row.pct === 30 && 'ext_at' in row, `the volume reading carries price and % vs previous close (${row && row.px} / ${row && row.pct})`);
clearInterval(keepAlive); process.exit(fails ? 1 : 0);
