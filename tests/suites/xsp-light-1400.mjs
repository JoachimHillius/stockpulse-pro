// The fixed 2:00 PM light: the cushion rule, the stored-once guarantee (the real function + the real migration), and the 2 PM Telegram text.
// Made-up prices only; fake Yahoo, fake database, no network. The migration runs in an in-memory Postgres (PGlite) when it is on this machine.
import { register } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MIN_CUSHION_EM, longCushion, productLight, light1400Columns, lightText, alertText, spxStrikes, xspStrikes } from '../../supabase/functions/xsp-spx/rules.js';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- the rule on plain numbers: expected move 30 SPX points (3.0 XSP points)
const base = { light: 'green', reason: 'calm and steady' };
ok(MIN_CUSHION_EM === 1.5, 'the limit is 1.5× the expected move');
ok(longCushion(7527, 7500, 30) === 0.9 && longCushion(7548, 7500, 30) === 1.6 && longCushion(7545, 7500, 30) === 1.5, 'cushion = (price − long strike) ÷ expected move: 27 → 0.9×, 48 → 1.6×, 45 → 1.5×');
ok(longCushion(752.7, 750, 3) === 0.9 && longCushion(NaN, 750, 3) === null && longCushion(752.7, 750, 0) === null && longCushion(752.7, null, 3) === null, 'XSP uses its own points; missing price / strike / expected move → no cushion (never a false skip)');
const red = productLight(base, 0.9), fine = productLight(base, 1.6), edge = productLight(base, 1.5), none = productLight(base, null);
ok(red.light === 'red' && red.reason === 'skip: cushion only 0.9× expected move', `0.9× → red: "${red.reason}"`);
ok(fine.light === 'green' && fine.reason === 'calm and steady', '1.6× → not red by this rule (the base light stays)');
ok(edge.light === 'green' && productLight(base, 1.4999).light === 'red', 'exactly 1.5× is fine, just under is red');
ok(none.light === 'green', 'no cushion known → the base light stays');
ok(productLight(base, 1.46).reason === 'skip: cushion only 1.4× expected move', 'a 1.46× skip never reads "1.5×"');
ok(productLight({ light: 'red', reason: 'falling 1.2% since 10:00' }, 0.9).reason === 'skip: cushion only 0.9× expected move · falling 1.2% since 10:00' && productLight({ light: 'orange', reason: 'choppy 1.8× normal' }, 2).light === 'orange', 'a base red keeps its reason after the skip; other rules are untouched (orange stays orange)');
// per product: SPX long 7500 and XSP long 750; at 7527 / 752.7 with a 30-point move XSP is 0.9× as well, so use different prices to split them
const split = light1400Columns({ score: 84, light: 'green', reason: 'calm and steady', expectedMove: 30, spx1400: 7527, spxLong: 7500, xsp1400: 754.8, xspLong: 750, source: 'live', at: 'T' });
ok(split.light_1400_spx === 'red' && split.light_1400_xsp === 'green' && split.cushion_1400_spx_em === 0.9 && split.cushion_1400_xsp_em === 1.6, 'XSP and SPX are judged separately: SPX 0.9× red, XSP 1.6× green');
ok(split.risk_light_1400 === 'green' && split.risk_score_1400 === 84 && split.risk_reason_1400 === 'calm and steady' && split.light_1400_source === 'live' && split.risk_at_1400 === 'T', 'the score, base light and reason are stored too');
ok(light1400Columns({ score: NaN, light: 'green', expectedMove: 30 }) === null && light1400Columns({ score: 80, light: null, expectedMove: 30 }) === null, 'no score → nothing to store');

// ---- the Telegram text
ok(lightText(split) === 'XSP 🟢 · SPX 🔴 skip: cushion 0.9× expected move', `Telegram line: "${lightText(split)}"`);
const bothOk = light1400Columns({ score: 90, light: 'green', reason: 'x', expectedMove: 30, spx1400: 7548, spxLong: 7500, xsp1400: 754.8, xspLong: 750, source: 'live', at: 'T' });
ok(lightText(bothOk) === 'XSP 🟢 · SPX 🟢' && lightText(null) === '' && lightText({}) === '', 'both fine → just the two lights; nothing stored → no line');
const plain = alertText({ xsp: 750.6, spx: 7500, spy: 748.9 });
ok(plain === 'XSP/SPX 2:00 PM — XSP 750.60 → 745 / 746 · SPX 7,500.00 → 7470 / 7475 · SPY 748.90', 'without a light the 2:00 message is exactly what it was');
ok(alertText({ xsp: 750.6, spx: 7500, spy: 748.9, light1400: split }) === `${plain}\n2:00 PM light: XSP 🟢 · SPX 🔴 skip: cushion 0.9× expected move`, 'with a light: a second line "2:00 PM light: …"');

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
const LIGHT_COLUMNS = ['risk_light_1400', 'risk_score_1400', 'risk_reason_1400', 'cushion_1400_xsp_em', 'cushion_1400_spx_em', 'light_1400_xsp', 'reason_1400_xsp', 'light_1400_spx', 'reason_1400_spx', 'light_1400_source', 'risk_at_1400'];
const lightOf = r => JSON.stringify(LIGHT_COLUMNS.map(k => r[k]));

