// STEP 145: the 15-minute updates — slot check, distance / colour math, message text, and the function itself (stub database, fake Yahoo, no Telegram).
import { register } from 'node:module';
import fs from 'node:fs';
import { slotAt, slotLabel, distanceInfo, quarterText, alertText, riskResult, eventResult, EVENTS, eventOn, QUARTER_SLOTS } from '../../supabase/functions/xsp-spx/rules.js';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- slots
ok(QUARTER_SLOTS.length === 7 && QUARTER_SLOTS[0] === '14:15' && QUARTER_SLOTS[6] === '15:45', 'seven slots, 2:15 … 3:45');
ok(slotAt(14, 15) === '14:15' && slotAt(14, 17) === '14:15' && slotAt(15, 45) === '15:45' && slotAt(15, 0) === '15:00', 'slot: 2:15, the 2-minute retry, 3:45 and 3:00 are slots');
ok(slotAt(14, 20) === null && slotAt(14, 0) === null && slotAt(14, 10) === null && slotAt(14, 14) === null && slotAt(16, 0) === null && slotAt(15, 50) === null, 'slot: 2:20, 2:00, 2:10, 2:14, 3:50 and 4:00 are not');
ok(slotLabel('14:15') === '2:15 PM' && slotLabel('15:45') === '3:45 PM', 'slot labels');

// ---- distance and colour (same rule as the tab): below 0 red, 0 white, up to one strike orange, above that green
const dc = (price, short, kind) => { const x = distanceInfo(price, short, kind); return `${x.distance}:${x.color}`; };
ok([dc(745.99, 746, 'xsp'), dc(746, 746, 'xsp'), dc(746.5, 746, 'xsp'), dc(747, 746, 'xsp'), dc(748.2, 746, 'xsp')].join() === '-0.01:red,0:white,0.5:orange,1:orange,2.2:green', 'XSP distance and colour');
ok([dc(7474.99, 7475, 'spx'), dc(7475, 7475, 'spx'), dc(7480, 7475, 'spx'), dc(7480.01, 7475, 'spx'), dc(7512.4, 7475, 'spx')].join() === '-0.01:red,0:white,5:orange,5.01:green,37.4:green', 'SPX distance and colour');
ok(distanceInfo(null, 7475, 'spx') === null && distanceInfo(7500, NaN, 'spx') === null, 'no price or strike → no distance');

// ---- message text
const base = { slot: '14:30', xsp: 748.2, xspShort: 746, spx: 7512.4, spxShort: 7475 };
ok(quarterText({ ...base, xspMark: 0.97, spxMark: 4.85 }) === 'XSP/SPX 2:30 PM — XSP 748.20 · 🟢 +2.20 over 746 · SPX 7,512.40 · 🟢 +37.40 over 7475 · spread mark XSP 0.97 / SPX 4.85', 'message with both marks');
ok(quarterText(base) === 'XSP/SPX 2:30 PM — XSP 748.20 · 🟢 +2.20 over 746 · SPX 7,512.40 · 🟢 +37.40 over 7475', 'message without quotes has no spread part');
ok(quarterText({ ...base, spxMark: 4.85 }).endsWith('· spread mark SPX 4.85') && quarterText({ ...base, xspMark: 0.97 }).endsWith('· spread mark XSP 0.97'), 'message with one mark names only that one');
ok(quarterText({ ...base, slot: '15:45', xsp: 745.5, spx: 7475, xspMark: 0, spxMark: 0.1 }) === 'XSP/SPX 3:45 PM — XSP 745.50 · 🔴 −0.50 under 746 · SPX 7,475.00 · ⚪ 0.00 on 7475 · spread mark XSP 0.00 / SPX 0.10', 'message: red below, white on the strike, a 0.00 mark is still a mark');

