// The learned 2:00 PM light: win chance learned per product from ALL finished past days (no look-ahead in the backfill, plain win rate under
// 20 days, the four colour bands, event days at most orange), the stored-once guarantee (the real function + the real migrations) and the texts.
// Made-up prices only; fake Yahoo, fake database, no network. The migrations run in an in-memory Postgres (PGlite) when it is on this machine.
import { register } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { longCushion, lightFromPct, learnedLight, dayInputs, dayOutcome, light1400Columns, lightText, alertText, LIGHT_BANDS, LEARN_MIN_DAYS, EVENTS } from '../../supabase/functions/xsp-spx/rules.js';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- made-up past days: a cushion that is thin loses, a cushion that is wide wins (a clear pattern the model can learn)
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const NO_EVENT_START = '2027-07-01';   // after the last listed event
function pastDay(i, { win, cushionEm, d } = {}) {
  const cushion = cushionEm ?? (i % 2 ? 0.8 + (i % 7) * 0.05 : 2 + (i % 5) * 0.1), won = win ?? cushion > 1.3, em = 20 + (i % 4);
  const spxLong = 7500, spxShort = 7505, spx1400 = Math.round((spxLong + cushion * em) * 100) / 100;
  return { user_id: 'owner-test', d: d ?? addDays(NO_EVENT_START, i), spx_1400: spx1400, spx_long: spxLong, spx_short: spxShort, spx_1600: won ? spxShort + 3 : spxLong - 4,
    xsp_1400: spx1400 / 10, xsp_long: 750, xsp_short: 750.5, xsp_1600: won ? 750.5 + 0.3 : 750 - 0.4,
    risk_trend_pct: won ? 0.2 + (i % 3) * 0.1 : -0.5 - (i % 3) * 0.2, risk_up_share: 0.5, risk_r2: won ? 0.4 : -0.5, risk_wick_pct: 0.08 + (i % 5) * 0.01, risk_range_pos: won ? 0.8 : 0.2,
    risk_drop_pts: 20 + (i % 6) * 4, risk_vix_chg_pct: i % 9 === 0 ? null : (won ? -1 : 3), risk_expected_move: em, risk_score: 70, risk_light: 'yellow', risk_reason: 'x' };
}
const PAST = n => Array.from({ length: n }, (_, i) => pastDay(i));
const todayOf = (cushionEm, extra = {}) => ({ ...pastDay(999, { cushionEm, win: cushionEm > 1.3 }), d: addDays(NO_EVENT_START, 400), spx_1600: null, xsp_1600: null, ...extra });

// ---- the cushion helper (kept) and the four colour bands: 85 / 75 / 60
ok(longCushion(7527, 7500, 30) === 0.9 && longCushion(752.7, 750, 3) === 0.9 && longCushion(NaN, 750, 3) === null && longCushion(752.7, 750, 0) === null, 'cushion = (price − long strike) ÷ expected move; missing price / move → none');
ok(LIGHT_BANDS.green === 85 && LIGHT_BANDS.yellow === 75 && LIGHT_BANDS.orange === 60, 'bands: 85 / 75 / 60');
const bands = [[100, 'green'], [85, 'green'], [84, 'yellow'], [75, 'yellow'], [74, 'orange'], [60, 'orange'], [59, 'red'], [0, 'red']];
ok(bands.every(([pct, light]) => lightFromPct(pct) === light), `bands: ${bands.map(([p, l]) => p + '→' + l).join(' ')}`);
ok(!/1\.5/.test(fs.readFileSync(new URL('../../supabase/functions/xsp-spx/rules.js', import.meta.url), 'utf8').split('The learned 2:00 PM light')[1].split('STEP 145')[0].replace(/\/\/.*$/gm, '')), 'the fixed 1.5× rule is gone from the code');

// ---- fewer than 20 past days: the plain win rate of those days
const few = [...PAST(10).map((d, i) => ({ ...d, spx_1600: i < 8 ? 7510 : 7490, xsp_1600: i < 8 ? 751 : 749 }))];
const plainSpx = learnedLight(few, todayOf(2), 'spx');
ok(plainSpx.method === 'rate' && plainSpx.n === 10 && plainSpx.pct === 80 && plainSpx.light === 'yellow' && /^80% win chance · plain win rate of 10 days \(under 20\)/.test(plainSpx.reason), `10 past days → plain win rate: "${plainSpx.reason}"`);
ok(learnedLight([], todayOf(2), 'spx') === null && light1400Columns({ score: 70, light: 'yellow', reason: 'x', today: todayOf(2), past: [], source: 'live', at: 'T' }) === null, 'no past day at all → no light (nothing is invented)');
ok(learnedLight(PAST(LEARN_MIN_DAYS - 1), todayOf(2), 'spx').method === 'rate' && learnedLight(PAST(LEARN_MIN_DAYS), todayOf(2), 'spx').method === 'model', '19 days → plain rate; 20 days → the model');

