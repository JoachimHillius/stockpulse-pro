// STEP 168: next-day outlook — streaks, meter, "unusual" rules, thinkorswim CSV (P/C without today's expiry, max pain, OI change), light thresholds, event note, Telegram once only. Fake data, fake database, no network.
import { register } from 'node:module';
import fs from 'node:fs';
import { parseThinkorswim, slotOf, putCall, topStrikes, maxPain, oiChange, summarize, lightOf, meterPos, eventNote, telegramText, featureVector, streakOf, lastTen, afterStreak, buildRows, fitBoth, predictBoth, reasonOf, backtest, evaluateTos, unusualFlags, FEATURES } from '../../supabase/functions/next-day/rules.js';
import { UNUSUAL_CASES } from '../lib/unusual-cases.mjs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- a made-up export in thinkorswim's layout (BOM, UNDERLYING block, one block per expiration, calls left of Strike, puts right, "<empty>" values, quoted thousands)
const header = ',,Impl Vol,Gamma,Delta,Theta,Volume,Open.Int,High,Low,BID,BX,ASK,AX,Exp,Strike,BID,BX,ASK,AX,Impl Vol,Gamma,Delta,Theta,Volume,Open.Int,High,Low,,';
const line = (exp, strike, cVol, cOi, cBid, cAsk, pBid, pAsk, pVol, pOi) => `,,50%,.01,.50,-.1,${cVol},${cOi},1,1,${cBid},S,${cAsk},S,${exp},${strike},${pBid},D,${pAsk},D,50%,.01,-.50,-.1,${pVol},${pOi},0,0,,`;
const csv = () => `﻿Stock quote and option quote for TSLA on 12/9/26 14:30:00

UNDERLYING
LAST,LX,Net Chng,BID,BX,ASK,AX,Size,Volume,Open,High,Low
353.01,D,-11.69,353.00,P,353.01,K,120 x 480,"38,969,988",359.575,361.20,348.17

UNDERLYING EXTRA INFO
Last Size,Yield,PE,Div,Div.Freq,Ex Div.Date,52High,52Low,Shares,Beta
43,<empty>,387.9,<empty>,--,,498.83,297.38,"3,952,757,946",1.724

9 DEC 26  (0)  100 (Weeklys)
${header}
${line('9 DEC 26', 340, '"1,200"', 500, '13.0', '13.2', '.05', '.07', 10, 100)}
${line('9 DEC 26', 350, 3000, 1000, '3.1', '3.3', '.40', '.45', 800, 2000)}
${line('9 DEC 26', 360, 100, 3000, '.05', '.07', '7.0', '7.2', '<empty>', 1000)}

11 DEC 26  (2)  100 (Weeklys)
${header}
${line('11 DEC 26', 350, 50, 400, '5', '5.2', '1', '1.1', 70, 300)}
${line('11 DEC 26', 355, 900, 200, '3', '3.1', '3', '3.1', 20, 600)}
${line('11 DEC 26', 360, 400, 100, '2', '2.1', '5', '5.1', 1500, 900)}

15 JAN 27  (37)  100

19 FEB 27  (72)  100
,,Impl Vol,Delta,Theta,Volume,Open.Int,High,Low,BID,BX,ASK,AX,Exp,Strike,BID,BX,ASK,AX,Impl Vol,Delta,Theta,Volume,Open.Int,High,Low,,
,,40%,.5,-.1,5,60,1,1,20,S,21,S,19 FEB 27,350,18,D,19,D,40%,-.5,-.1,7,80,0,0,,
`;
const parsed = parseThinkorswim(csv());
ok(parsed.symbol === 'TSLA' && parsed.fileTime === '12/9/26 14:30:00' && parsed.underlying.LAST === 353.01 && parsed.underlying.Volume === 38969988, `underlying parsed (last ${parsed.underlying.LAST}, volume ${parsed.underlying.Volume})`);
ok(parsed.expirations.map(e => `${e.exp}/${e.dte}/${e.strikes.length}`).join() === '2026-12-09/0/3,2026-12-11/2/3,2027-02-19/72/1', `every expiration with rows is parsed, empty ones dropped (${parsed.expirations.map(e => e.exp)})`);
const s0 = parsed.expirations[0].strikes;
ok(s0[0].c.vol === 1200 && s0[0].c.oi === 500 && s0[0].c.bid === 13 && s0[0].c.ask === 13.2 && s0[0].p.vol === 10 && s0[0].p.oi === 100 && s0[0].p.bid === 0.05 && s0[2].p.vol === 0, 'calls left / puts right of Strike; quoted "1,200" and <empty> read right');
ok(parsed.expirations[2].strikes[0].c.vol === 5 && parsed.expirations[2].strikes[0].p.oi === 80, 'a block without the Gamma column (other layout) reads by column name');
let bad = ''; try { parseThinkorswim('hello'); } catch (e) { bad = e.message; }
let other = ''; try { parseThinkorswim(csv().replace('for TSLA', 'for NVDA')); } catch (e) { other = e.message; }
ok(/not a thinkorswim/.test(bad) && /NVDA, not TSLA/.test(other), 'garbage and another symbol are refused with a readable message');

