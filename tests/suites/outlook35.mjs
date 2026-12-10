// STEP 169: the "next 3-5 days" meter — signal rules, meter cut-offs, "Check:" list, Telegram once-only + New York time check. Made-up prices, fake Yahoo, no Telegram.
import { register } from 'node:module';
import { LIGHT_ICON, MIN_CASES, SYMBOLS, candleOf, checkList, countedSignals, flagsOf, lightOfStats, meterFor, meterPos, rsiSeries, shouldSend, slotNow, splitTrainTest, statsOf, telegramText, whyOf } from '../../supabase/functions/outlook35/rules.js';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- meter cut-offs: green = up5 >= 62 and avg5 >= +1.5 and n >= 40; red = up5 <= 42 or avg5 <= -1.0; else orange
const S = (n, up5, avg5) => ({ n, up5, avg5 });
ok(lightOfStats(S(40, 62, 1.5)) === 'green' && lightOfStats(S(40, 61.9, 3)) === 'orange' && lightOfStats(S(40, 70, 1.4)) === 'orange', 'green needs 62% up AND +1.5% average AND 40 cases');
ok(lightOfStats(S(39, 90, 5)) === 'orange' && lightOfStats(S(39, 10, -5)) === 'orange', 'under 40 cases → no light (not enough data)');
ok(lightOfStats(S(100, 42, 0.5)) === 'red' && lightOfStats(S(100, 43, 0.5)) === 'orange' && lightOfStats(S(100, 55, -1.0)) === 'red' && lightOfStats(S(100, 55, -0.9)) === 'orange', 'red: 42% or less up, or −1.0% or worse');
ok(lightOfStats(S(100, 40, 3)) === 'red', 'red wins when the odds are bad even if the average is high');
ok(meterPos(S(50, 64.4, 1)) === 64 && meterPos(null) === 50, 'needle position = the odds');

// ---- signals
const bar = (o, h, l, c, date = '2026-01-01') => ({ date, o, h, l, c });
ok(candleOf([bar(10, 10.1, 9, 9.5), bar(9.4, 10.2, 9.3, 10.1)], 1) === 'bullEngulf' && candleOf([bar(9, 10.1, 8.9, 10), bar(10.1, 10.2, 8.5, 8.8)], 1) === 'bearEngulf', 'candles: bullish and bearish engulfing');
ok(candleOf([bar(9.6, 10.02, 8, 10)], 0) === 'hammer' && candleOf([bar(10, 11, 9, 10.05)], 0) === 'doji' && candleOf([bar(10, 11, 9, 10.8)], 0) === '', 'candles: hammer, doji, and a plain candle is none');
const base = { price: 100, rsi: 50, nearLow60: 20, move6: 0, move1: 0, move5: 0, sma50: 100, sma100: 100, sma200: 100, d50: 0, d100: 0, d200: 0, oil5: 0, sector1: 0, sector5: 0, spy1: 0, spy5: 0, qqq1: 0, qqq5: 0, vix: 15, vix5: 0, candle: '', semis: false };
const has = (patch, name) => flagsOf({ ...base, ...patch }).includes(name);
ok(has({ nearLow60: 3, rsi: 39.9 }, 'A_other_above200') && !has({ nearLow60: 3.1, rsi: 30 }, 'A_other_above200') && !has({ nearLow60: 2, rsi: 40 }, 'A_other_above200'), 'pullback: within 3% of the 60-day low and RSI under 40');
ok(has({ nearLow60: 1, rsi: 30, semis: true, price: 90, d200: -10, sma200: 100 }, 'A_semi_below200') && has({ nearLow60: 1, rsi: 30, price: 110, sma200: 100 }, 'A_other_above200'), 'pullback is split: semis vs others, below vs above the 200-day');
ok(has({ move6: -10 }, 'B_drop10') && has({ move6: -15 }, 'B_drop10') && has({ move6: -15.1 }, 'B_drop15') && !has({ move6: -9.9 }, 'B_drop10'), 'sharp drop: 10–15% and over 15% in 6 days');
ok(has({ oil5: -5.1 }, 'C_oilDown') && has({ oil5: 5.1 }, 'C_oilUp') && !has({ oil5: 5 }, 'C_oilUp'), 'oil: more than 5% either way');
ok(has({ sector5: -3 }, 'D_sectorDown') && has({ spy5: -2, qqq5: -2 }, 'E_marketDown') && !has({ spy5: -2, qqq5: -1 }, 'E_marketDown') && has({ vix: 25 }, 'E_vixHigh') && has({ vix5: 25 }, 'E_vixJump'), 'sector, market (SPY and QQQ together) and VIX signals');
ok(has({ d50: -1, d100: -1, d200: -1 }, 'F_below200') && has({ d50: 2, d100: 3, d200: 4 }, 'F_aboveAll') && !has({ d50: 2, d100: -3, d200: 4 }, 'F_aboveAll'), 'moving averages: below / above');
const rsi = rsiSeries(Array.from({ length: 40 }, (_, i) => 100 - i));
ok(rsi[39] < 1 && rsi[5] === null && rsi[14] !== null, 'RSI of a straight fall is near 0');