// 2:01 PM, a day where SPX has the thinner cushion
amp = 6; reset(); now(`${DAY}T19:01:00Z`);
let result = await call(), row = rowOf();
ok(result.status === 'recorded_2pm' && result.light === 'light_saved', `2:01 PM run stores the 2:00 PM light (${JSON.stringify(result)})`);
ok(row.light_1400_xsp === 'green' && row.light_1400_spx === 'red' && row.reason_1400_spx === 'skip: cushion only 1.1× expected move' && row.cushion_1400_spx_em < 1.5 && row.cushion_1400_xsp_em > 1.5 && row.light_1400_source === 'live' && row.risk_at_1400,
  `XSP 🟢 ${row.cushion_1400_xsp_em}× · SPX 🔴 ${row.cushion_1400_spx_em}× — "${row.reason_1400_spx}"`);
ok(row.risk_score_1400 === row.risk_score && row.risk_light_1400 === row.risk_light && row.risk_reason_1400 === row.risk_reason, 'the stored score / light / reason equal the existing 2 PM ones (same bars)');
ok(DB.tables.telegram_outbox.length === 1 && DB.tables.telegram_outbox[0].text.endsWith('\n2:00 PM light: XSP 🟢 · SPX 🔴 skip: cushion 1.1× expected move') && sentToFunction.length === 1, `Telegram carries it: "${DB.tables.telegram_outbox[0]?.text.split('\n').at(-1)}"`);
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

// a calm day: SPX cushion over 1.5× → green for both
amp = 4; reset(); now(`${DAY}T19:01:00Z`); await call(); row = rowOf();
ok(row.light_1400_xsp === 'green' && row.light_1400_spx === 'green' && row.cushion_1400_spx_em > 1.5 && DB.tables.telegram_outbox[0].text.endsWith('\n2:00 PM light: XSP 🟢 · SPX 🟢'), `cushion ${row.cushion_1400_spx_em}× → not red by this rule: "${DB.tables.telegram_outbox[0].text.split('\n').at(-1)}"`);
// a wild day: both under 1.5×
amp = 8; reset(); now(`${DAY}T19:01:00Z`); await call(); row = rowOf();
ok(row.light_1400_xsp === 'red' && row.light_1400_spx === 'red' && DB.tables.telegram_outbox[0].text.endsWith('XSP 🔴 skip: cushion 1.3× expected move · SPX 🔴 skip: cushion 0.7× expected move'), `both skipped: "${DB.tables.telegram_outbox[0].text.split('\n').at(-1)}"`);

// Yahoo's 13:55 bar is not there yet at 2:01: the message goes out without the light line, the light is stored at the retry, no second message
amp = 6; reset(); dropBar = '13:55'; now(`${DAY}T19:01:00Z`); result = await call();
ok(result.status === 'recorded_2pm' && !DB.tables.telegram_outbox[0].text.includes('2:00 PM light') && rowOf().risk_at_1400 == null, 'bars missing → the usual message, no light line, nothing stored yet');
dropBar = null; now(`${DAY}T19:03:00Z`); result = await call(); row = rowOf();
ok(result.light === 'light_saved' && row.light_1400_spx === 'red' && row.light_1400_source === 'live' && DB.tables.telegram_outbox.length === 1, 'the retry stores it (still "live"), and no second message is sent');

// the 2 PM run never happened: the 4:10 PM run stores it from the same 2:00 PM bars and marks it late (no message)
amp = 6; reset(); now(`${DAY}T21:10:00Z`); await call(); row = rowOf();
ok(row && row.light_1400_spx === 'red' && row.light_1400_source === 'late' && DB.tables.telegram_outbox.length === 0, 'a missed 2 PM run: stored at 4:10 PM, marked "late", nothing sent');

