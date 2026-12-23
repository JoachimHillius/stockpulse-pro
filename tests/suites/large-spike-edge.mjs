// STEP 306 (large-cap spike voice) on the real fast-scan file; harness as in first-sighting-edge. // STEP 302: the real fast-scan file. A stock whose FIRST price of the session is already far from its reference gets one "just showed up" alert,
// with the computer voice; no repeat from the 📈 rule within +5%; small / old / muted / already-alerted stocks get nothing. Stub database, fake Yahoo, made-up stocks.
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const keepAlive = setInterval(() => {}, 1000);
const nowS = Math.floor(Date.now() / 1000), open = nowS - 9000;
let QUOTES = {};
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('/v7/finance/quote')) { const asked = decodeURIComponent(new URL(url).searchParams.get('symbols')).split(','); return Response.json({ quoteResponse: { result: Object.entries(QUOTES).filter(([symbol]) => asked.includes(symbol)).map(([symbol, x]) => ({ symbol, ...x })) } }); }   // only the stocks asked for, like Yahoo
  if (url.includes('/v8/finance/chart/')) return new Response('', { status: 500 });   // no volume source answers: extended-hours volume stays unknown
  if (url.includes('telegram-outbox')) return Response.json({});
  throw new Error('no network in tests: ' + url);   // Nasdaq too: the extended-hours volume stays unknown, the case that matters
};
await import('../../supabase/functions/fast-scan/index.ts');
const OWNER = 'owner-1';
const post = (px, pct, close) => ({ marketState: 'POST', postMarketPrice: px, postMarketChangePercent: pct, regularMarketPrice: close, regularMarketPreviousClose: close * 0.95, regularMarketVolume: 4e6 });
const pre = (px, pct, pc) => ({ marketState: 'PRE', preMarketPrice: px, preMarketChangePercent: pct, regularMarketPrice: pc, regularMarketPreviousClose: pc, regularMarketVolume: 0 });
const reg = (px, pct, pc) => ({ marketState: 'REGULAR', regularMarketPrice: px, regularMarketChangePercent: pct, regularMarketPreviousClose: pc, regularMarketVolume: 5e6 });
const setup = (extra = {}) => {
  DB.calls = [];
  DB.tables = { fast_watch: [], tg_mute: [], telegram_outbox: [], fast_ticks: [], fast_alerts: [], fast_session: [], vol_accum: [], price_history: [], tg_state: [], intraday_px: [], runner_alerts: [], meter_state: [], alarm_events: [], ...extra };
  DB.rpc = { alarm_eval: () => 0, breakout_live: () => [], intraday_series: () => [], vol_movers_list: () => [], vol_feed_note: () => null, pb_track: () => ({ track: [], seed: [] }), pb_eval: () => ({ messages: [], skipped: 0 }),
    sp_owner: () => OWNER, volna_claim: () => true, sp_size_tier: a => (String(a.p_symbol).startsWith('LRG') ? 'large' : String(a.p_symbol).startsWith('BTH') ? 'both' : 'small'), intraday_claim: () => false, breakout_claim: () => false };
};
const outbox = () => DB.tables.telegram_outbox.map(r => r.text);
const kinds = s => DB.tables.fast_alerts.filter(a => a.symbol === s).map(a => a.kind);
const minutesAgo = m => new Date(Date.now() - m * 60_000).toISOString();