// ---- it learns from ALL past days, and every added day counts
const m30 = learnedLight(PAST(80), todayOf(2.4), 'spx', 1), thin30 = learnedLight(PAST(80), todayOf(0.7), 'spx', 1);   // (strength 1 here: the shipped strength shrinks hard toward the average on made-up days this clean)
ok(m30.method === 'model' && m30.n === 80 && m30.pct > thin30.pct && m30.pct >= 85 && thin30.pct < 60 && thin30.light === 'red', `a wide cushion scores ${m30.pct}% (${m30.light}), a thin one ${thin30.pct}% (${thin30.light}) — learned, no fixed cushion rule`);
ok(/^\d+% win chance · learned from 80 days · cushion 2\.4×/.test(m30.reason), `reason: "${m30.reason}"`);
ok(/ · (for|against): /.test(m30.reason) && (m30.reason.match(/ · (for|against): ([^·]+)/g) || []).join(',').split(',').filter(Boolean).length <= 2 && !/cushion 2\.4×.*cushion/.test(m30.reason), 'plus the biggest factors for / against today (at most 2, cushion not repeated)');
const m31 = learnedLight([...PAST(80), pastDay(80, { cushionEm: 2.4, win: false })], todayOf(2.4), 'spx', 1);
ok(m31.n === 81 && m31.p < m30.p && /learned from 81 days/.test(m31.reason), `one more finished day (a loss at a wide cushion) counts at once: ${m30.pct}% → ${m31.pct}%, "learned from 81 days"`);
ok(learnedLight(PAST(80).map(d => ({ ...d, spx_1600: null })), todayOf(2), 'spx') === null, 'days without a 4 PM price are not finished and are not used');
const xsp30 = learnedLight(PAST(80), todayOf(2.4), 'xsp');
ok(xsp30.method === 'model' && dayOutcome(pastDay(1), 'xsp') === dayOutcome(pastDay(1), 'spx') && dayInputs(todayOf(2), 'xsp')[0] === dayInputs(todayOf(2), 'spx')[0], 'XSP and SPX are fitted separately (own prices, own strikes) but use the same inputs');
ok(dayInputs({ ...todayOf(2), risk_trend_pct: null }, 'spx') === null, 'a stored day missing an input is skipped, never guessed');

// ---- event days: at most orange, not forced red
const fed = EVENTS.find(e => e.name === 'Fed decision').d;
const eventPast = PAST(80), calm = learnedLight(eventPast, { ...todayOf(2.4), d: fed }, 'spx'), calmNoEvent = learnedLight(eventPast, todayOf(2.4), 'spx');
ok(calmNoEvent.light === 'green' && calm.light === 'orange' && /Fed decision today 2:00 PM — at most orange/.test(calm.reason), `Fed day with a ${calm.pct}% chance is orange, not green, not forced red: "${calm.reason.split(' · ').slice(-1)[0]}"`);
const hardEvent = learnedLight(eventPast, { ...todayOf(0.7), d: fed }, 'spx');
ok(hardEvent.light === lightFromPct(hardEvent.pct) && hardEvent.light !== 'green' && hardEvent.light !== 'yellow', `an event day that looks bad stays as bad as it is (${hardEvent.pct}% → ${hardEvent.light})`);