// ---- slots (New York time)
const slots = { '11:29': null, '11:30': 'midday', '12:30': 'midday', '12:31': null, '13:59': null, '14:00': 'afternoon', '15:30': 'afternoon', '15:31': null, '16:00': 'close', '19:37': 'close', '09:45': null };
ok(Object.entries(slots).every(([t, s]) => slotOf(t) === s), 'slots: midday 11:30–12:30, afternoon 14:00–15:30, close 16:00+, otherwise none');

// ---- put/call, max pain, OI change
const all = putCall(parsed.expirations.flatMap(e => e.strikes)), today0 = putCall(s0);
ok(today0.callVol === 4300 && today0.putVol === 810, 'the expiry that expires today: calls 4,300 / puts 810');
const sum = summarize(parsed);
// without the expiry dated "(0)": 11 Dec (calls 1350, puts 1590) + 19 Feb (calls 5, puts 7) → 1355 / 1597
ok(sum.totalExToday.callVol === 1355 && sum.totalExToday.putVol === 1597 && sum.totalExToday.pcVol === 1.179 && all.callVol === 5655 && all.putVol === 2407, `put/call volume leaves out the expiry of that day (${sum.totalExToday.pcVol}; with it ${all.pcVol})`);
ok(putCall([]).pcVol === null, 'no calls → no ratio');
// max pain by hand for 11 Dec: strikes 350 / 355 / 360, call OI 400 / 200 / 100, put OI 300 / 600 / 900
//   at 350: puts (355−350)·600 + (360−350)·900 = 12,000 · at 355: calls (355−350)·400 = 2,000, puts (360−355)·900 = 4,500 → 6,500 · at 360: calls 10·400 + 5·200 = 5,000, puts 0 → 5,000
ok(maxPain(parsed.expirations[1].strikes) === 360 && sum.next.maxPain === 360 && sum.next.exp === '2026-12-11' && maxPain([]) === null, `max pain of the next expiry = 360 (${sum.next.maxPain}, ${sum.next.exp})`);
ok(sum.next.bigCall.strike === 355 && sum.next.bigCall.vol === 900 && sum.next.bigPut.strike === 360 && sum.next.bigPut.vol === 1500, 'biggest call / put volume strikes of the next expiry');
const many = Array.from({ length: 7 }, (_, i) => ({ strike: 100 + i, c: { vol: (i + 1) * 10, oi: 0 }, p: { vol: (7 - i) * 10, oi: 0 } }));
ok(topStrikes(many, 5).calls.map(x => x.strike).join() === '106,105,104,103,102' && topStrikes(many, 5).puts.map(x => x.strike).join() === '100,101,102,103,104', 'top call-volume and put-volume strikes');
const before = [{ exp: '2026-12-11', strikes: [{ strike: 350, c: { oi: 300 }, p: { oi: 300 } }, { strike: 360, c: { oi: 100 }, p: { oi: 1500 } }] }, { exp: '2026-12-04', strikes: [{ strike: 340, c: { oi: 1 }, p: { oi: 1 } }] }];
const change = oiChange(parsed.expirations, before);
ok(JSON.stringify(Object.keys(change)) === '["2026-12-11"]' && change['2026-12-11'].map(x => `${x.strike}${x.side[0]}${x.change}`).join() === '360p-600,350c100', `OI change by strike vs the earlier upload, biggest first, only shared expiries (${change['2026-12-11'].map(x => `${x.strike}${x.side[0]}${x.change}`)})`);
ok(summarize(parsed, before.slice(0, 1)).oiChange && summarize(parsed).oiChange === null, 'OI change only with a previous upload');
const noNext = parseThinkorswim(csv().replace(/11 DEC 26  \(2\)[\s\S]*?\n\n15 JAN/, '15 JAN').replace(/19 FEB 27  \(72\)[\s\S]*$/, ''));
ok(summarize(noNext).next === null && summarize(noNext).totalExToday.pcVol === null, 'only today\'s expiry in the file → no next expiry, no put/call');