// ---- STEP 151: event days (made-up bars; the dates are the real calendar entries)
const must = [['2026-09-16', 'Fed decision', '2:00 PM'], ['2026-10-28', 'Fed decision', '2:00 PM'], ['2026-12-09', 'Fed decision', '2:00 PM'], ['2026-12-10', 'CPI', '8:30 AM'], ['2026-12-30', 'FOMC minutes', '2:00 PM'], ['2027-01-13', 'CPI', '8:30 AM'], ['2027-01-27', 'Fed decision', '2:00 PM']];
ok(must.every(([d, name, time]) => eventOn(d)?.name === name && eventOn(d)?.time === time) && eventOn('2026-12-08') === null, 'event list holds the required dates; a normal day has none');
ok(EVENTS.every((e, i) => /^\d{4}-\d\d-\d\d$/.test(e.d) && (!i || EVENTS[i - 1].d <= e.d)) && EVENTS[0].d >= '2026-09-01' && EVENTS.at(-1).d <= '2027-06-30', 'event list is dated, in order, 2026-09-01 … 2027-06-30');
const htmlEvents = [...fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8').match(/const XSP_EVENTS = \[([\s\S]*?)\];\n/)[1].matchAll(/\['([\d-]+)', '([^']+)', '([^']+)'\]/g)].map(m => `${m[1]}|${m[2]}|${m[3]}`);
ok(JSON.stringify(htmlEvents) === JSON.stringify(EVENTS.map(e => `${e.d}|${e.time}|${e.name}`)), 'the tab\'s copy of the event list equals the function\'s');
const dayPath = Array.from({ length: 48 }, (_, i) => 7500 + i * 0.5);
const riskDay = { bars: dayPath.map((c, i) => { const o = i ? dayPath[i - 1] : dayPath[0]; return { o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c }; }), price14: 7524, vix10: 16, vix14: 15.5, spxShort: 7440, xspShort: 744, xspPrice14: 752.4 };
const normal = riskResult(riskDay, '2026-12-08'), eventDay = riskResult(riskDay, '2026-12-09'), noDate = riskResult(riskDay);
ok(normal.light === 'green' && noDate.light === 'green' && normal.reason === 'calm and steady' && normal.score === noDate.score, `normal day unchanged: ${normal.light} ${normal.score} "${normal.reason}"`);
ok(eventDay.light === 'red' && eventDay.score === normal.score && eventDay.reason === `Fed decision today 2:00 PM — 🔴 (score ${normal.score})`, `event day: forced red, same score, reason "${eventDay.reason}"`);
const fedEvent = eventOn('2026-12-09');
ok(alertText({ xsp: 750.6, spx: 7500, spy: 748.9, event: fedEvent }) === '⚠ Fed decision today 2:00 PM — too risky to trade\nXSP/SPX 2:00 PM — XSP 750.60 → 745 / 746 · SPX 7,500.00 → 7470 / 7475 · SPY 748.90', '2 PM alert gets the warning as its first line');
ok(alertText({ xsp: 750.6, spx: 7500, spy: 748.9 }).startsWith('XSP/SPX 2:00 PM') && alertText({ xsp: 750.6, spx: 7500, spy: 748.9, event: eventOn('2026-12-10') }).startsWith('⚠ CPI today 8:30 AM — trade smaller or skip\n') && alertText({ xsp: 750.6, spx: 7500, spy: 748.9, event: eventOn('2026-12-30') }).startsWith('⚠ FOMC minutes today 2:00 PM — trade smaller or skip\n'), 'normal-day alert unchanged; CPI and minutes say "trade smaller or skip", the Fed day "too risky to trade"');
const cpiDay = riskResult(riskDay, '2026-12-10'), minutesDay = riskResult(riskDay, '2026-12-30');
ok(cpiDay.light === 'orange' && cpiDay.score === normal.score && cpiDay.reason === `CPI today 8:30 AM — 🟠 (score ${normal.score})` && minutesDay.light === 'orange' && minutesDay.reason.startsWith('FOMC minutes today 2:00 PM — 🟠'), `CPI / minutes day: calculated green → forced orange, score kept: "${cpiDay.reason}"`);
const redBars = Array.from({ length: 48 }, (_, i) => 7500 - i * 5), redDay = { ...riskDay, bars: redBars.map((c, i) => { const o = i ? redBars[i - 1] : redBars[0]; return { o, h: Math.max(o, c) + 8, l: Math.min(o, c) - 8, c }; }), price14: 7260, vix14: 24, spxShort: 7262 };
const redCpi = riskResult(redDay, '2026-12-10'), redNormal = riskResult(redDay, '2026-12-08');
ok(redNormal.light === 'red' && redCpi.light === 'red' && redCpi.score === redNormal.score && redCpi.reason === `CPI today 8:30 AM — 🔴 (score ${redNormal.score})`, `a calculated red on a CPI day stays red: "${redCpi.reason}"`);
ok(eventResult(eventOn('2026-12-09'), 90, 'green').light === 'red' && eventResult(eventOn('2026-12-10'), 90, 'green').light === 'orange' && eventResult(eventOn('2026-12-10'), 10, 'red').light === 'red', 'forced levels: Fed red, CPI orange, calculated red kept');
ok(quarterText({ ...base, event: eventOn('2026-12-10') }).startsWith('⚠ CPI today 8:30 AM — trade smaller or skip\nXSP/SPX 2:30 PM — '), '15-minute message on a CPI day: "trade smaller or skip"');
ok(quarterText({ ...base, event: fedEvent }).startsWith('⚠ Fed decision today 2:00 PM — too risky to trade\nXSP/SPX 2:30 PM — ') && quarterText(base).startsWith('XSP/SPX 2:30 PM'), '15-minute message: warning first line on an event day only');

// ---- the function: stub database + fake Yahoo (day 2026-12-09, a Wednesday)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; const sentToFunction = [];
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
const DAY = '2026-12-08'; let barDay = DAY;   // the day the fake Yahoo bars are for
const unix = hhmm => Date.parse(`${barDay}T${hhmm}:00-05:00`) / 1000;
let optionsAvailable = true;
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.includes('stub.invalid')) { sentToFunction.push(url); return new Response('{}'); }
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A3=abc; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb');
  if (url.includes('/v7/finance/options/')) {
    if (!optionsAvailable) return new Response('{}', { status: 429 });
    const stamp = +new URL(url).searchParams.get('date'), spx = url.includes('%5ESPX');
    const calls = spx ? [{ strike: 7470, bid: 40, ask: 40.5 }, { strike: 7475, bid: 35.15, ask: 35.65 }] : [{ strike: 745, bid: 4, ask: 4.2 }, { strike: 746, bid: 3.1, ask: 3.2 }];
    return Response.json({ optionChain: { result: [{ options: [{ expirationDate: stamp, calls }] }] } });
  }
  if (url.includes('/v8/finance/chart/')) {   // 5-minute bars 14:00 … 14:30 (the 14:30 bar is the newest)
    const base = url.includes('SPY') ? 748 : url.includes('XSP') ? 748.2 : 7512.4, times = ['14:00', '14:05', '14:10', '14:15', '14:20', '14:25', '14:30', '14:35'];
    return Response.json({ chart: { result: [{ timestamp: times.map(unix), indicators: { quote: [{ open: times.map((_, i) => base + i * 0.01), close: times.map((_, i) => base + i * 0.01 + 0.005) }] } }] } });
  }
  throw new Error('unexpected fetch ' + url);
};
await import('../../supabase/functions/xsp-spx/index.ts');
const Real = Date;
const at = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const call = async () => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify({ mode: 'quarter' }) }))).json();
const reset = () => { DB.tables = { xsp_spx_days: [{ user_id: 'owner-test', d: DAY, xsp_long: 745, xsp_short: 746, spx_long: 7470, spx_short: 7475 }], telegram_outbox: [], xsp_spx_15min: [] }; sentToFunction.length = 0; optionsAvailable = true; };

