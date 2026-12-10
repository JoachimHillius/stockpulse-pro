// STEP 179: the MAG 7+ breadth alert. Runs the real migration SQL in an in-memory Postgres with made-up rows and a fixed clock.
// The in-memory Postgres (PGlite) is not a project dependency: it is used from tests/node_modules or the npm cache when present.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const sql = fs.readFileSync(new URL('../../supabase/migrations/20261217_mag7_breadth.sql', import.meta.url), 'utf8');
const code = sql.replace(/--.*$/gm, '');
ok(/'mag7-breadth', '2-59\/5 8-21 \* \* 1-5'/.test(code), 'cron: every 5 minutes, UTC hours covering 4 AM – 4 PM New York in winter and summer');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(sql), 'no key or project address written in the migration');
ok(!/'(TSLA|NVDA|SNDK)'/.test(code), 'no typed copy of the stock list: it reads sp_compare "mag7"');

const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find((f) => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL behaviour checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }

const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create schema net; create schema cron;
  create table net.calls (url text);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as 'insert into net.calls values (url); select 1::bigint';
  create function cron.schedule(text, text, text) returns bigint language sql as 'select 1::bigint';
  create table price_live (symbol text primary key, change_pct numeric, ext_change_pct numeric, market_state text, quote_date date, updated_at timestamptz);
  create table sp_compare (symbol text, list text);
  create table nextday_etf (symbol text, long_etf text, inverse_etf text, updated_at timestamptz default now());
  create table telegram_outbox (id serial, text text);
  create table us_market_holidays (d date);
  insert into us_market_holidays values ('2026-12-25');
  create function sp_is_trading_day(p_d date) returns boolean language sql as 'select extract(dow from p_d) between 1 and 5 and not exists (select 1 from us_market_holidays h where h.d = p_d)';
  create function trigger_price_sync_batch() returns void language plpgsql as $f$ begin perform 'https://testproject.supabase.co/functions/v1/x', 'Bearer not-a-real-key'; end $f$;