// ---- streaks, last 10 days, "after a streak like this"
ok(streakOf([5, 4, 3, 2, 1]).n === 4 && streakOf([5, 4, 3, 2, 1]).dir === 'down' && streakOf([1, 2, 3]).dir === 'up' && streakOf([1, 2, 3]).n === 2 && streakOf([1, 2, 2]).n === 0 && streakOf([1, 2, 1]).n === 1 && streakOf([3, 2, 1, 2]).dir === 'up' && streakOf([3, 2, 1, 2]).n === 1 && streakOf([1]).n === 0, 'streak count: 4↓, 2↑, a flat day ends it, one move = 1');
const mk = (closes, opens) => closes.map((c, i) => ({ d: `2026-11-${String(i + 1).padStart(2, '0')}`, o: opens ? opens[i] : c, c }));
const ten = lastTen(mk([10, 11, 10, 9, 9, 10, 11, 12, 11, 10, 9, 8]));
ok(ten.length === 10 && ten.map(x => x.up ? '↑' : '↓').join('') === '↓↓↓↑↑↑↓↓↓↓' && ten.at(-1).pct === Math.round((8 / 9 - 1) * 10000) / 100, `last 10 days: close vs the previous close (${ten.map(x => x.up ? '↑' : '↓').join('')}, last ${ten.at(-1).pct}%)`);
// a stock that always opens up after exactly 2 down days
const path = [], opens = []; let px = 100;
for (let i = 0; i < 60; i++) { const phase = i % 5; const prev = px; px = phase === 1 || phase === 2 ? px * 0.98 : px * 1.01; path.push(px); opens.push(phase === 2 ? prev * 0.9 : px); }
const barsA = mk(path.slice(0, 40), opens.slice(0, 40)).map((b, i) => ({ ...b, d: new Date(Date.parse('2026-01-05T12:00:00Z') + i * 864e5).toISOString().slice(0, 10) }));
const after = afterStreak(barsA, 'down', 2, 2);
ok(after.samples > 0 && after.upPct !== null && afterStreak(barsA, null, 0).upPct === null && afterStreak(barsA, 'down', 2, 2).years === 2, `"after a streak like this": ${after.samples} past cases, next open up ${after.upPct}%`);
const cleanBars = Array.from({ length: 30 }, (_, i) => ({ d: new Date(Date.parse('2026-01-05T12:00:00Z') + i * 864e5).toISOString().slice(0, 10), o: 0, c: 100 - (i % 3) }));   // 100, 99, 98, 100 ... every day after the 2nd down day the next open is higher
cleanBars.forEach((b, i) => { b.o = i && cleanBars[i - 1] ? cleanBars[i - 1].c + (i % 3 === 0 ? 3 : -1) : 100; });
const c2 = afterStreak(cleanBars.slice(0, 29), 'down', 2, 2);
ok(c2.samples === 9 && c2.upPct === 100, `exact numbers on made-up bars: after two down days the next open was higher in ${c2.upPct}% of ${c2.samples} cases`);

// ---- meter, light thresholds
ok(meterPos(0.66) === 66 && meterPos(0) === 0 && meterPos(1) === 100 && meterPos(0.5) === 50 && meterPos(1.4) === 100 && meterPos(-0.2) === 0, 'meter: the needle stands at the probability (clamped 0–100)');
ok(lightOf(0.6) === 'green' && lightOf(0.5999) === 'orange' && lightOf(0.4) === 'red' && lightOf(0.4001) === 'orange' && lightOf(0.5) === 'orange' && lightOf(0.99) === 'green' && lightOf(0.01) === 'red', 'light: ≥ 60% green, ≤ 40% red, else orange (edges included)');