const today = new Date().toISOString().slice(0, 10);
const tickAgo = (symbol, px) => ({ symbol, at: minutesAgo(1), px });
const quiet = symbol => ({ symbol, d: today, sess: 'reg', hi: 9999, lo: 0, hi_sent: null, lo_sent: null });
const spike = (px, pct, pc) => reg(px, pct, pc);
const run = async (symbols, quotes, extra = {}) => { setup({ fast_watch: symbols.map(symbol => ({ symbol })), fast_ticks: symbols.map(s => tickAgo(s, quotes[s].regularMarketPrice / (quotes[s].move || 1.05))), fast_session: symbols.map(quiet), ...extra }); QUOTES = Object.fromEntries(Object.entries(quotes).map(([k, v]) => { const { move, ...q } = v; return [k, q]; })); await call({ force: true }); };
const rows = () => DB.tables.alarm_events;
// 1. a large cap +5% in one minute: the Telegram 🚀 and one voice row
await run(['LRGA'], { LRGA: { ...spike(210, 5, 200), move: 1.05 } });
ok(outbox().some(x => x.startsWith('🚀 LRGA +5% in 1 min')), 'large cap: the 🚀 goes to Telegram as before');
ok(rows().length === 1 && rows()[0].kind === 'large_spike' && rows()[0].user_id === OWNER && rows()[0].to_computer === true && rows()[0].symbol === 'LRGA', 'large cap: one voice row for the owner, kind large_spike');
ok(rows()[0].say === 'LRGA spiking up 5 percent in one minute, 210 dollars.', `large cap: spoken words (${rows()[0] && rows()[0].say})`);
ok(rows()[0].text.startsWith('🚀 LRGA +5% in 1 min'), 'large cap: the banner text is the first line of the Telegram alert');
// 2. a small cap: Telegram only
await run(['SMLA'], { SMLA: { ...spike(2.2, 10, 2.0), move: 1.1 } });
ok(outbox().some(x => x.startsWith('🚀 SMLA')) && rows().length === 0, 'small cap: the 🚀 goes to Telegram, no voice row');
// 3. "both" counts as large
await run(['BTHA'], { BTHA: { ...spike(210, 5, 200), move: 1.05 } });
ok(rows().length === 1 && rows()[0].kind === 'large_spike', 'a stock the size rule calls "both" counts as large (same as the Large caps tab)');
// 4. down
await run(['LRGB'], { LRGB: { ...spike(190, -5, 200), move: 0.95 } });
ok(outbox().some(x => x.startsWith('🔻 LRGB')) && rows().length === 1 && /^LRGB dropping 5 percent in one minute, 190 dollars\.$/.test(rows()[0].say), `large cap down: "dropping" (${rows()[0] && rows()[0].say})`);
// 5. no repeat inside 15 minutes: the Telegram alert is not sent again, so no voice row either
await run(['LRGC'], { LRGC: { ...spike(210, 5, 200), move: 1.05 } }, { fast_alerts: [{ symbol: 'LRGC', at: minutesAgo(4), px: 208, kind: '1m', move_pct: 4 }] });
ok(!outbox().some(x => x.includes('LRGC')) && rows().length === 0, 'repeat inside 15 minutes (not +5% above the last alert): no Telegram alert and no voice row');
// 6. a large cap first sighting: its own voice row, not a second one
setup({ fast_watch: [{ symbol: 'LRGD' }] }); QUOTES = { LRGD: post(240, 20, 200) };
await call({ force: true });
ok(outbox().some(x => x.includes('just showed up')) && rows().length === 1 && rows()[0].kind === undefined && /just showed up/.test(rows()[0].say), 'large-cap first sighting: the first-sighting voice row only (no second row)');
// 7. size lookup fails: Telegram goes out, nothing else breaks
await run(['LRGE'], { LRGE: { ...spike(210, 5, 200), move: 1.05 } }); setup({ fast_watch: [{ symbol: 'LRGE' }], fast_ticks: [tickAgo('LRGE', 200)], fast_session: [quiet('LRGE')] }); DB.rpc.sp_size_tier = () => { throw new Error('boom'); };
QUOTES = { LRGE: spike(210, 5, 200) }; await call({ force: true });
ok(outbox().some(x => x.startsWith('🚀 LRGE')) && rows().length === 0, 'if the size lookup fails the Telegram alert still goes out');
// 8. before the migration the insert fails: logged, nothing else affected
setup({ fast_watch: [{ symbol: 'LRGF' }], fast_ticks: [tickAgo('LRGF', 200)], fast_session: [quiet('LRGF')] }); DB.failTables = ['alarm_events'];
QUOTES = { LRGF: spike(210, 5, 200) }; await call({ force: true }); DB.failTables = [];
ok(outbox().some(x => x.startsWith('🚀 LRGF')), 'alarm_events not ready: the Telegram alert still goes out');
clearInterval(keepAlive); console.log(fails ? fails + ' FAILED' : 'ALL PASS'); process.exit(fails ? 1 : 0);
