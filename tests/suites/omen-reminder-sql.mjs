// Migration 20261230 (not applied to the real database), run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const file = n => fs.readFileSync(new URL('../../supabase/migrations/' + n, import.meta.url), 'utf8');
const migration = file('20261230_omen_reminder.sql');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_/i.test(migration.replace(/'apikey', v_key/, '')), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
// the real helpers the reminder relies on: the trading-day check and the Telegram tier-square trigger (copied out of their own migrations)
const holidaySql = file('20261203_fifty_fifty.sql').match(/create or replace function public\.sp_is_trading_day[\s\S]*?\$\$;/)[0];
const tierSql = (() => { const s = file('20261214_next_day_outlook.sql'); const a = s.indexOf('create or replace function public.tg_tier'), b = s.indexOf('revoke all on function public.tg_tier'); return s.slice(a, b); })();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema net; create table net.calls (url text, headers jsonb, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $$ insert into net.calls values (url, headers, body); select 1::bigint $$;
  create schema cron; create table cron.job (jobid serial, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c); select 1::bigint $$;
  create function cron.unschedule(id bigint) returns boolean language sql as $$ delete from cron.job where jobid = id; select true $$;
  create function public.cron_headers() returns jsonb language sql as $$ select '{"x-cron-secret":"fake"}'::jsonb $$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $$;
  create table public.us_market_holidays (d date primary key, name text not null);
  create table public.omen_flow (id bigserial primary key, upload_date timestamptz not null default now(), trading_date date, symbol text, time_sort_key int);
  create table public.telegram_outbox (id bigserial primary key, text text, parse_mode text, sent_at timestamptz, status text);
  create table public.sp_compare (symbol text, list text);
  create table public.market_live (symbol text, price numeric);
  create table public.price_live (symbol text, price numeric);
  create table public.price_history (symbol text, trading_date date, close numeric);
  grant usage on schema public to anon, authenticated;`);
await db.exec(holidaySql);
await db.exec(tierSql);
await db.exec(migration);

const NY = 'America/New_York';
const WINTER = '2026-12-09', SUMMER = '2026-07-15';   // both Wednesdays
const check = async (day, hhmm) => (await db.query(`select public.omen_reminder_check(($1 || ' ' || $2)::timestamp at time zone '${NY}') as s`, [day, hhmm])).rows[0].s;
const upload = (day, hhmm) => db.query(`insert into omen_flow (upload_date, trading_date, symbol, time_sort_key) values (($1 || ' ' || $2)::timestamp at time zone '${NY}', $1::date, 'TST', 40000)`, [day, hhmm]);
const trade = (day, key, tradingDate = day) => db.query(`insert into omen_flow (upload_date, trading_date, symbol, time_sort_key) values (($1 || ' 03:00')::timestamp at time zone '${NY}', $2::date, 'TST', $3)`, [day, tradingDate, key]);
const reset = async () => { await db.exec(`truncate omen_flow, telegram_outbox, omen_reminder_state; truncate net.calls`); };
const outbox = async () => (await db.query(`select text, parse_mode from telegram_outbox order by id`)).rows;

for (const [season, day] of [['winter', WINTER], ['summer', SUMMER]]) {
  // ── NOON: 12:00 / 12:15 / 12:30 while there is no upload since 11:00 AM ──
  await reset();
  const got = [];
  for (const t of ['11:55', '12:00', '12:00', '12:05', '12:10', '12:15', '12:20', '12:30', '12:45', '13:00']) got.push(await check(day, t));
  ok(got.join() === ',noon1,,,,noon2,,noon3,,', `${season}: NOON sends at 12:00, 12:15, 12:30 and each only once (got ${got.join('|')})`);
  ok((await outbox()).length === 3 && (await outbox()).every(r => r.parse_mode === 'HTML'), `${season}: three messages in the outbox, HTML`);
  ok((await db.query(`select count(*)::int c from net.calls`)).rows[0].c === 3, `${season}: the sender is started once per message`);

  // an upload at/after 11:00 stops the reminder; one before 11:00 does not count
  await reset(); await upload(day, '10:59');
  ok(await check(day, '12:00') === 'noon1', `${season}: an upload at 10:59 AM does not count for NOON`);
  await reset(); await upload(day, '11:00');
  ok(await check(day, '12:00') === null && (await outbox()).length === 0, `${season}: an upload at 11:00 AM counts: nothing is sent`);
  await reset();
  ok(await check(day, '12:00') === 'noon1' && await check(day, '12:15') === 'noon2', `${season}: no upload: reminders 1 and 2 go out`);
  await upload(day, '12:20');
  ok(await check(day, '12:30') === null && (await outbox()).length === 2, `${season}: the upload arrives at 12:20: reminder 3 is skipped`);
  await reset();
  ok(await check(day, '12:09') === 'noon1', `${season}: one missed cron run is still caught (12:09 sends the 12:00 reminder)`);

  // ── 2 PM: 14:00 / 14:15 / 14:30 while there is no upload since 1:30 PM ──
  await reset(); await upload(day, '12:05');   // the noon upload is in, but it is older than 1:30 PM
  const two = []; for (const t of ['13:55', '14:00', '14:15', '14:30', '14:45']) two.push(await check(day, t));
  ok(two.join() === ',two1,two2,two3,', `${season}: 2 PM sends at 14:00, 14:15, 14:30 (got ${two.join('|')})`);
  await reset(); await upload(day, '13:29');
  ok(await check(day, '14:00') === 'two1', `${season}: an upload at 1:29 PM does not count for 2 PM`);
  await reset(); await upload(day, '13:30');
  ok(await check(day, '14:00') === null, `${season}: an upload at 1:30 PM counts for 2 PM: nothing is sent`);
  await reset(); await check(day, '14:00'); await upload(day, '14:10');
  ok(await check(day, '14:15') === null && await check(day, '14:30') === null && (await outbox()).length === 1, `${season}: upload at 2:10: reminders 2 and 3 are skipped`);

  // ── CLOSE: 16:20 only without a trade at 2:30 PM or later (time_sort_key >= 52200) ──
  await reset(); await trade(day, 50000);
  ok(await check(day, '16:19') === null && await check(day, '16:20') === 'close', `${season}: CLOSE sends at 4:20 PM when the latest trade is before 2:30 PM`);
  ok(await check(day, '16:25') === null, `${season}: CLOSE is sent once`);
  await reset(); await trade(day, 52199);
  ok(await check(day, '16:20') === 'close', `${season}: a trade at 52199 does not count`);
  await reset(); await trade(day, 52200);
  ok(await check(day, '16:20') === null, `${season}: a trade at 52200 (2:30 PM) counts: no reminder`);
  await reset(); await trade(day, 56000, '2026-01-05');   // a late trade of ANOTHER day
  ok(await check(day, '16:20') === 'close', `${season}: a late trade from another day does not count`);
}

// ── nothing on weekends and holidays ──
await reset();
ok(await check('2026-12-12', '12:00') === null && await check('2026-12-13', '14:00') === null && await check('2026-12-12', '16:20') === null, 'weekend (Sat / Sun): nothing is sent');
await db.query(`insert into us_market_holidays values ('2026-12-25', 'Christmas')`);
ok(await check('2026-12-25', '12:00') === null && await check('2026-12-25', '14:00') === null && await check('2026-12-25', '16:20') === null, 'holiday: nothing is sent');
ok((await outbox()).length === 0, 'weekend / holiday: the outbox stays empty');
ok(await check('2026-12-24', '12:00') === 'noon1', 'the trading day before the holiday still works');

// ── the cron job runs at the right UTC hours for both summer and winter ──
const cron = (await db.query(`select schedule, command from cron.job where jobname = 'omen-reminder'`)).rows;
ok(cron.length === 1 && cron[0].schedule === '*/5 16-21 * * 1-5' && cron[0].command === 'select public.omen_reminder_check()', 'cron: omen-reminder every 5 minutes, 16-21 UTC, Monday-Friday');
let allInside = true;
for (const day of [WINTER, SUMMER]) for (const t of ['12:00', '12:30', '14:00', '14:30', '16:20', '16:29']) {
  const hr = Number((await db.query(`select extract(hour from (($1 || ' ' || $2)::timestamp at time zone '${NY}') at time zone 'UTC') as h`, [day, t])).rows[0].h); if (hr < 16 || hr > 21) allInside = false;
}
ok(allInside, 'cron: every reminder time (12:00-4:29 PM New York) falls inside 16-21 UTC in both summer and winter');
await db.exec(migration);
ok((await db.query(`select count(*)::int c from cron.job where jobname = 'omen-reminder'`)).rows[0].c === 1, 'running the migration again keeps one cron job');

// ── message text ──
await reset(); await upload(WINTER, '09:05'); await trade(WINTER, 50280);   // 13:58 (the second row is uploaded at 3:00 AM, before 9:05)
await check(WINTER, '12:15');
let m = (await outbox())[0].text;
ok(m === `🚨🚨 <b>NEED OMEN CONTRACTS</b> 🚨🚨\n<b>UPLOAD THE OMEN FILE NOW — NOON UPLOAD</b>\nPower hour 3–4 PM needs today's flow.\nLast upload: 9:05 AM ET · trades up to 1:58 PM ET\n(reminder 2 of 3)`, `NOON text exactly: last upload 9:05 AM, latest trade 1:58 PM, reminder 2 of 3 (${JSON.stringify(m)})`);
await reset(); await upload(WINTER, '12:05'); await check(WINTER, '14:30');
m = (await outbox())[0].text;
ok(/NOW — 2 PM UPLOAD<\/b>\nPower hour 3–4 PM needs today's flow\.\nLast upload: 12:05 PM ET · trades up to 11:06 AM ET\n\(reminder 3 of 3\)$/.test(m), `2 PM text: title 2 PM, reminder 3 of 3, last upload 12:05 PM (${JSON.stringify(m)})`);   // the made-up upload row has time_sort_key 40000 = 11:06 AM
await reset();
await db.query(`truncate omen_flow`);
await db.query(`insert into omen_flow (upload_date, trading_date, symbol, time_sort_key) values ('2026-12-08 20:00+00', '2026-12-08', 'TST', 50000)`);   // an upload from yesterday
await check(WINTER, '16:20');
m = (await outbox())[0].text;
ok(m === `🚨🚨 <b>NEED OMEN CONTRACTS</b> 🚨🚨\n<b>UPLOAD THE OMEN FILE NOW — AFTER THE CLOSE UPLOAD</b>\nTomorrow's High call flow (9:30–10:00, MAG 7+ / Large caps) needs the 2:30–4:00 PM flow.\nLast upload: none today · trades up to none`, `CLOSE text exactly: no "reminder n of 3" line, "none today", "none" (${JSON.stringify(m)})`);

// ── the tier-square trigger adds no square (no ticker in the text) ──
await db.query(`insert into sp_compare values ('AAPL', 'mag7')`); await db.query(`insert into price_live values ('OMEN', 50), ('UPLOAD', 50), ('POWER', 50), ('LAST', 50), ('TOMORROW', 50)`);
await reset(); await check(WINTER, '12:00'); await check(WINTER, '14:00'); await check(WINTER, '16:20');
await db.query(`insert into telegram_outbox(text) values ('AAPL test line')`);
ok((await outbox())[3].text.includes('🟦'), 'control: the tier trigger really is active (a MAG 7+ ticker line gets 🟦)');
ok((await outbox()).slice(0, 3).length === 3 && (await outbox()).slice(0, 3).every(r => !/🟦|🟫/.test(r.text)), 'tier squares: none of the three messages gets a 🟦 / 🟫 (the real tier trigger is installed)');

// ── locked down ──
const q = async sql => (await db.query(sql)).rows[0].v;
ok(await q(`select relrowsecurity v from pg_class where relname = 'omen_reminder_state'`) === true, 'omen_reminder_state: row level security is on');
ok(await q(`select has_table_privilege('anon', 'public.omen_reminder_state', 'select') or has_table_privilege('authenticated', 'public.omen_reminder_state', 'select') or has_table_privilege('authenticated', 'public.omen_reminder_state', 'insert') v`) === false, 'omen_reminder_state: anon and authenticated have no access');
ok(await q(`select has_table_privilege('service_role', 'public.omen_reminder_state', 'select') v`) === true, 'omen_reminder_state: the service role keeps access');
ok(await q(`select has_function_privilege('anon', 'public.omen_reminder_check(timestamptz)', 'execute') or has_function_privilege('authenticated', 'public.omen_reminder_check(timestamptz)', 'execute') v`) === false, 'omen_reminder_check: not executable by anon / authenticated');
ok(await q(`select prosecdef v from pg_proc where proname = 'omen_reminder_check'`) === true && /search_path=public/.test(await q(`select array_to_string(proconfig, ',') v from pg_proc where proname = 'omen_reminder_check'`)), 'omen_reminder_check: SECURITY DEFINER with search_path public');
ok(await q(`select count(*) = 1 v from pg_constraint where conrelid = 'omen_reminder_state'::regclass and contype = 'p'`) === true, 'omen_reminder_state: has a primary key (d, slot)');
// the sender call: right address, key and cron header, from the existing trigger
const call = (await db.query(`select url, headers from net.calls order by 1 limit 1`)).rows[0];
ok(call && call.url === 'https://testproj.supabase.co/functions/v1/telegram-outbox' && call.headers.Authorization === 'Bearer fakekey-not-real' && call.headers['x-cron-secret'] === 'fake', 'the sender call uses the address, key and cron header read from the existing trigger');

console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