// ---- "What's unusual": every case
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wrong = UNUSUAL_CASES.filter(([input, green, red]) => { const f = unusualFlags(input); return !same(f.green, green) || !same(f.red, red); });
ok(!wrong.length, `unusual rules: ${UNUSUAL_CASES.length} cases (${wrong.map(w => JSON.stringify(w[0])).join(' ')})`);

// ---- event note (STEP 151's list)
ok(eventNote('2026-12-10', '2026-12-11') === '⚠ CPI today 8:30 AM — wait for the reaction' && eventNote('2026-12-09', '2026-12-10') === '⚠ Fed decision today 2:00 PM — wait for the reaction', 'event note on the event day');
ok(eventNote('2026-12-08', '2026-12-09') === '⚠ Fed decision tomorrow 2:00 PM — wait for the reaction' && eventNote('2026-12-04', '2026-12-07') === null, 'event note the day before; none on a normal night');

// ---- Telegram text: only 🟢 / 🔴 stocks
const item = (symbol, p, etf, reason = 'x') => ({ symbol, p, light: lightOf(p), etf, reason });
ok(telegramText({ at: '4:20 PM', items: [item('TSLA', 0.66, 'TSLL', 'down 4.3%, flow turned bullish +49.5'), item('AAPL', 0.5, 'AAPU')], note: null }) === 'Next day 4:20 PM\n🟢 TSLA 66% ↑ TSLL (down 4.3%, flow turned bullish +49.5)', 'one 🟢 stock; the 🟠 one is left out');
ok(telegramText({ at: '4:20 PM', items: [item('TSLA', 0.7, 'TSLL'), item('MU', 0.3, 'MUD', 'weak'), item('AMD', 0.5, 'AMUU')], note: '⚠ CPI tomorrow 8:30 AM — wait for the reaction' }) === 'Next day 4:20 PM\n🟢 TSLA 70% ↑ TSLL (x)\n🔴 MU 70% ↓ MUD (weak)\n⚠ CPI tomorrow 8:30 AM — wait for the reaction', '🟢 and 🔴 together, then the event line');
ok(telegramText({ at: '4:20 PM', items: [item('TSLA', 0.5, 'TSLL'), item('MU', 0.55, null)], note: null }) === null && telegramText({ at: '4:20 PM', items: [item('AVGO', 0.62, null)], note: null }) === 'Next day 4:20 PM\n🟢 AVGO 62% ↑ (x)', 'all 🟠 → no message; a stock without an ETF name is listed without one');

