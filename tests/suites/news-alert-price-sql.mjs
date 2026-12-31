// STEP 333: the news alerts print the CURRENT price (migration 20261261, NOT applied to the real database), in an in-memory Postgres (PGlite).
// Made-up symbols, headlines and links only. The clock is fixed by putting a stand-in now() in front of the real one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const file = n => fs.readFileSync(new URL('../../supabase/migrations/' + n, import.meta.url), 'utf8');
const migration = file('20261252_news_in_alerts.sql'), m306 = file('20261254_voice_only_important.sql'), m333 = file('20261261_news_alert_price.sql');
ok(!/https?:\/\/[a-z0-9-]+\.supabase|api_key|Bearer |eyJ|\bsb_|password|net\.http/i.test(m333), 'the migration has no project address, key or secret and calls no outside service');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();

// the real trading-day helper and ticker-word reader, copied out of their own migrations
const holidaySql = file('20261203_fifty_fifty.sql').match(/create or replace function public\.sp_is_trading_day[\s\S]*?\$\$;/)[0];
const lineSymSql = file('20261216_etf_names.sql').match(/create or replace function public\.tg_line_symbol[\s\S]*?\$fn\$;/)[0];
const OWNER = '00000000-0000-0000-0000-0000000000aa', OTHER = '00000000-0000-0000-0000-0000000000bb';
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema t; create table t.clock (at timestamptz);
  create function t.now() returns timestamptz language sql stable as $f$ select at from t.clock $f$;
  set search_path = t, public, pg_catalog;
  create table public.us_market_holidays (d date primary key, name text not null);
  create function public.sp_owner() returns uuid language sql as $f$ select '${OWNER}'::uuid $f$;
  create table public.pb_settings (id int primary key default 1, day_start time not null default '04:00', day_end time not null default '20:00');
  insert into public.pb_settings (id) values (1);
  create table public.sp_news (symbol text primary key, verdict text, n_articles int, n_good int, n_bad int, items jsonb, checked_at timestamptz);
  create table public.alarm_events (id bigint generated always as identity primary key, rule_id bigint, user_id uuid not null, symbol text not null, fired_at timestamptz not null default now(),
    text text not null, px numeric, say text, horn boolean not null default false, to_computer boolean not null default true, seen_at timestamptz);
  create table public.telegram_outbox (id bigserial primary key, text text, created_at timestamptz default now(), sent_at timestamptz, status text, reply_markup jsonb, parse_mode text);
  create table public.market_symbols (symbol text primary key, name text);
  create table public.price_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, market_state text, ext_price numeric, ext_change_pct numeric, updated_at timestamptz);
  create table public.price_history (symbol text, trading_date date, close numeric);
  create table public.market_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, market_state text, ext_price numeric, ext_change_pct numeric, updated_at timestamptz);
  create table public.user_watchlist (symbol text);
  create table public.sp_user_watchlist (user_id uuid, symbol text);
  create table public.jr_watch (user_id uuid, symbol text, d date);
  create table public.single_pattern (symbol text);
  create table public.sp_compare (symbol text, list text);
  create table public.pb_watch (symbol text primary key, state text);
  create table public.fast_watch (symbol text primary key, reason text);
  create table public.jr_trades (id bigserial primary key, user_id uuid, symbol text, d date, exit numeric, deleted_at timestamptz);
  create table public.sp_live_state (key text, hits int);
  create function public.jr_live_scan(p_n int, p_chg_mode text, p_chg numeric, p_min_dollars numeric, p_min_shares numeric)
    returns table(symbol text, chg numeric) language sql stable as $f$ select null::text, null::numeric where false $f$;
  grant usage on schema public to anon, authenticated;