// ---- a signal counts only with 40+ test cases; the meter uses the biggest set of counted signals that still has 40 test cases
const ev = (date, flags, ret5, ret3 = ret5 / 2, reach = 4) => ({ sym: 'TSLA', date, flags, ret3, ret5, reach });
const rows = [];
for (let i = 0; i < 60; i++) rows.push(ev('2024-03-01', ['A_other_below200', 'B_drop15'], 5, 2, 6));
for (let i = 0; i < 45; i++) rows.push(ev('2024-04-01', ['B_drop15'], 4));
for (let i = 0; i < 39; i++) rows.push(ev('2024-05-01', ['G_hammer'], 5));
for (let i = 0; i < 50; i++) rows.push(ev('2022-05-01', ['B_drop15'], -3));
const counted = countedSignals(rows);
ok(counted.B_drop15 && counted.A_other_below200 && !counted.G_hammer, 'G_hammer has 39 test cases → "not enough data", does not count; the old (2022) cases are training only');
ok(splitTrainTest(rows).train.length === 50 && splitTrainTest(rows).test.length === 144, 'train = up to 2023, test = 2024 onward');
const m = meterFor(['A_other_below200', 'B_drop15', 'G_hammer'], rows);
ok(m.light === 'green' && m.used.join() === 'A_other_below200,B_drop15' && m.stats.n === 60 && m.stats.up5 === 100 && m.trainStats.n === 0 + 0 || m.trainStats.n === 0, `biggest counted set with 40+ cases: ${m.used.join('+')} (n=${m.stats?.n}) → ${m.light}`);
const only = meterFor(['G_hammer'], rows), none = meterFor([], rows);
ok(only.light === 'orange' && only.stats === null && none.light === 'orange' && none.used.length === 0, 'no counted signal active → orange, no odds');
ok(statsOf([ev('2024-01-01', [], 10, 4, 6), ev('2024-01-02', [], -2, -1, 2)]).up5 === 50 && statsOf([ev('2024-01-01', [], 10, 4, 6), ev('2024-01-02', [], -2, -1, 2)]).reach5 === 50, 'stats: up %, reach share');

// ---- the "Check:" list names the bearish items
const bear = { ...base, oil5: 6, sector5: -3.1, d200: -4, d50: -2, d100: -3, spy5: -2.5, qqq5: -3, vix: 27, candle: 'bearEngulf' };
const list = checkList(bear, { sectorName: 'SMH', badHeadlines: 3 });
ok(list.includes('Oil +6% this week') && list.includes('SMH −3.1% in 5 days') && list.includes('below the 200-day') && list.includes('3 negative headlines') && list.includes('VIX 27') && list.includes('bearish engulfing candle'), `Check list: ${list.join(' · ')}`);
ok(checkList(base, { badHeadlines: 1 }).length === 0, 'nothing bearish → empty list');
ok(whyOf({ ...base, move6: -16, rsi: 31, oil5: -5.4 }) === 'down 16% in 6d, RSI 31, oil −5%', `why line: ${whyOf({ ...base, move6: -16, rsi: 31, oil5: -5.4 })}`);

// ---- Telegram text and the once-only rule
ok(telegramText({ sym: 'TSLA', light: 'green', stats: S(73, 64.4, 2), reachUsd: 22, why: 'down 16% in 6d, RSI 31, oil −5%', etf: 'TSLL' }) === '🟢 TSLA ↑ next 3–5 days — 64% (n=73)\nbounce reach +$22 | why: down 16% in 6d, RSI 31, oil −5%\nETF: TSLL', 'Telegram text: three lines');
ok(telegramText({ sym: 'MU', light: 'red', stats: S(60, 40, -2), reachUsd: null, why: '', etf: '' }) === '🔴 MU ↓ next 3–5 days — 40% (n=60)', 'Telegram text for red without extras: one line');
ok(shouldSend({ light: 'green', lastSent: 'orange' }) && shouldSend({ light: 'red', lastSent: undefined }) && !shouldSend({ light: 'green', lastSent: 'green' }) && !shouldSend({ light: 'orange', lastSent: 'green' }) && !shouldSend({ light: 'red', lastSent: 'orange', sentToday: ['red'] }), 'send only when it changes to green/red; never twice the same direction in a day');
ok(slotNow(9 * 60 + 44) === null && slotNow(9 * 60 + 45).name === '9:45 AM' && slotNow(9 * 60 + 59).name === '9:45 AM' && slotNow(10 * 60) === null && slotNow(15 * 60 + 45).name === '3:45 PM' && slotNow(12 * 60) === null, 'New York windows: 9:45–9:59 AM and 3:45–3:59 PM');