// ---- the pooled model: made-up bars of 14 stocks where a drop of 4%+ is followed by a higher open
const weekdaysBack = (last, n) => { const out = []; let t = Date.parse(last + 'T12:00:00Z'); while (out.length < n) { const wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) out.unshift(new Date(t).toISOString().slice(0, 10)); t -= 864e5; } return out; };
const SYMS = ['TSLA', 'META', 'MSFT', 'AMZN', 'AAPL', 'GOOGL', 'NVDA', 'MU', 'AMD', 'AVGO', 'SNDK', 'TSM', 'SPCX', 'ANT'];
const synth = (offset, n = 700) => {
  const days = weekdaysBack('2026-12-08', n), out = []; let price = 100;
  days.forEach((d, i) => { const drop = (i + offset) % 10 === 5, prev = out.at(-1), close = drop ? price * 0.94 : price * (1 + (((i + offset) * 37) % 11 - 5) / 400); const open = prev && prev.drop ? prev.c * 1.02 : price * (1 + (((i + offset) * 53) % 7 - 3) / 600); out.push({ d, o: open, c: close, drop }); price = close; });
  return out;
};
const books = Object.fromEntries(SYMS.map((s, i) => [s, synth(i)]));
const rows = SYMS.flatMap(s => buildRows(books[s], {}, s));
ok(rows.length === 14 * 698 && rows.every(r => SYMS.includes(r.sym)), `pooled rows: all 14 stocks together (${rows.length})`);
const model = fitBoth(rows);
ok(model.open[18] === 0 && model.close[18] === 0 && model.open[17] === 0 && FEATURES[17] === 'afterHours' && FEATURES[18] === 'tosPc', 'after-hours and thinkorswim put/call weights are 0 after the fit');
const dropCtx = { move: -6, streakDir: 'down', streakN: 1, weekday: 3, weekOfMonth: 2, omenChg: null, afterHours: null, tosPc: null }, calmCtx = { ...dropCtx, move: 0.3, streakDir: 'up' };
const pDrop = predictBoth(model, dropCtx).pOpen;
ok(pDrop >= 0.6 && lightOf(pDrop) === 'green' && predictBoth(model, calmCtx).pOpen < 0.6, `a big drop that bounced in the data → green (${pDrop.toFixed(2)}), a calm day does not`);
ok(predictBoth(model, { ...dropCtx, tosPc: 3, afterHours: 4 }).pOpen === pDrop, 'a wild put/call or after-hours value changes nothing while its weight is 0');
ok(featureVector({ move: -4, streakDir: 'down', streakN: 4, weekday: 5, weekOfMonth: 5 })[2] === 1 && featureVector({ move: -3.9, streakDir: 'down', streakN: 4, weekday: 5, weekOfMonth: 5 })[2] === 0 && featureVector({ move: -3.9, streakDir: 'down', streakN: 4, weekday: 5, weekOfMonth: 5 })[3] === 1 && featureVector({ move: 4, weekday: 1, weekOfMonth: 1 })[5] === 1, 'move buckets: −4% and below, −4…−2, +2…+4, +4 and above');
ok(/^down 6\.0% today/.test(reasonOf(model.open, dropCtx)) && reasonOf(model.open, { ...dropCtx, afterHours: 1.1, omenChg: 49.5 }).startsWith('down 6.0% today, after-hours +1.1%, flow turned bullish (+49.5)') && !/after-hours|flow/.test(reasonOf(model.open, dropCtx)), `reason: ${reasonOf(model.open, dropCtx)}`);
const bt = backtest(rows, '2026-01-02');
ok(bt.report.open.train + bt.report.open.test === rows.length && bt.report.open.test > 1000 && bt.report.open.lights.green.hits === bt.report.open.lights.green.up && bt.report.open.lights.red.hits === bt.report.open.lights.red.nights - bt.report.open.lights.red.up, `backtest fits on the older rows and counts per light (${bt.report.open.train} train / ${bt.report.open.test} test, green ${bt.report.open.lights.green.nights} nights)`);
const mkDays = (n, informative) => Array.from({ length: n }, (_, i) => { const up = (i * 7) % 3 === 0 ? 1 : 0; return { pc: informative ? (up ? 0.6 : 1.6) : 1 + ((i * 13) % 5 - 2) / 20, offset: 0, up }; });
const few = evaluateTos(mkDays(19, true)), enough = evaluateTos(mkDays(20, true)), noise = evaluateTos(mkDays(40, false));
ok(!few.ready && few.weight === 0 && /19\/20/.test(few.note) && enough.ready && enough.helps && enough.weight < 0 && noise.ready && noise.weight === 0, `put/call: 19 days → weight 0 (${few.note}); 20 informative days → used (${enough.weight}); noise → stays 0`);

// ---- the function (stub database, fake Yahoo, no Telegram)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; const sentToFunction = [];
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
const yahooPrice = {}; let yahooUp = true;   // symbol → regular close today; missing = Yahoo has nothing
const unix = iso => Date.parse(iso) / 1000;
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('telegram-outbox')) { sentToFunction.push(url); return Response.json({}); }
  const m = url.match(/\/v8\/finance\/chart\/([A-Z]+)\?/);
  if (m) {
    if (!yahooUp || yahooPrice[m[1]] == null) return new Response('{}', { status: 429 });
    const p = yahooPrice[m[1]], times = ['2026-12-09T20:58:00Z', '2026-12-09T20:59:00Z', '2026-12-09T21:05:00Z', '2026-12-09T21:10:00Z'];   // 15:58 · 15:59 · 16:05 · 16:10 New York
    return Response.json({ chart: { result: [{ timestamp: times.map(unix), indicators: { quote: [{ close: [p, p, p * 1.011, p * 1.011] }] } }] } });
  }
  throw new Error('unexpected fetch ' + url);
};
await import('../../supabase/functions/next-day/index.ts');
const Real = Date;
const at = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const call = async (body = {}, headers = {}) => handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x', ...headers }, body: JSON.stringify(body) }));
const reset = (drop = true) => {
  DB.tables = { sp_compare: SYMS.map(symbol => ({ symbol, list: 'mag7' })), price_history: SYMS.flatMap(s => books[s].map(b => ({ symbol: s, trading_date: b.d, open: b.o, close: b.c }))), omen_daily_summary: [], telegram_outbox: [], nextday_outlook: [], nextday_runs: [], nextday_uploads: [], nextday_model: [],
    nextday_etf: [{ symbol: 'TSLA', long_etf: 'TSLL', inverse_etf: 'TSLZ' }, { symbol: 'MU', long_etf: 'MUU', inverse_etf: 'MUD' }] };
  SYMS.forEach(s => { yahooPrice[s] = books[s].at(-1).c; });   // a flat day for everyone …
  if (drop) yahooPrice.TSLA = books.TSLA.at(-1).c * 0.94;   // … except TSLA, down 6% (a bounce setup in this data)
  sentToFunction.length = 0; yahooUp = true;
};