reset(); at(`${DAY}T19:30:00Z`);   // 14:30 New York (EST)
let result = await call(), stored = DB.tables.xsp_spx_15min[0];
ok(result.status === 'recorded_and_sent' && DB.tables.xsp_spx_15min.length === 1 && stored.t === '14:30' && stored.d === DAY, `14:30 → one snapshot saved and sent (${JSON.stringify(result)})`);
ok(stored.spx === 7512.46 && stored.xsp === 748.26 && stored.spy === 748.06, `prices are the 14:30 bar's open (${stored.spx} / ${stored.xsp} / ${stored.spy})`);
ok(stored.spx_dist === 37.46 && stored.xsp_dist === 2.26 && stored.xsp_mark === 0.95 && stored.spx_mark === 4.85 && stored.xsp_bid === 0.8 && stored.spx_ask === 5.35 && stored.sent_at, 'distances, spread bid / ask / mark and sent_at saved');
ok(DB.tables.telegram_outbox.length === 1 && DB.tables.telegram_outbox[0].text.startsWith('XSP/SPX 2:30 PM — XSP 748.26 · 🟢 +2.26 over 746') && DB.tables.telegram_outbox[0].text.endsWith('spread mark XSP 0.95 / SPX 4.85') && sentToFunction.length === 1, 'one Telegram message queued and the outbox function called');