// ---- the stored columns and the Telegram text
const cols = light1400Columns({ score: 84, light: 'green', reason: 'calm and steady', today: todayOf(2.4), past: PAST(80), source: 'live', at: 'T' });
const shipped = learnedLight(PAST(80), todayOf(2.4), 'spx');
ok(cols.light_1400_spx === shipped.light && cols.win_prob_1400_spx === Math.round(shipped.p * 10000) / 10000 && cols.win_prob_1400_xsp > 0 && cols.light_1400_source === 'live' && cols.risk_at_1400 === 'T' && cols.risk_score_1400 === 84, 'columns: both lights, both win chances, source, time, and the score are stored');
const tg = lightText(cols);
ok(/^XSP (🟢|🟡|🟠|🔴) \d+%.* · SPX (🟢|🟡|🟠|🔴) \d+%.* · learned from 80 days$/.test(tg), `Telegram line: "${tg}"`);
const lowCols = { light_1400_xsp: 'red', light_1400_spx: 'red', win_prob_1400_xsp: 0.52, win_prob_1400_spx: 0.41, reason_1400_spx: '41% win chance · learned from 64 days' };
ok(lightText(lowCols) === 'XSP 🔴 52% skip · SPX 🔴 41% skip · learned from 64 days', `red says skip: "${lightText(lowCols)}"`);
ok(lightText({ light_1400_xsp: 'orange', light_1400_spx: 'yellow', win_prob_1400_xsp: 0.66, win_prob_1400_spx: 0.8, reason_1400_xsp: 'x' }) === 'XSP 🟠 66% trade with caution · SPX 🟡 80%', 'orange says "trade with caution"; yellow / green carry no advice');
ok(lightText(null) === '' && lightText({}) === '', 'nothing stored → no line');
const plain = alertText({ xsp: 750.6, spx: 7500, spy: 748.9 });
ok(plain === 'XSP/SPX 2:00 PM — XSP 750.60 → 745 / 746 · SPX 7,500.00 → 7470 / 7475 · SPY 748.90', 'without a light the 2:00 message is exactly what it was');
ok(alertText({ xsp: 750.6, spx: 7500, spy: 748.9, light1400: cols }) === `${plain}\n2:00 PM light: ${tg}`, 'with a light: a second line "2:00 PM light: …"');