reset(); at('2026-12-09T21:20:00Z');   // 4:20 PM New York (EST)
let result = await (await call()).json();
const outbox = DB.tables.telegram_outbox;
ok(result.status === 'sent' && outbox.length === 1 && /^Next day 4:20 PM\n🟢 TSLA \d+% ↑ TSLL \(/.test(outbox[0].text) && !/(AAPL|MSFT|META)/.test(outbox[0].text) && sentToFunction.length === 1, `4:20 PM → one message with the 🟢 stock only (${JSON.stringify(result)} ${outbox[0]?.text.split('\n')[0].slice(0, 100)})`);
ok(DB.tables.nextday_outlook.length === 14 && DB.tables.nextday_outlook.every(r => r.d === '2026-12-09' && r.last10.length === 10 && r.light_open && r.reason), 'an outlook row for every one of the 14 stocks (last 10 days, light, reason)');
const tsla = DB.tables.nextday_outlook.find(r => r.symbol === 'TSLA');
ok(/down 6\.0% today/.test(tsla.reason) && /after-hours \+1\.1%/.test(tsla.reason) && tsla.flags.green.some(f => /down 6\.0% today \(bounce setup\)/.test(f)) && tsla.after_streak.years === 2 && tsla.event_note === '⚠ Fed decision today 2:00 PM — wait for the reaction', `TSLA row: reason "${tsla.reason}", flags ${JSON.stringify(tsla.flags.green)}, event note`);
at('2026-12-09T21:24:00Z'); result = await (await call()).json();
ok(result.status === 'already_sent' && DB.tables.telegram_outbox.length === 1 && sentToFunction.length === 1 && DB.tables.nextday_outlook.length === 14, 'retry 4 minutes later: nothing sent twice, still one row per stock');
reset(false); at('2026-12-09T21:20:00Z'); result = await (await call()).json();
ok(result.status === 'all_orange' && !DB.tables.telegram_outbox.length && DB.tables.nextday_runs[0].sent_420_at && DB.tables.nextday_outlook.length === 14, 'all 🟠 → no message at all (rows are still stored)');
reset(); yahooUp = false; at('2026-12-09T21:20:00Z'); result = await (await call()).json();
ok(result.status === 'too_few_quotes' && !DB.tables.telegram_outbox.length && !DB.tables.nextday_outlook.length, 'Yahoo down → nothing stored, nothing sent (the next try does it)');
reset(); delete yahooPrice.NVDA; delete yahooPrice.SPCX; at('2026-12-09T21:20:00Z'); result = await (await call()).json();
ok(result.status === 'sent' && DB.tables.nextday_outlook.length === 12 && !DB.tables.nextday_outlook.some(r => r.symbol === 'NVDA'), 'two stocks without a quote are skipped, the other 12 still go out');
reset(); at('2026-12-09T19:00:00Z'); ok((await (await call()).json()).status === 'outside_window' && !DB.tables.telegram_outbox.length, '2:00 PM → nothing');
at('2026-12-12T21:20:00Z'); ok((await (await call()).json()).status === 'not_a_trading_day', 'Saturday → nothing');
// refresh after an OMEN upload: the flow change comes in, no Telegram
reset(); DB.tables.omen_daily_summary = [{ symbol: 'TSLA', trading_date: '2026-12-08', sentiment: '-36.9' }, { symbol: 'TSLA', trading_date: '2026-12-09', sentiment: '12.6' }];
at('2026-12-09T21:20:00Z'); await call(); const beforeFlow = DB.tables.nextday_outlook.find(r => r.symbol === 'TSLA').omen_chg;
reset(); at('2026-12-09T21:20:00Z'); await call(); DB.tables.omen_daily_summary = [{ symbol: 'TSLA', trading_date: '2026-12-08', sentiment: '-36.9' }, { symbol: 'TSLA', trading_date: '2026-12-09', sentiment: '12.6' }];
const sentBefore = DB.tables.telegram_outbox.length; at('2026-12-09T23:30:00Z');   // 6:30 PM
result = await (await call({ mode: 'refresh' }, { Authorization: 'Bearer test' })).json();
const refreshed = DB.tables.nextday_outlook.find(r => r.symbol === 'TSLA');
ok(beforeFlow === 12.6 + 36.9 && result.status === 'refreshed' && Math.abs(refreshed.omen_chg - 49.5) < 1e-9 && /flow turned bullish \(\+49\.5\)/.test(refreshed.reason) && refreshed.flags.green.some(f => /flow \+50/.test(f)) && DB.tables.nextday_outlook.length === 14 && DB.tables.telegram_outbox.length === sentBefore, `refresh after an OMEN upload brings the flow in (${refreshed.omen_chg}) and sends nothing`);

// ---- uploads (TSLA only)
const upload = async (csvText, iso, symbol = 'TSLA') => { at(iso); return call({ mode: 'upload', symbol, csv: csvText }, { Authorization: 'Bearer test' }); };
reset(); let r = await upload(csv(), '2026-12-08T19:45:00Z');   // Tue 14:45 New York → afternoon
let json = await r.json(), saved = DB.tables.nextday_uploads[0];
ok(r.status === 200 && json.status === 'ok' && saved.symbol === 'TSLA' && saved.slot === 'afternoon' && saved.d === '2026-12-08' && saved.file_time === '12/9/26 14:30:00' && saved.last === 353.01 && saved.expirations.length === 3 && saved.summary.totalExToday.pcVol === 1.179 && saved.summary.next.maxPain === 360 && saved.summary.oiChange === null, `upload saved with its slot (${saved.slot}), the file's own time and the summary`);
r = await upload(csv(), '2026-12-09T20:40:00Z'); ok(DB.tables.nextday_uploads[1].slot === 'other', 'an upload outside every slot is kept as "other"');
r = await upload(csv(), '2026-12-09T21:30:00Z');   // Wed 16:30 → close, compared with the previous day's upload
saved = DB.tables.nextday_uploads.at(-1);
ok(saved.slot === 'close' && saved.summary.comparedWith && saved.summary.comparedWith.d === '2026-12-08' && saved.summary.oiChange && Object.keys(saved.summary.oiChange).length === 2, `a later upload is compared with the previous trading day's (${JSON.stringify(saved.summary.comparedWith)})`);
const n = DB.tables.nextday_uploads.length; r = await upload('not a csv', '2026-12-09T21:31:00Z'); json = await r.json();
ok(r.status === 400 && /thinkorswim/.test(json.error) && DB.tables.nextday_uploads.length === n, 'a wrong file is refused and nothing is saved');
r = await upload(csv().replace(/for TSLA/, 'for NVDA'), '2026-12-09T21:32:00Z', 'NVDA'); json = await r.json();
ok(r.status === 400 && /TSLA only/.test(json.error) && DB.tables.nextday_uploads.length === n, 'another stock is not covered yet');
// the put/call volume of the TSLA upload is an input of the TSLA row but has weight 0
reset(); at('2026-12-09T20:30:00Z'); DB.tables.nextday_uploads = [{ user_id: 'owner-test', symbol: 'TSLA', d: '2026-12-09', summary: { totalExToday: { pcVol: 3 } } }];
at('2026-12-09T21:20:00Z'); await call(); const withUpload = DB.tables.nextday_outlook.find(r => r.symbol === 'TSLA');
reset(); at('2026-12-09T21:20:00Z'); await call(); const without = DB.tables.nextday_outlook.find(r => r.symbol === 'TSLA');
ok(withUpload.inputs.tosPc === 3 && withUpload.p_open === without.p_open, 'thinkorswim put/call is shown as an input but changes nothing (weight 0 before 20 days)');

console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