at(`${DAY}T19:32:00Z`);   // the 2-minute retry
result = await call();
ok(result.status === 'already_recorded' && DB.tables.telegram_outbox.length === 1 && DB.tables.xsp_spx_15min.length === 1 && sentToFunction.length === 1, 'retry 2 minutes later: nothing sent twice, nothing saved twice');

reset(); optionsAvailable = false; at(`${DAY}T19:45:00Z`);   // 14:45 with no Yahoo options
result = await call(); stored = DB.tables.xsp_spx_15min[0];
ok(result.status === 'recorded_and_sent' && stored.xsp_mark == null && stored.spx_mark == null && !DB.tables.telegram_outbox[0].text.includes('spread mark'), 'no Yahoo quote → empty marks, message without the spread part');
optionsAvailable = true; at(`${DAY}T19:47:00Z`); await call();
ok(DB.tables.xsp_spx_15min[0].spx_mark === 4.85 && DB.tables.telegram_outbox.length === 1, 'the retry fills a quote that was missing, still no second message');

reset(); DB.tables.xsp_spx_days[0].d = '2026-12-09'; barDay = '2026-12-09'; at('2026-12-09T19:30:00Z');
await call(); barDay = DAY;
ok(DB.tables.telegram_outbox[0]?.text.startsWith('⚠ Fed decision today 2:00 PM — too risky to trade\nXSP/SPX 2:30 PM — '), '15-minute update on the Fed day carries the warning (function)');
reset(); at(`${DAY}T19:30:00Z`); await call();
ok(!DB.tables.telegram_outbox[0].text.includes('⚠'), 'normal day: no warning (function)');
// one-off: stored past event days turn red, keeping their score; other days stay as they are
reset(); DB.tables.xsp_spx_days = [{ user_id: 'owner-test', d: '2026-09-16', risk_score: 82, risk_light: 'red', risk_reason: 'old' }, { user_id: 'owner-test', d: '2026-09-17', risk_score: 90, risk_light: 'green', risk_reason: 'calm and steady' }, { user_id: 'owner-test', d: '2026-10-14', risk_score: null },
  { user_id: 'owner-test', d: '2026-09-11', risk_score: 81, risk_light: 'red', risk_reason: 'old' }, { user_id: 'owner-test', d: '2026-11-10', risk_score: 10, risk_light: 'red', risk_reason: 'old' }];
const fixed = await (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify({ mode: 'event_lights' }) }))).json(), [fed, other, noScore, cpi, redCpiRow] = DB.tables.xsp_spx_days;
ok(JSON.stringify(fixed.changed) === JSON.stringify({ '2026-09-16': 'red', '2026-09-11': 'orange', '2026-11-10': 'red' }) && cpi.risk_light === 'orange' && cpi.risk_reason === 'CPI today 8:30 AM — 🟠 (score 81)' && cpi.risk_score === 81 && redCpiRow.risk_light === 'red' && redCpiRow.risk_reason === 'CPI today 8:30 AM — 🔴 (score 10)' && fed.risk_light === 'red' && fed.risk_score === 82 && fed.risk_reason === 'Fed decision today 2:00 PM — 🔴 (score 82)' && other.risk_light === 'green' && other.risk_reason === 'calm and steady' && noScore.risk_light === undefined, 'past event days: Fed red, CPI orange (or red when the score says red), scores kept; a normal day and a day without a score untouched');
reset(); at(`${DAY}T19:20:00Z`);
ok((await call()).status === 'outside_window' && !DB.tables.xsp_spx_15min.length && !DB.tables.telegram_outbox.length, '14:20 → nothing');
reset(); DB.tables.xsp_spx_days = []; at(`${DAY}T19:15:00Z`);
ok((await call()).status === 'no_2pm_row' && !DB.tables.telegram_outbox.length, 'no 2 PM row that day → nothing');
reset(); at('2026-12-12T19:30:00Z');   // a Saturday
ok((await call()).status === 'outside_window' && !DB.tables.telegram_outbox.length, 'weekend → nothing');
reset(); at('2026-07-01T18:30:00Z');   // 14:30 in daylight-saving time
DB.tables.xsp_spx_days[0].d = '2026-07-01';
ok((await call()).status !== 'outside_window', 'daylight-saving time: 18:30 UTC is 2:30 PM New York');

console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