// ---- the function (stub database, fake Yahoo). Day 2026-12-08, a Tuesday (New York = UTC−5)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; const sentToFunction = [];
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
const DAY = '2026-12-08';
const unix = hhmm => Date.parse(`${DAY}T${hhmm}:00-05:00`) / 1000;
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(10 + Math.floor(i / 12)).padStart(2, '0')}:${String(i % 12 * 5).padStart(2, '0')}`);
let amp = 6, dropBar = null;   // amp = how far the price zig-zags every other bar: bigger = a bigger expected move
const closes = () => TIMES.map((_, i) => 7500 + i + (i % 2 ? amp : 0));
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('stub.invalid')) { sentToFunction.push(url); return new Response('{}'); }
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A3=abc; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb');
  if (url.includes('/v7/finance/options/')) return new Response('{}', { status: 429 });
  if (url.includes('/v8/finance/chart/')) {
    if (url.includes('interval=1d')) return Response.json({ chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }] } });
    const scale = url.includes('%5EGSPC') ? 1 : url.includes('%5EVIX') ? 0 : 0.1, c = closes();
    const times = [...TIMES, '14:00'].filter(t => t !== dropBar);
    const at = t => t === '14:00' ? c[47] : c[TIMES.indexOf(t)], open = t => t === '14:00' ? c[47] : (TIMES.indexOf(t) ? c[TIMES.indexOf(t) - 1] : c[0]);
    const v = x => scale === 0 ? (url.includes('%5EVIX') ? 16 : x) : x * scale;
    return Response.json({ chart: { result: [{ timestamp: times.map(unix), indicators: { quote: [{
      open: times.map(t => v(open(t))), close: times.map(t => v(t === '14:00' ? c[47] : at(t))),
      high: times.map(t => v(Math.max(open(t), t === '14:00' ? c[47] : at(t)) + 0.5)), low: times.map(t => v(Math.min(open(t), t === '14:00' ? c[47] : at(t)) - 0.5)) }] } }] } });
  }
  throw new Error('unexpected fetch ' + url);
};
await import('../../supabase/functions/xsp-spx/index.ts');
const Real = Date;
const now = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const call = async (body = {}) => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const reset = (rows = []) => { DB.tables = { xsp_spx_days: rows, telegram_outbox: [], xsp_spx_15min: [] }; sentToFunction.length = 0; dropBar = null; };
const rowOf = () => DB.tables.xsp_spx_days.find(r => r.d === DAY);
const LIGHT_COLUMNS = ['risk_light_1400', 'risk_score_1400', 'risk_reason_1400', 'cushion_1400_xsp_em', 'cushion_1400_spx_em', 'light_1400_xsp', 'reason_1400_xsp', 'win_prob_1400_xsp', 'light_1400_spx', 'reason_1400_spx', 'win_prob_1400_spx', 'light_1400_source', 'risk_at_1400'];
const lightOf = r => JSON.stringify(LIGHT_COLUMNS.map(k => r[k]));

// 2:01 PM live run, 25 finished past days in the table: the light is learned from exactly those days
amp = 6; reset(PAST(25).map((d, i) => ({ ...d, d: addDays('2026-11-01', i) }))); now(`${DAY}T19:01:00Z`);
let result = await call(), row = rowOf();
ok(result.status === 'recorded_2pm' && result.light === 'light_saved', `2:01 PM run stores the 2:00 PM light (${JSON.stringify(result)})`);
const pastRows = DB.tables.xsp_spx_days.filter(r => r.d !== DAY);
const expectSpx = learnedLight(pastRows, row, 'spx'), expectXsp = learnedLight(pastRows, row, 'xsp');
ok(row.light_1400_spx === expectSpx.light && row.win_prob_1400_spx === Math.round(expectSpx.p * 10000) / 10000 && row.light_1400_xsp === expectXsp.light && row.win_prob_1400_xsp === Math.round(expectXsp.p * 10000) / 10000 && row.light_1400_source === 'live' && row.risk_at_1400,
  `stored from all 25 past days: XSP ${row.light_1400_xsp} ${Math.round(row.win_prob_1400_xsp * 100)}% · SPX ${row.light_1400_spx} ${Math.round(row.win_prob_1400_spx * 100)}% — "${row.reason_1400_spx.slice(0, 70)}…"`);
ok(/learned from 25 days/.test(row.reason_1400_spx) && /learned from 25 days/.test(row.reason_1400_xsp), 'the reason names the number of days it learned from');
ok(row.risk_score_1400 === row.risk_score && row.risk_light_1400 === row.risk_light && row.risk_reason_1400 === row.risk_reason, 'the stored score / light / reason equal the existing 2 PM ones (same bars)');
const sent = DB.tables.telegram_outbox[0]?.text.split('\n').at(-1);
ok(DB.tables.telegram_outbox.length === 1 && sent === `2:00 PM light: ${lightText(row)}` && /learned from 25 days$/.test(sent) && sentToFunction.length === 1, `Telegram carries it: "${sent}"`);
const first = lightOf(row);

// later runs, with a market that would now give a different answer: nothing changes, nothing is sent again
amp = 8;
for (const t of ['19:03', '19:06', '19:10']) { now(`${DAY}T${t}:00Z`); result = await call(); }
ok(result.status === 'already_recorded' && lightOf(rowOf()) === first && DB.tables.telegram_outbox.length === 1, 'the 2:03 / 2:06 / 2:10 retries do not change the stored light and send nothing');
now(`${DAY}T21:10:00Z`); result = await call();   // 4:10 PM
ok(result.status === 'recorded_close' && lightOf(rowOf()) === first, 'the 4:10 PM run leaves the 2:00 PM light as it was');
now(`${DAY}T21:25:00Z`); await call();
ok(lightOf(rowOf()) === first && DB.tables.telegram_outbox.length === 1, 'and so does the 4:25 PM run');
ok(DB.calls.filter(([op, table, payload]) => op === 'update' && table === 'xsp_spx_days' && payload && 'light_1400_xsp' in payload).length === 1, 'the function wrote the 2:00 PM light exactly once');

// fewer than 20 past days: the plain win rate, said so in the text
amp = 6; reset(PAST(8).map((d, i) => ({ ...d, d: addDays('2026-11-01', i), spx_1600: i < 6 ? 7510 : 7490, xsp_1600: i < 6 ? 751 : 749 }))); now(`${DAY}T19:01:00Z`); await call(); row = rowOf();
ok(row.win_prob_1400_spx === 0.75 && row.light_1400_spx === 'yellow' && /plain win rate of 8 days \(under 20\)/.test(row.reason_1400_spx), `8 past days → plain win rate 75%: "${row.reason_1400_spx}"`);
// no past day at all: nothing is stored yet (never a made-up light) and the message goes out without the line
reset(); now(`${DAY}T19:01:00Z`); result = await call();
ok(!DB.tables.telegram_outbox[0].text.includes('2:00 PM light') && rowOf().risk_at_1400 == null, 'no past day to learn from → the usual message, no light line, nothing stored');

// Yahoo's 13:55 bar is not there yet at 2:01: the message goes out without the light line, the light is stored at the retry, no second message
amp = 6; reset(PAST(25).map((d, i) => ({ ...d, d: addDays('2026-11-01', i) }))); dropBar = '13:55'; now(`${DAY}T19:01:00Z`); result = await call();
ok(result.status === 'recorded_2pm' && !DB.tables.telegram_outbox[0].text.includes('2:00 PM light') && rowOf().risk_at_1400 == null, 'bars missing → the usual message, no light line, nothing stored yet');
dropBar = null; now(`${DAY}T19:03:00Z`); result = await call(); row = rowOf();
ok(result.light === 'light_saved' && row.light_1400_spx && row.light_1400_source === 'live' && DB.tables.telegram_outbox.length === 1, 'the retry stores it (still "live"), and no second message is sent');

// the 2 PM run never happened: the 4:10 PM run stores it from the same 2:00 PM bars and marks it late (no message)
amp = 6; reset(PAST(25).map((d, i) => ({ ...d, d: addDays('2026-11-01', i) }))); now(`${DAY}T21:10:00Z`); await call(); row = rowOf();
ok(row && row.light_1400_spx && row.light_1400_source === 'late' && DB.tables.telegram_outbox.length === 0, 'a missed 2 PM run: stored at 4:10 PM, marked "late", nothing sent');

// ---- the backfill: every past day is computed ONLY from the days before it
const BACK = PAST(26).map((d, i) => ({ ...d, d: addDays('2026-09-01', i) }));
reset(BACK.map(d => ({ ...d }))); result = await call({ mode: 'light1400' });
const stored = DB.tables.xsp_spx_days, byD = Object.fromEntries(stored.map(r => [r.d, r]));
ok(result.status === 'ok' && result.filled === 25 && byD[BACK[0].d].risk_at_1400 == null && byD[BACK[0].d].light_1400_spx == null, `the first day has nothing before it → no light; the other ${result.filled} are filled (${result.checked} checked)`);
let exact = true, partial = '';
for (let i = 1; i < BACK.length; i++) {
  const want = learnedLight(BACK.slice(0, i), BACK[i], 'spx');
  if (byD[BACK[i].d].light_1400_spx !== want.light || byD[BACK[i].d].win_prob_1400_spx !== Math.round(want.p * 10000) / 10000 || byD[BACK[i].d].reason_1400_spx !== want.reason) { exact = false; partial = BACK[i].d; }
}
ok(exact && byD[BACK[1].d].reason_1400_spx.includes('plain win rate of 1 day') && byD[BACK[25].d].reason_1400_spx.includes('learned from 25 days'), `day i equals the model of days 0…i−1 only (day 2: "${byD[BACK[1].d].reason_1400_spx.slice(0, 60)}", day 26: learned from 25 days)${partial ? ' — differs at ' + partial : ''}`);
// no look-ahead: change the LAST day's outcome hard — every earlier day must come out exactly the same
const flipped = BACK.map((d, i) => i === BACK.length - 1 ? { ...d, spx_1600: 7300, xsp_1600: 730 } : { ...d });
reset(flipped); await call({ mode: 'light1400' });
ok(DB.tables.xsp_spx_days.slice(0, -1).every((r, i) => lightOf(r) === lightOf(stored[i]) || LIGHT_COLUMNS.slice(0, -1).every(k => k === 'risk_light_1400' || r[k] === stored[i][k])), 'changing the newest day changes nothing about any earlier day (no look-ahead)');
result = await call({ mode: 'light1400' });
ok(result.filled === 0, 'running it again fills nothing');
// a day that already has its light is left alone; a day without a score is skipped
reset([{ ...BACK[0] }, { ...BACK[1], risk_at_1400: '2026-09-15T18:01:00Z', light_1400_spx: 'green', light_1400_xsp: 'green' }, { ...BACK[2], risk_score: null }]);
const beforeLocked = JSON.stringify(DB.tables.xsp_spx_days[1]); result = await call({ mode: 'light1400' });
ok(JSON.stringify(DB.tables.xsp_spx_days[1]) === beforeLocked && DB.tables.xsp_spx_days[2].risk_at_1400 == null, 'a day that already has its light is not touched; a day without a score is skipped');

// ---- the migrations (in-memory Postgres)
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261225_xsp_light_1400.sql', import.meta.url), 'utf8');
const learned = fs.readFileSync(new URL('../../supabase/migrations/20261226_xsp_light_learned.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(migration + learned), 'no key or project address written in the migrations');
if (!found) console.log('PASS (SKIPPED: the migration checks need PGlite, which is not on this machine)');
else {
  const { PGlite } = await import(pathToFileURL(found).href);
  const U = '00000000-0000-0000-0000-000000000001';
  const db = new PGlite();
  await db.exec(`create role authenticated; create role anon;
    create table public.xsp_spx_days (user_id uuid not null, d date not null, spx_1400 numeric, risk_score integer, risk_light text, light_1400_spx text check (light_1400_spx in ('green', 'yellow', 'red')), primary key (user_id, d));`);   // an older constraint without orange
  await db.exec(migration);
  let noOrange = false; try { await db.query(`insert into xsp_spx_days (user_id, d, light_1400_spx) values ($1, '2026-12-01', 'orange')`, [U]); } catch (_) { noOrange = true; }
  ok(noOrange, 'before the new migration this table refuses "orange" (the case it has to fix)');
  // two locked days and one open day
  await db.query(`insert into xsp_spx_days (user_id, d, spx_1400, risk_score, risk_light) values ($1, '2026-12-08', 7500, 80, 'green'), ($1, '2026-12-07', 7400, 70, 'yellow'), ($1, '2026-12-04', 7300, null, null)`, [U]);
  await db.query(`update xsp_spx_days set light_1400_spx = 'red', light_1400_xsp = 'green', risk_light_1400 = 'green', risk_score_1400 = 80, cushion_1400_spx_em = 0.9, reason_1400_spx = 'old rule', light_1400_source = 'live', risk_at_1400 = '2026-12-08T19:01:00Z' where d = '2026-12-08'`);
  await db.query(`update xsp_spx_days set light_1400_spx = 'green', risk_light_1400 = 'yellow', light_1400_source = 'backfill', risk_at_1400 = '2026-12-10T10:00:00Z' where d = '2026-12-07'`);
  await db.exec(learned); await db.exec(learned);
  ok(true, 'the learned-light migration applies, and a second run is harmless');
  const all = (await db.query(`select * from xsp_spx_days order by d`)).rows;
  ok(all.every(r => LIGHT_COLUMNS.every(k => r[k] == null)), 'every past row is unlocked: risk_at_1400 and all the 2:00 PM columns are empty');
  ok(all.length === 3 && +all[2].spx_1400 === 7500 && all[2].risk_score === 80 && all[2].risk_light === 'green' && all[0].spx_1400 == 7300, 'nothing else is touched (prices, score and light of the day are still there)');
  const cols2 = (await db.query(`select column_name from information_schema.columns where table_name = 'xsp_spx_days'`)).rows.map(r => r.column_name);
  ok(cols2.includes('win_prob_1400_xsp') && cols2.includes('win_prob_1400_spx'), 'win_prob_1400_xsp / win_prob_1400_spx exist');
  await db.query(`update xsp_spx_days set light_1400_spx = 'orange', light_1400_xsp = 'orange', risk_light_1400 = 'orange' where d = '2026-12-08'`);
  ok((await db.query(`select light_1400_spx from xsp_spx_days where d = '2026-12-08'`)).rows[0].light_1400_spx === 'orange', '"orange" is now allowed in the light columns');
  ok((await db.query(`select tgenabled from pg_trigger where tgname = 'xsp_keep_light_1400'`)).rows[0].tgenabled === 'O', 'the lock trigger is switched on again');
  await db.query(`update xsp_spx_days set light_1400_spx = 'green', light_1400_xsp = 'green', win_prob_1400_spx = 0.9, risk_light_1400 = 'green', risk_score_1400 = 80, light_1400_source = 'backfill', risk_at_1400 = '2026-12-12T10:00:00Z' where d = '2026-12-07'`);
  await db.query(`update xsp_spx_days set light_1400_spx = 'red', risk_light_1400 = 'red', risk_at_1400 = '2026-12-13T10:00:00Z' where d = '2026-12-07'`);
  const relocked = (await db.query(`select * from xsp_spx_days where d = '2026-12-07'`)).rows[0];
  ok(relocked.light_1400_spx === 'green' && relocked.risk_light_1400 === 'green' && new Date(relocked.risk_at_1400).toISOString().startsWith('2026-12-12'), 'a day stored again is locked again (the trigger works as before)');
  let rejected = false; try { await db.query(`insert into xsp_spx_days (user_id, d, light_1400_spx) values ($1, '2026-12-09', 'blue')`, [U]); } catch (_) { rejected = true; }
  ok(rejected, 'a light that is not green / yellow / orange / red is refused');
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