`);
await db.exec(sql);

const MAG = ['TSLA', 'NVDA', 'AAPL', 'AMZN', 'MSFT', 'GOOGL', 'META', 'AMD', 'MU', 'TSM', 'AVGO', 'SNDK', 'SPCX', 'ANT'];
for (const s of MAG) await db.query('insert into sp_compare values ($1, $2)', [s, 'mag7']);
await db.exec("insert into nextday_etf(symbol, long_etf, inverse_etf) values ('MU','MUU','MUD'), ('AMD','AMUU','AMDD'), ('SNDK','SNXX',null), ('NVDA','NVDU','NVDD')");
const MOVES = { SNDK: 3.3, MU: 2.8, AMD: 2.7 };
// `down` stocks fall (SNDK, MU, AMD hardest), the others rise; QQQ moves `qqq` %
const quotes = async (when, down, qqq, { pre = false, age = 1, quoteDate } = {}) => {
  await db.exec('delete from price_live');
  const order = ['SNDK', 'MU', 'AMD', ...MAG.filter((s) => !MOVES[s])], day = when.slice(0, 10);
  for (const [i, symbol] of [...order, 'QQQ'].entries()) {
    const pct = symbol === 'QQQ' ? qqq : (i < down ? -1 : 1) * (MOVES[symbol] || 0.5 + i / 100);
    await db.query('insert into price_live values ($1,$2,$3,$4,$5,$6::timestamptz - make_interval(mins => $7))',
      [symbol, pre ? 5 : pct, pre ? pct : null, pre ? 'PRE' : 'REGULAR', quoteDate || (pre ? '2026-12-08' : day), when, age]);
  }
};
const alert = async (when) => (await db.query('select public.mag7_breadth_alert($1::timestamptz) r', [when])).rows[0].r;
const sent = async () => (await db.query('select text from telegram_outbox order by id')).rows.map((r) => r.text);
const reset = () => db.exec('delete from telegram_outbox; delete from mag7_breadth_state; delete from net.calls');
const NOON = '2026-12-09T17:00:00Z', LATER = '2026-12-09T17:05:00Z';

await quotes(NOON, 9, -0.8);
const first = await alert(NOON), messages = await sent();
ok(first === 'drop' && messages.length === 1 && messages[0] === '📉 MAG 7+ BROAD DROP — 9 of 14 down · QQQ −0.8%\nWeakest: SNDK −3.3% → none · MU −2.8% → MUD · AMD −2.7% → AMDD\nIndex: PSQ 1x / SQQQ 3x', `9 down + QQQ −0.8% → one 📉 (${messages[0]?.split('\n').join(' / ')})`);
ok((await db.query('select url from net.calls')).rows.map((r) => r.url).join() === 'https://testproject.supabase.co/functions/v1/telegram-outbox', 'the outbox is flushed once');
await quotes(LATER, 11, -1.4);
ok(await alert(LATER) === null && (await sent()).length === 1, 'second check the same day → no repeat');
await quotes('2026-12-09T18:00:00Z', 4, 0.9);
const rally = await alert('2026-12-09T18:00:00Z'), after = await sent();
ok(rally === 'rally' && after.length === 2 && /^📈 MAG 7\+ BROAD RALLY — 10 of 14 up · QQQ \+0\.9%\nStrongest: .* → .*\nIndex: QQQ \/ TQQQ 3x$/.test(after[1]), `rally after the drop is allowed (${after[1]?.split('\n').join(' / ')})`);
await quotes('2026-12-09T19:00:00Z', 9, -0.8);
ok(await alert('2026-12-09T19:00:00Z') === 'drop', 'after the rally a new drop is allowed again');
await quotes('2026-12-10T17:00:00Z', 9, -0.8);
ok(await alert('2026-12-10T17:00:00Z') === 'drop', 'next day: a drop is sent again');

for (const [down, qqq, why] of [[8, -0.8, '8 down'], [9, -0.74, 'QQQ only −0.74%'], [9, 0.9, '9 down but QQQ up'], [5, 0.74, '9 up but QQQ only +0.74%']]) {
  await reset(); await quotes(NOON, down, qqq);
  ok(await alert(NOON) === null && !(await sent()).length, `${why} → none`);
}
await reset(); await quotes(NOON, 9, -0.75);
ok(await alert(NOON) === 'drop', 'QQQ exactly −0.75% counts');

for (const [when, why, options] of [['2026-12-09T08:57:00Z', '3:57 AM', { pre: true }], ['2026-12-09T21:07:00Z', '4:07 PM', {}], ['2026-12-12T17:00:00Z', 'Saturday', {}], ['2026-12-25T17:00:00Z', 'Christmas', {}]]) {
  await reset(); await quotes(when, 11, -1.5, options);
  ok(await alert(when) === null && !(await sent()).length, `${why} → none`);
}
for (const [when, label] of [['2026-12-09T09:02:00Z', 'winter 4:02 AM'], ['2027-07-07T08:02:00Z', 'summer 4:02 AM']]) {
  await reset(); await quotes(when, 11, -1.1, { pre: true });
  ok(await alert(when) === 'drop' && /^📉 MAG 7\+ BROAD DROP — 11 of 14 down · QQQ −1\.1% \(premarket\)\n/.test((await sent())[0]), `${label}: premarket %, marked "(premarket)"`);
}
await reset(); await quotes(NOON, 11, -1.5, { age: 16 });
ok(await alert(NOON) === null, 'quotes older than 15 minutes → none');
await reset(); await quotes(NOON, 11, -1.5, { quoteDate: '2026-12-08' });
ok(await alert(NOON) === null, 'after 9:30, yesterday\'s day % is never used');
const rights = (await db.query("select has_function_privilege('anon', 'public.mag7_breadth_alert(timestamptz)', 'execute') a, has_function_privilege('authenticated', 'public.mag7_breadth_alert(timestamptz)', 'execute') b")).rows[0];
ok(!rights.a && !rights.b, 'visitors and signed-in users cannot trigger the alert');
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
