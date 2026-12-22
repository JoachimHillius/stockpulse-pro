// STEP 302: the real fast-scan file. A stock whose FIRST price of the session is already far from its reference gets one "just showed up" alert,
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
    sp_owner: () => OWNER, volna_claim: () => true, intraday_claim: () => false, breakout_claim: () => false };
};
const outbox = () => DB.tables.telegram_outbox.map(r => r.text);
const kinds = s => DB.tables.fast_alerts.filter(a => a.symbol === s).map(a => a.kind);
const minutesAgo = m => new Date(Date.now() - m * 60_000).toISOString();

// ── 1. after hours: unseen until the spike, +34% vs close ────────────────────────────────────────────
setup({ fast_watch: [{ symbol: 'TSTA' }] }); QUOTES = { TSTA: post(1.48, 34.3, 1.1018) };
await call({ force: true });
let t = outbox().filter(x => x.includes('TSTA'));
ok(t.length === 1 && t[0].startsWith('🚀 TSTA +34% after hours · $1.48 (close $1.10) · just showed up'), `first price at +34% after hours → ONE 🚀 "just showed up" (${t[0] && t[0].split('\n')[0]})`);
ok(/\nSTOP TSTA to mute/.test(t[0]) && /Volume n\/a/.test(t[0]), 'the STOP line is there, and the volume line says n/a (volume unknown: the $0.30 rule)');
ok(kinds('TSTA').join() === 'first' && DB.tables.fast_alerts[0].move_pct === 34.3, 'recorded in fast_alerts as "first"');
let ev = DB.tables.alarm_events;
ok(ev.length === 1 && ev[0].user_id === OWNER && ev[0].to_computer === true && ev[0].symbol === 'TSTA', 'the computer voice row is written for the owner only');
ok(ev[0].text === '🚀 TSTA +34% after hours · $1.48 (close $1.10) · just showed up' && ev[0].say === 'TSTA up 34 percent after hours, 1.48 dollars, just showed up', `banner and spoken words (${ev[0].say})`);
// the next minutes: no duplicate, and the 📈 only after 5% more
QUOTES = { TSTA: post(1.50, 36.1, 1.1018) }; await call({ force: true });
ok(outbox().filter(x => x.includes('TSTA')).length === 1, 'the next minute at a new high (+1%): no 📈 repeating the same news');
QUOTES = { TSTA: post(1.52, 37.9, 1.1018) }; await call({ force: true });
ok(outbox().filter(x => x.includes('TSTA')).length === 1, 'still nothing at +2.7% above the first alert');
QUOTES = { TSTA: post(1.64, 48.8, 1.1018) }; await call({ force: true });
t = outbox().filter(x => x.includes('TSTA'));
ok(t.length === 2 && t[1].startsWith('📈 TSTA new after-hours high $1.64'), 'the next 📈 comes after +5% more');
ok(DB.tables.alarm_events.length === 1, 'the voice is only for the first sighting (nothing new written for the 📈)');

// ── 2. what must stay quiet ──────────────────────────────────────────────────────────────────────────
setup({ fast_watch: ['TSTB', 'TSTC', 'TSTD', 'TSTE', 'TSTJ', 'TSTK'].map(symbol => ({ symbol })), tg_mute: [{ symbol: 'TSTE' }],
  fast_alerts: [{ symbol: 'TSTC', at: minutesAgo(180), px: 1.2, kind: '1m', move_pct: 4 }], runner_alerts: [{ symbol: 'TSTD', d: new Date().toISOString().slice(0, 10), tier: '15' }] });
QUOTES = { TSTB: post(1.21, 10, 1.1), TSTC: post(1.5, 30, 1.15), TSTD: post(1.5, 30, 1.15), TSTE: post(1.5, 30, 1.15), TSTJ: post(0.25, 30, 0.19), TSTK: post(0.08, 40, 0.057) };
await call({ force: true });
ok(!outbox().some(x => x.includes('just showed up')), 'nothing: +10% / already alerted today / runner today / muted / under $0.30 / under $0.10');
ok(!outbox().some(x => x.includes('TSTB')), '+10% first sighting → nothing at all');
ok(!outbox().some(x => x.includes('TSTE')) && DB.tables.alarm_events.length === 0, 'STOP TSTE (muted): nothing, no voice');
// ── 3. down ─────────────────────────────────────────────────────────────────────────────────────────
setup({ fast_watch: [{ symbol: 'TSTF' }] }); QUOTES = { TSTF: post(0.8, -22.3, 1.03) };
await call({ force: true });
t = outbox().filter(x => x.includes('TSTF'));
ok(t.length === 1 && t[0].startsWith('🔻 TSTF -22% after hours · $0.8000 (close $1.03) · just showed up'), `down 22% → 🔻 (${t[0] && t[0].split('\n')[0]})`);
ok(kinds('TSTF').join() === 'dnfirst' && DB.tables.alarm_events[0].say === 'TSTF down 22 percent after hours, 0.8 dollars, just showed up', 'recorded as a down move, voice says "down"');
// ── 4. pre-market ───────────────────────────────────────────────────────────────────────────────────
setup({ fast_watch: [{ symbol: 'TSTP' }] }); QUOTES = { TSTP: pre(2.5, 25, 2.0) };
await call({ force: true });
t = outbox().filter(x => x.includes('TSTP'));
ok(t.length === 1 && t[0].startsWith('🚀 TSTP +25% pre-market · $2.50 (prev close $2.00) · just showed up'), `pre-market: +25% vs the previous close (${t[0] && t[0].split('\n')[0]})`);
// ── 5. regular session: +15% vs the previous close AND +6% vs the last known price today ──────────────
setup({ fast_watch: ['TSTG', 'TSTH', 'TSTI'].map(symbol => ({ symbol })),
  vol_accum: [{ symbol: 'TSTG', d: new Date().toISOString().slice(0, 10), px: 2.3, today_vol: 4e6 }, { symbol: 'TSTH', d: new Date().toISOString().slice(0, 10), px: 2.0, today_vol: 4e6 }],
  fast_ticks: [{ symbol: 'TSTI', at: minutesAgo(3), px: 2.0 }] });