// ---- the function (stub database, fake Yahoo, no Telegram)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; const flushed = [];
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
const N = 900, dates = [];
for (let d = Date.parse('2026-12-08T12:00:00Z'); dates.length < N; d -= 864e5) { const wd = new Date(d).getUTCDay(); if (wd !== 0 && wd !== 6) dates.unshift(new Date(d).toISOString().slice(0, 10)); }
const phaseOf = k => (k + (29 - ((N - 1) % 40)) + 40) % 40;   // the last day of history sits at phase 29 (flat, just before a drop)
const priceAt = k => { const p = phaseOf(k), wiggle = 1 + 0.002 * Math.sin(k); if (p < 30) return 100 * wiggle; if (p < 36) return (100 - 3 * (p - 29)) * wiggle; return (82 + (18 / 5) * (p - 35)) * wiggle; };   // flat · fall 18% in 6 days · rebound
const rowsOf = sym => dates.map((d, k) => { const scale = sym === 'VIX' ? 0.15 : 1, c = priceAt(k) * scale, o = (k ? priceAt(k - 1) : priceAt(k)) * scale; return { symbol: sym, trading_date: d, open: o, high: Math.max(o, c) * 1.004, low: Math.min(o, c) * 0.996, close: c }; });
const TICKS = ['TSLA', 'META', 'MSFT', 'AMZN', 'AAPL', 'GOOGL', 'NVDA', 'MU', 'AMD', 'AVGO', 'SNDK', 'TSM'], CTX = ['USO', 'SMH', 'XLK', 'XLC', 'XLY', 'SPY', 'QQQ', 'VIX'];
const yahoo = {}; let yahooUp = true;
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('telegram-outbox')) { flushed.push(url); return Response.json({}); }
  const m = url.match(/\/v8\/finance\/chart\/([A-Z0-9%]+)\?/);
  if (!m) throw new Error('unexpected fetch ' + url);
  const sym = m[1] === '%5EVIX' ? 'VIX' : m[1], p = yahoo[sym];
  if (!yahooUp || p == null) return new Response('{}', { status: 429 });
  return Response.json({ chart: { result: [{ timestamp: [Math.floor(Date.now() / 1000)], indicators: { quote: [{ open: [p], high: [p], low: [p], close: [p] }] } }] } });
};
await import('../../supabase/functions/outlook35/index.ts');
const Real = Date;
const at = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const call = async (body = {}) => handler(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
const lastClose = sym => rowsOf(sym).at(-1).close;   // (VIX is 15 in this made-up data)
const reset = (tslaToday = lastClose('TSLA') * 0.82) => {
  DB.tables = { price_history: [...TICKS, ...CTX, 'SPCX'].flatMap(s => s === 'SPCX' ? rowsOf(s).slice(-100) : rowsOf(s)), symbol_sectors: [{ symbol: 'TSLA', sector: 'Consumer' }, { symbol: 'AAPL', sector: 'Technology' }, { symbol: 'META', sector: 'Communication' }, { symbol: 'NVDA', sector: 'Semiconductors' }],
    market_news: [], sp_news: [], nextday_etf: [{ user_id: 'owner-test', symbol: 'TSLA', long_etf: 'TSLL', inverse_etf: 'TSLZ' }], outlook35: [], outlook35_state: [], outlook35_runs: [], telegram_outbox: [] };
  DB.rpc = { sp_owner: 'owner-test', tg_tier: ({ p_symbol }) => (SYMBOLS.includes(p_symbol) ? '🟦' : '') };
  for (const s of [...TICKS, ...CTX, 'SPCX']) yahoo[s] = lastClose(s);   // a flat day for everyone …
  yahoo.TSLA = tslaToday;   // … except TSLA, down 18% from six days ago (the planted "drop then bounce" setup)
  flushed.length = 0; yahooUp = true;
};

reset(); at('2026-12-09T14:45:00Z');   // 9:45 AM New York (EST)
let result = await (await call()).json();
const tsla = () => DB.tables.outlook35.find(r => r.symbol === 'TSLA');
ok(result.status === 'ok' && DB.tables.outlook35.length === 12 && !DB.tables.outlook35.some(r => r.symbol === 'SPCX'), `9:45 AM: a meter row per stock with a tested history (${result.status}, ${DB.tables.outlook35.length} rows; SPCX has too little history, no row)`);
ok(tsla().light === 'green' && tsla().n >= MIN_CASES && tsla().up5 >= 62 && tsla().avg5 >= 1.5 && tsla().slot === '9:45 AM' && tsla().used.length >= 1, `TSLA after a 16%+ drop that bounced in the data → green, ${Math.round(tsla().up5)}% (n=${tsla().n}) from ${tsla().used.join(' + ')}`);
ok(tsla().active.some(a => a.name === 'B_drop15' && a.counted) && tsla().reach_usd > 0 && tsla().exp_usd > 0 && tsla().info && 'news_count' in tsla().info, 'row holds active signals, bounce reach $, expected move $ and the info-only news part');
const msgs = DB.tables.telegram_outbox, tslaMsgs = (icon = '') => msgs.filter(m => new RegExp('^' + icon + '.{0,3}TSLA ', 'u').test(m.text)), firstCount = msgs.length;   // (the flat made-up stocks may light up too; TSLA is the one checked in detail)
ok(tslaMsgs().length === 1 && /^🟢 TSLA ↑ next 3–5 days — \d+% \(n=\d+\)  🟦\nbounce reach \+\$\d+ \| why: .*down 18% in 6d.*\nETF: TSLL$/.test(tslaMsgs()[0]?.text), `Telegram message for TSLA: tier square 🟦 after line 1 (${tslaMsgs()[0]?.text.split('\n').join(' / ')})`);
ok(flushed.length === 1 && DB.tables.outlook35_state.find(s => s.symbol === 'TSLA').last_light === 'green', 'the outbox is flushed once and the last state is remembered');
at('2026-12-09T14:49:00Z'); result = await (await call()).json();
ok(msgs.length === firstCount && DB.tables.outlook35.length === 12, '9:49 AM retry: still green → nothing sent again, still one row per stock');
at('2026-12-09T20:45:00Z'); result = await (await call()).json();
ok(msgs.length === firstCount && tsla().slot === '3:45 PM', '3:45 PM: still green → no second message, the row is refreshed');
yahoo.TSLA = lastClose('TSLA'); at('2026-12-09T20:49:00Z'); await call();
ok(tsla().light !== 'green' && tslaMsgs('🟢').length === 1, 'TSLA back to normal → no 🟢 message (a new 🔴 one is allowed when it turns red)');
yahoo.TSLA = lastClose('TSLA') * 0.82; at('2026-12-09T20:54:00Z'); await call();
ok(tsla().light === 'green' && tslaMsgs('🟢').length === 1, 'green again the same day → not sent twice for the same direction');
at('2026-12-10T14:45:00Z'); yahoo.TSLA = lastClose('TSLA') * 0.82;
const nextDay = await (await call()).json();
ok(nextDay.status === 'ok' && DB.tables.outlook35.filter(r => r.symbol === 'TSLA').length === 2, 'the next trading day writes a new row');
for (const [iso, why] of [['2026-12-09T14:30:00Z', '9:30 AM'], ['2026-12-09T15:00:00Z', '10:00 AM'], ['2026-12-09T17:00:00Z', '12:00 PM'], ['2026-12-09T13:45:00Z', '8:45 AM (the summer hour, not New York 9:45)']]) {
  reset(); at(iso); const r = await (await call()).json();
  ok(r.status === 'outside_window' && !DB.tables.outlook35.length && !DB.tables.telegram_outbox.length, `${why}: outside the New York windows → nothing`);
}
reset(); at('2026-12-12T14:45:00Z'); ok((await (await call()).json()).status === 'not_a_trading_day', 'Saturday → nothing');
reset(); at('2026-07-15T13:45:00Z'); { const r = await (await call()).json(); ok(r.status === 'ok', `summer time: 13:45 UTC is 9:45 AM New York (${r.status})`); }
reset(); yahooUp = false; at('2026-12-09T14:45:00Z');
ok((await (await call()).json()).status === 'too_few_quotes' && !DB.tables.outlook35.length && !DB.tables.telegram_outbox.length, 'Yahoo down → nothing stored, nothing sent');
reset(); yahoo.TSLA = lastClose('TSLA'); at('2026-12-09T14:45:00Z'); await call();
ok(!DB.tables.telegram_outbox.some(m => /^🟢.{0,3}TSLA /u.test(m.text)) && tsla().light !== 'green', 'a calm TSLA → no 🟢 message');
at('2026-12-09T14:45:00Z'); DB.tables.price_history = DB.tables.price_history.filter(r => r.symbol !== 'SPY'); yahoo.SPY = null; await call();
ok(tsla() && Array.isArray(tsla().active), 'SPY missing → the market signals are simply off, the rest still works');
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