// one-off for past days: from the stored values, no Yahoo; locked rows and rows without a score are skipped
reset([
  { user_id: 'owner-test', d: '2026-09-14', risk_score: 88, risk_light: 'green', risk_reason: 'calm and steady', risk_expected_move: 22.8, spx_1400: 7500, spx_long: 7470, xsp_1400: 750, xsp_long: 745 },
  { user_id: 'owner-test', d: '2026-09-15', risk_score: 70, risk_light: 'yellow', risk_reason: 'x', risk_expected_move: 14.9, spx_1400: 7500, spx_long: 7470, xsp_1400: 750, xsp_long: 745, risk_at_1400: '2026-09-15T18:01:00Z', light_1400_spx: 'green', light_1400_xsp: 'green' },
  { user_id: 'owner-test', d: '2026-09-16', risk_score: null }]);
const before = JSON.stringify(DB.tables.xsp_spx_days[1]);
result = await call({ mode: 'light1400' }); const [a, locked, unscored] = DB.tables.xsp_spx_days;
ok(result.status === 'ok' && result.filled === 1 && a.light_1400_spx === 'red' && a.cushion_1400_spx_em === 1.3158 && a.light_1400_xsp === 'green' && a.cushion_1400_xsp_em === 2.193 && a.light_1400_source === 'backfill' && a.risk_at_1400,
  `past day filled from stored values: SPX ${a.cushion_1400_spx_em}× 🔴, XSP ${a.cushion_1400_xsp_em}× 🟢, source "${a.light_1400_source}"`);
ok(JSON.stringify(locked) === before && unscored.risk_at_1400 == null, 'a day that already has its light is not touched; a day without a score is skipped');
result = await call({ mode: 'light1400' });
ok(result.filled === 0, 'running it again fills nothing');

// ---- the migration (in-memory Postgres)
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261225_xsp_light_1400.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(migration), 'no key or project address written in the migration');
if (!found) console.log('PASS (SKIPPED: the migration checks need PGlite, which is not on this machine)');
else {
  const { PGlite } = await import(pathToFileURL(found).href);
  const db = new PGlite();
  await db.exec(`create role authenticated; create role anon;
    create table public.xsp_spx_days (user_id uuid not null, d date not null, spx_1400 numeric, risk_score integer, risk_light text, primary key (user_id, d));`);
  await db.exec(migration); await db.exec(migration);
  ok(true, 'migration applies on the table, and a second run is harmless');
  const U = '00000000-0000-0000-0000-000000000001';
  await db.query(`insert into xsp_spx_days (user_id, d, spx_1400) values ($1, '2026-12-08', 7500)`, [U]);
  const get = async () => (await db.query(`select * from xsp_spx_days where d = '2026-12-08'`)).rows[0];
  await db.query(`update xsp_spx_days set light_1400_spx = 'green', risk_light_1400 = 'green' where d = '2026-12-08'`);
  ok((await get()).light_1400_spx === 'green', 'before it is locked (risk_at_1400 empty) the columns can still be written');
  await db.query(`update xsp_spx_days set light_1400_spx = 'red', light_1400_xsp = 'green', risk_light_1400 = 'green', risk_score_1400 = 80, cushion_1400_spx_em = 0.9, light_1400_source = 'live', risk_at_1400 = '2026-12-08T19:01:00Z' where d = '2026-12-08'`);
  const stored = await get();
  await db.query(`update xsp_spx_days set light_1400_spx = 'green', light_1400_xsp = 'red', risk_light_1400 = 'orange', risk_score_1400 = 10, cushion_1400_spx_em = 5, cushion_1400_xsp_em = 5, reason_1400_spx = 'changed', light_1400_source = 'late', risk_at_1400 = '2026-12-08T22:00:00Z' where d = '2026-12-08'`);
  const after = await get();
  ok(LIGHT_COLUMNS.every(k => JSON.stringify(after[k]) === JSON.stringify(stored[k])) && after.light_1400_spx === 'red' && after.cushion_1400_spx_em == 0.9, 'once risk_at_1400 is set, an update cannot change any 2:00 PM column (not even from SQL)');
  await db.query(`update xsp_spx_days set spx_1400 = 7510, risk_light = 'orange' where d = '2026-12-08'`);
  const other = await get();
  ok(+other.spx_1400 === 7510 && other.risk_light === 'orange' && other.light_1400_spx === 'red', 'other columns (a typed strike, the existing light) still update normally');
  let rejected = false; try { await db.query(`insert into xsp_spx_days (user_id, d, light_1400_spx) values ($1, '2026-12-09', 'blue')`, [U]); } catch (_) { rejected = true; }
  ok(rejected, 'a light that is not green / yellow / orange / red is refused');
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