QUOTES = { TSTG: reg(2.4, 20, 2.0), TSTH: reg(2.4, 20, 2.0), TSTI: reg(2.4, 20, 2.0) };
await call({ force: true });
ok(!outbox().some(x => x.includes('TSTG')), 'regular session: up 20% but only +4% on its last known price today (an all-day runner) → nothing');
t = outbox().filter(x => x.includes('TSTH'));
ok(t.length === 1 && t[0].startsWith('🚀 TSTH +20% today · $2.40 (prev close $2.00) · just showed up'), `regular session: +20% and +20% on its last known price → alert (${t[0] && t[0].split('\n')[0]})`);
t = outbox().filter(x => x.includes('TSTI'));
ok(t.length === 1 && t[0].includes('just showed up'), 'first price of the regular session (seen in pre-market a minute ago) counts as a first sighting');
// ── 6. a stock last seen long ago is a first sighting again; one seen a minute ago is not ─────────────
setup({ fast_watch: ['TSTL', 'TSTM'].map(symbol => ({ symbol })), fast_ticks: [{ symbol: 'TSTL', at: minutesAgo(14), px: 1.0 }, { symbol: 'TSTM', at: minutesAgo(1), px: 1.0 }],
  fast_session: ['TSTL', 'TSTM'].map(symbol => ({ symbol, d: new Date().toISOString().slice(0, 10), sess: 'post', hi: 1.1, lo: 1.0, hi_sent: null, lo_sent: null })) });
QUOTES = { TSTL: post(1.3, 30, 1.0), TSTM: post(1.3, 30, 1.0) };
await call({ force: true });
ok(outbox().some(x => x.startsWith('🚀 TSTL') && x.includes('just showed up')), 'last price 14 minutes old → treated as a first sighting');
ok(!outbox().some(x => x.includes('just showed up') && x.includes('TSTM')), 'last price 1 minute old (already being watched) → not a first sighting');
// ── 6b. the same at 4:05 PM, 6:30 PM and 7:15 AM New York time (no "force": the real 4 AM - 8 PM check runs too) ────────────
const SavedDate = globalThis.Date;
const atClock = iso => { const t = SavedDate.parse(iso); globalThis.Date = class extends SavedDate { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } }; };
for (const [label, iso, quote, word, refWord] of [['4:05 PM', '2026-12-09T21:05:00Z', post(1.48, 34.3, 1.1018), 'after hours', 'close'], ['6:30 PM', '2026-12-09T23:30:00Z', post(1.48, 34.3, 1.1018), 'after hours', 'close'],
  ['7:15 AM', '2026-12-09T12:15:00Z', pre(1.48, 34.3, 1.1018), 'pre-market', 'prev close']]) {
  atClock(iso); setup({ fast_watch: [{ symbol: 'TSTQ' }] }); QUOTES = { TSTQ: quote };
  await call({});
  let n = outbox().filter(x => x.includes('TSTQ'));
  ok(n.length === 1 && n[0].startsWith(`🚀 TSTQ +34% ${word} · $1.48 (${refWord} $1.10) · just showed up`) && DB.tables.alarm_events.length === 1, `${label}: unseen until now, +34% → ONE 🚀 first-sighting alert and one voice row`);
  QUOTES = { TSTQ: { ...quote, ...(quote.marketState === 'POST' ? { postMarketPrice: 1.5, postMarketChangePercent: 36.1 } : { preMarketPrice: 1.5, preMarketChangePercent: 36.1 }) } };
  await call({}); QUOTES = { TSTQ: { ...quote, ...(quote.marketState === 'POST' ? { postMarketPrice: 1.53, postMarketChangePercent: 38.9 } : { preMarketPrice: 1.53, preMarketChangePercent: 38.9 }) } }; await call({});
  ok(outbox().filter(x => x.includes('TSTQ')).length === 1, `${label}: no 📈 repeat for the next two minutes (new highs under +5%)`);
  QUOTES = { TSTQ: { ...quote, ...(quote.marketState === 'POST' ? { postMarketPrice: 1.65, postMarketChangePercent: 49.8 } : { preMarketPrice: 1.65, preMarketChangePercent: 49.8 }) } }; await call({});
  n = outbox().filter(x => x.includes('TSTQ'));
  ok(n.length === 2 && n[1].startsWith('📈 TSTQ new'), `${label}: the next 📈 comes only after +5% more`);
}
globalThis.Date = SavedDate;
// ── 7. a failing voice or lookup never stops the Telegram alert ──────────────────────────────────────
setup({ fast_watch: [{ symbol: 'TSTA' }] }); DB.rpc.sp_owner = () => { throw new Error('boom'); }; QUOTES = { TSTA: post(1.48, 34.3, 1.1018) };
await call({ force: true });
ok(outbox().some(x => x.includes('just showed up')) && DB.tables.alarm_events.length === 0, 'if the voice cannot be written, the Telegram alert still goes out');
// the same message in the real file: no money amounts or keys in it
ok(!/eyJ|api_key|supabase\.co\/|Bearer [A-Za-z0-9]{12}/.test(await (await import('node:fs')).promises.readFile(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8')), 'no key or project address in fast-scan');
clearInterval(keepAlive); console.log(fails ? fails + ' FAILED' : 'ALL PASS'); process.exit(fails ? 1 : 0);