`);
await db.exec(holidaySql);
await db.exec(lineSymSql);
await db.exec(`insert into t.clock values ('2026-12-09 12:00 America/New_York')`);   // a Wednesday
const frozen = m => m.replace(/set search_path = public/g, 'set search_path = t, public, pg_catalog').replace("set search_path to 'public'", 'set search_path to t, public, pg_catalog');
await db.exec(frozen(migration)); await db.exec(frozen(m306));
// the old behaviour first (before the new migration), for the "otherwise identical" check
const BEFORE = {};


const NOW = () => db.query(`select at from t.clock`).then(r => new Date(r.rows[0].at));
const clockTo = async ny => { await db.exec(`update t.clock set at = '${ny} America/New_York'`); CLOCKMS = (await NOW()).getTime(); };
let CLOCKMS = (await NOW()).getTime();
const item = (h, tag, minAgo, extra = {}) => ({ h, tag, t: new Date(CLOCKMS - minAgo * 60000).toISOString(), src: 'Test Wire', url: 'https://news.test/a', ...extra });
const putNews = async (sym, items, checkedMinAgo = 3) => {
  const good = items.filter(i => i.tag === 'good').length, bad = items.filter(i => i.tag === 'bad').length;
  await db.query(`insert into sp_news values ($1, 'check', $2, $3, $4, $5::jsonb, t.now() - ($6 || ' minutes')::interval)
    on conflict (symbol) do update set n_articles = excluded.n_articles, n_good = excluded.n_good, n_bad = excluded.n_bad, items = excluded.items, checked_at = excluded.checked_at`, [sym, items.length, good, bad, JSON.stringify(items), String(checkedMinAgo)]);
};
const events = async () => (await db.query(`select user_id, symbol, text, say, kind, voice from alarm_events order by id`)).rows;
const outbox = async () => (await db.query(`select text, parse_mode from telegram_outbox order by id`)).rows;
const reset = async () => { await db.exec(`truncate telegram_outbox, alarm_events, sp_news_want, sp_news_seen, sp_news, user_watchlist, sp_user_watchlist, jr_watch, single_pattern, sp_compare, pb_watch, fast_watch, jr_trades, market_live, market_symbols;
  update pb_settings set news_in_alerts = true, news_good_alert = true, news_bad_alert = true, voice_only_important = true, day_start = '04:00', day_end = '20:00'`); };
// quote helpers: [price, change %, session, ext price, ext change %, minutes old]
const put = async (table, sym, [px, pct, state, ext, extPct, age, prev = null]) => db.query(`insert into ${table} (symbol, price, change_pct, prev_close, market_state, ext_price, ext_change_pct, updated_at)
  values ($1, $2, $3, $6, $4, $7, $8, t.now() - ($5 || ' minutes')::interval) on conflict (symbol) do update set price = excluded.price, change_pct = excluded.change_pct, prev_close = excluded.prev_close,
  market_state = excluded.market_state, ext_price = excluded.ext_price, ext_change_pct = excluded.ext_change_pct, updated_at = excluded.updated_at`, [sym, px, pct, state, String(age), prev, ext, extPct]);
const wipe = async () => { await reset(); await db.exec(`truncate price_live, price_history`); };
// one good (or bad) headline on a watched stock; returns the one alert it makes
const fire = async (sym, tag = 'good') => { await db.query(`insert into user_watchlist values ($1) on conflict do nothing`, [sym]);
  await putNews(sym, [item(`${sym} Corp Wins Big Contract`, tag, 8, { url: 'https://news.test/x' })]);
  return { ev: await events(), tg: await outbox(), px: (await db.query(`select px from alarm_events order by id`)).rows.map(r => r.px === null ? null : Number(r.px)) }; };

// ── 0. the old behaviour, kept for the "otherwise identical" check ─────────────────────────────────────
await wipe(); await put('market_live', 'SAMEG', [410.5, -3.21, 'REGULAR', null, null, 2]);
BEFORE.good = await fire('SAMEG', 'good');
await wipe(); await put('market_live', 'SAMEB', [410.5, -3.21, 'REGULAR', null, null, 2]);
BEFORE.bad = await fire('SAMEB', 'bad');
await wipe(); await put('market_live', 'STALEOLD', [87.685, -1.3778, 'REGULAR', null, null, 60 * 24 * 38]); await put('price_live', 'STALEOLD', [153.37, 2.0154, 'REGULAR', null, null, 2]);
BEFORE.stale = await fire('STALEOLD', 'good');
ok(BEFORE.stale.ev[0].text.includes('$87.69 · -1.4% vs yesterday'), 'before the fix: the stale market_live row printed "$87.69 · -1.4% vs yesterday" (the reported bug)');

await db.exec(frozen(m333));

// ── 1. the fix ───────────────────────────────────────────────────────────────────────────────────────
await wipe(); await put('market_live', 'STALEFIX', [87.685, -1.3778, 'REGULAR', null, null, 60 * 24 * 38]); await put('price_live', 'STALEFIX', [153.37, 2.0154, 'REGULAR', null, null, 2]);
let r = await fire('STALEFIX');
ok(r.ev.length === 1 && r.ev[0].text.endsWith('\n$153.37 · +2% vs yesterday\'s close'), `stale market_live + fresh price_live: the fresh price and % (${JSON.stringify(r.ev[0]?.text)})`);
ok(r.tg[0].text.endsWith('\n$153.37 · +2% vs yesterday\'s close') && r.px[0] === 153.37, 'the Telegram message and the alert price column say the same');

await wipe(); await put('market_live', 'BOTHSTALE', [50, 1, 'REGULAR', null, null, 40]); await put('price_live', 'BOTHSTALE', [51, 2, 'REGULAR', null, null, 31]);
r = await fire('BOTHSTALE');
ok(r.ev.length === 1 && r.ev[0].text.endsWith('.\nprice not available') && !/\$\d/.test(r.ev[0].text), `both older than 30 minutes: "price not available", no number (${JSON.stringify(r.ev[0]?.text)})`);
ok(r.tg[0].text.endsWith('\nprice not available') && r.px[0] === null, 'Telegram says "price not available" too and the price column is empty');
await wipe(); r = await fire('NOQUOTE'); ok(r.ev[0].text.endsWith('\nprice not available'), 'no quote row at all: "price not available"');
await wipe(); await put('price_live', 'EDGE', [20, 1, 'REGULAR', null, null, 29]); r = await fire('EDGE'); ok(r.ev[0].text.includes('$20 · +1%'), '29 minutes old still counts as current');

await wipe(); await clockTo('2026-12-09 06:00');
await put('price_live', 'PRE1', [153.37, 2.0154, 'PRE', 153.72, 0.2282, 1]);
r = await fire('PRE1'); ok(r.ev[0].text.endsWith('\n$153.72 · +0.2% vs yesterday\'s close') && r.px[0] === 153.72, `pre-market: the pre-market price and ext % (${JSON.stringify(r.ev[0]?.text)})`);
await wipe(); await clockTo('2026-12-09 17:00');
await put('price_live', 'POST1', [150, 0.5, 'POST', 150.1, -1.9, 1]);
r = await fire('POST1', 'bad'); ok(r.ev[0].kind === 'bad_news' && r.ev[0].text.endsWith('\n$150.1 · -1.9% vs yesterday\'s close'), `after hours: the after-hours price (${JSON.stringify(r.ev[0]?.text)})`);
await clockTo('2026-12-09 12:00');
await wipe(); await put('price_live', 'REG1', [410.5, -3.21, 'REGULAR', 999, 9, 1]); r = await fire('REG1');
ok(r.ev[0].text.endsWith('\n$410.5 · -3.2% vs yesterday\'s close'), 'regular hours: the live price and a minus sign (the ext price is ignored)');
await wipe(); await put('price_live', 'UP1', [2.5, 12.34, 'REGULAR', null, null, 1]); r = await fire('UP1'); ok(r.ev[0].text.endsWith('\n$2.5 · +12.3% vs yesterday\'s close'), 'up: plus sign');
await wipe(); await put('price_live', 'PEN1', [0.8123, 0, 'REGULAR', null, null, 1]); r = await fire('PEN1'); ok(r.ev[0].text.endsWith('\n$0.8123 · +0% vs yesterday\'s close'), 'a sub-dollar price keeps 4 decimals; zero move is +0%');
await wipe(); await put('market_live', 'NEWEST', [10, 1, 'REGULAR', null, null, 3]); await put('price_live', 'NEWEST', [11, 2, 'REGULAR', null, null, 20]);
r = await fire('NEWEST'); ok(r.ev[0].text.includes('$10 · +1%'), 'the newest of the two rows wins, price and % from the same row');
await wipe(); await put('price_live', 'NOPCT', [100, null, 'REGULAR', null, null, 1]);
await db.exec(`insert into price_history values ('NOPCT', '2026-12-08', 80), ('NOPCT', '2026-12-04', 70), ('NOPCT', '2026-12-09', 95)`);
r = await fire('NOPCT'); ok(r.ev[0].text.endsWith('\n$100 · +25% vs yesterday\'s close'), 'no % on the row: computed against yesterday\'s regular close in price_history (today\'s row ignored)');
await wipe(); await put('price_live', 'NOBASE', [100, null, 'REGULAR', null, null, 1]); r = await fire('NOBASE'); ok(r.ev[0].text.endsWith('\n$100'), 'no % and no previous close anywhere: the price alone, no made-up %');

// ── 2. the rest of the alert is exactly as before ──────────────────────────────────────────────────────
const norm = t => t.replace("vs yesterday's close", 'vs yesterday');
await wipe(); await put('market_live', 'SAMEG', [410.5, -3.21, 'REGULAR', null, null, 2]); const aG = await fire('SAMEG', 'good');
await wipe(); await put('market_live', 'SAMEB', [410.5, -3.21, 'REGULAR', null, null, 2]); const aB = await fire('SAMEB', 'bad');
for (const [k, a] of [['good', aG], ['bad', aB]]) {
  const b = BEFORE[k];
  ok(b.ev.length === 1 && a.ev.length === 1 && norm(a.ev[0].text) === b.ev[0].text && a.ev[0].say === b.ev[0].say && a.ev[0].kind === b.ev[0].kind && a.ev[0].voice === b.ev[0].voice && a.ev[0].user_id === b.ev[0].user_id,
    `${k} news: text, say, kind, voice and owner are the same as before (apart from "yesterday's close")`);
  ok(a.tg.length === 1 && norm(a.tg[0].text) === b.tg[0].text && a.tg[0].parse_mode === 'HTML' && a.px[0] === b.px[0], `${k} news: the Telegram message, its format and the price column are the same as before`);
}
await wipe(); await put('price_live', 'ONCE1', [5, 1, 'REGULAR', null, null, 1]); await fire('ONCE1'); await putNews('ONCE1', [item('ONCE1 Corp Wins Big Contract', 'good', 8, { url: 'https://news.test/x' })]);
ok((await events()).length === 1, 'the same headline still only alerts once');
await db.exec(`update pb_settings set news_good_alert = false`); const n0 = (await events()).length; await put('price_live', 'OFF1', [5, 1, 'REGULAR', null, null, 1]); await fire('OFF1');
ok((await events()).length === n0, 'the news_good_alert switch still turns the alert off'); await db.exec(`update pb_settings set news_good_alert = true`);

// ── 3. who may run what ──────────────────────────────────────────────────────────────────────────────
const leaks = [];
for (const f of ['sp_quote_now(text, timestamptz)', 'sp_news_good_alert(text, timestamptz)', 'sp_news_bad_alert(text, timestamptz)'])
  for (const role of ['anon', 'authenticated']) if ((await db.query(`select has_function_privilege('${role}', 'public.${f}', 'execute') p`)).rows[0].p) leaks.push(role + ':' + f);
ok(leaks.length === 0, `no signed-in user or visitor can run the helper or the alert functions (${leaks.join(', ') || 'none'})`);
ok((await db.query(`select has_function_privilege('service_role', 'public.sp_quote_now(text, timestamptz)', 'execute') p`)).rows[0].p, 'the server role can run the helper');
ok((await db.query(`select prosecdef, proconfig::text c from pg_proc where proname = 'sp_quote_now'`)).rows.every(x => x.prosecdef && /search_path=/.test(x.c)), 'the helper is security definer with a fixed search_path');
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
