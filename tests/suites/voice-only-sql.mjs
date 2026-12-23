// STEP 306: voice only for news and important spikes, bad-news alert (migrations 20261252 + 20261254, NOT applied to the real database), in an in-memory Postgres (PGlite).
// Made-up symbols, headlines and links only. The clock is fixed by putting a stand-in now() in front of the real one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const file = n => fs.readFileSync(new URL('../../supabase/migrations/' + n, import.meta.url), 'utf8');
const migration = file('20261252_news_in_alerts.sql'), m306 = file('20261254_voice_only_important.sql');
ok(!/https?:\/\/[a-z0-9-]+\.supabase|api_key|Bearer |eyJ|\bsb_|password|net\.http/i.test(m306), 'the migration has no project address, key or secret and calls no outside service');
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
  create table public.price_live (symbol text, price numeric);
  create table public.market_live (symbol text primary key, price numeric, change_pct numeric, market_state text, ext_price numeric, ext_change_pct numeric);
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
const send = async (symbol, text, extra = {}) => { await db.query(`insert into alarm_events (user_id, symbol, text, say, rule_id) values ($1, $2, $3, $3, $4)`, [OTHER, symbol, text, extra.rule ?? null]); return (await events()).at(-1); };

// ── 1. which kind speaks ─────────────────────────────────────────────────────────────────────────────────
await reset();
let e = await send('NONE', 'Watch NONE — volume and price now.');
ok(e.voice === false && e.kind === null, 'a pullback / surge "Watch X — volume and price now" with no news: silent');
e = await send('NONE', 'NONE on watch, volume surging — watch volume and price now.'); ok(e.voice === false, '"on watch, volume surging": silent');
e = await send('NONE', 'NONE breaking out of consolidation — watch volume and price now.'); ok(e.voice === false, 'breakout: silent');
e = await send('NONE', '🔔 ALARM NONE $2.10 · crossed above 2.00', { rule: 7 }); ok(e.voice === true && e.kind === 'rule', "the user's own rule (price level / % / volume): speaks");
e = await send('NONE', '🚨🚨 MAG 7+ FAST MOVE — NONE +1% IN 1 MIN 🚨🚨', { rule: 8 }); ok(e.voice === true && e.kind === 'rule', 'the MAG 7+ horn (a rule row): speaks');
e = await send('NONE', '🚀 NONE +35% after hours · $1.48 (close $1.10) · just showed up'); ok(e.voice === true && e.kind === 'first_sighting', 'first sighting (found by its words in one function): speaks');
await db.query(`insert into alarm_events (user_id, symbol, text, say, kind) values ($1, 'NONE', 'NONE spiking up 5 percent in one minute', 'x', 'large_spike')`, [OTHER]);
e = (await events()).at(-1); ok(e.voice === true && e.kind === 'large_spike', 'a large-cap spike row (kind from fast-scan): speaks');
// fresh news decides for everything else
await putNews('GOODN', [item('Good Corp Wins Contract', 'good', 30)]);
e = await send('GOODN', 'Watch GOODN — volume and price now.'); ok(e.voice === true, 'a surge alert on a stock with fresh GOOD news speaks');
await putNews('NEUT', [item('Neut Corp Holds Meeting', 'neutral', 30)]);
e = await send('NEUT', 'Watch NEUT — volume and price now.'); ok(e.voice === false, 'a surge alert with neutral news stays silent');
await putNews('OLDG', [item('Old Corp Wins Contract', 'good', 40 * 60)]);
e = await send('OLDG', 'Watch OLDG — volume and price now.'); ok(e.voice === false, 'good news older than the fresh window does not count');
await putNews('BADMOVER', [item('Badm Corp Prices Offering', 'bad', 30)]);
e = await send('BADMOVER', 'Watch BADMOVER — volume and price now.'); ok(e.voice === false, 'fresh BAD news on a stock that is not on his lists: silent');
await db.exec(`insert into fast_watch (symbol, reason) values ('BADMOVER', 'moved')`);
e = await send('BADMOVER', 'Watch BADMOVER — volume and price now.'); ok(e.voice === false, '... a mover on the fast list is still not "his list": silent');
await putNews('BADLIST', [item('Badl Corp Prices Offering', 'bad', 30)]);
await db.exec(`insert into user_watchlist values ('BADLIST')`);
e = await send('BADLIST', 'Watch BADLIST — volume and price now.'); ok(e.voice === true, 'fresh BAD news on a stock on his Watchlist: speaks');
await putNews('MAGX', [item('Magx Corp Cuts Guidance', 'bad', 30)]); await db.exec(`insert into sp_compare values ('MAGX', 'mag7')`);
e = await send('MAGX', 'MAGX on watch, volume surging'); ok(e.voice === true, 'fresh BAD news on a MAG 7+ stock: speaks');
await putNews('MIXD', [item('Mixd Corp Wins Contract', 'good', 40), item('Mixd Corp Prices Offering', 'bad', 20)]); await db.exec(`insert into user_watchlist values ('MIXD')`);
e = await send('MIXD', 'Watch MIXD — volume and price now.'); ok(e.voice === true, 'good then bad: the newer bad one counts, listed: speaks');
// ── 2. the switch ────────────────────────────────────────────────────────────────────────────────────────
await db.exec(`update pb_settings set voice_only_important = false`);
e = await send('NONE', 'Watch NONE — volume and price now.'); ok(e.voice === true, 'voice_only_important off: everything speaks again');
await db.exec(`update pb_settings set voice_only_important = true`);

// ── 3. the good-news alert (unchanged rules, now with a kind, always spoken) ────────────────────────────
await reset();
await db.query(`insert into user_watchlist values ('GN1')`); await db.query(`insert into market_live values ('GN1', 2.5, 12.34, 'REGULAR', null, null)`);
await putNews('GN1', [item('Gn1 Corp Wins Big Contract', 'good', 12)]);
let ev = await events();
ok(ev.length === 1 && ev[0].kind === 'good_news' && ev[0].voice === true && ev[0].user_id === OWNER, 'good news: one alert, kind good_news, speaks, written for the owner');
await putNews('GN1', [item('Gn1 Corp Signs Second Deal', 'good', 2), item('Gn1 Corp Wins Big Contract', 'good', 12)]);
ev = await events(); ok(ev.length === 2 && ev[1].voice === true, 'a second NEW good headline the same day speaks too (one per headline)');
await db.exec(`insert into fast_watch (symbol, reason) values ('MOVER1', 'moved')`); await putNews('MOVER1', [item('Mover Corp Wins Big Contract', 'good', 5)]);
ev = await events(); ok(ev.length === 3 && ev[2].symbol === 'MOVER1' && ev[2].voice === true, 'good news on a mover (fast list): alert, speaks');

// ── 4. the bad-news alert ───────────────────────────────────────────────────────────────────────────────
await reset();
await db.exec(`insert into sp_compare values ('MAGB', 'mag7'); insert into user_watchlist values ('LISTB'); insert into fast_watch (symbol, reason) values ('MOVB', 'moved'); insert into fast_watch (symbol, reason) values ('LISTB', 'moved');
  insert into market_live values ('MAGB', 410.5, -3.21, 'REGULAR', null, null)`);
await putNews('MAGB', [item('Magb Corp Cuts <b>Guidance</b> & Falls', 'bad', 12, { url: 'https://news.test/b' })]);
ev = await events(); let tg = await outbox();
ok(ev.length === 1 && tg.length === 1, `bad headline on a MAG 7+ stock → exactly one alert (events ${ev.length}, Telegram ${tg.length})`);
ok(ev[0].kind === 'bad_news' && ev[0].voice === true && ev[0].user_id === OWNER && ev[0].symbol === 'MAGB', 'bad news: kind bad_news, speaks, owner only');
ok(ev[0].say === 'MAGB bad news: Magb Corp Cuts Guidance Falls.' && ev[0].text.startsWith('MAGB bad news: Magb Corp Cuts &lt;b&gt;Guidance&lt;/b&gt; &amp; Falls.') && ev[0].text.includes('$410.5 · -3.2% vs yesterday'), `voice and banner words (${ev[0].say})`);
ok(tg[0].parse_mode === 'HTML' && tg[0].text.startsWith('🔴 <b>MAGB</b> bad news: <a href="https://news.test/b">Magb Corp Cuts &lt;b&gt;Guidance&lt;/b&gt; &amp; Falls</a> — Test Wire') && tg[0].text.includes('$410.5 · -3.2% vs yesterday'), 'Telegram: red line, escaped linked headline, source, price and %');
await putNews('MAGB', [item('Magb Corp Cuts <b>Guidance</b> & Falls', 'bad', 12, { url: 'https://news.test/b' })]);
await putNews('MAGB', [item('Magb Corp Cuts <b>Guidance</b> & Falls', 'bad', 6, { url: 'https://news.test/b' })]);
ok((await events()).length === 1 && (await outbox()).length === 1, 'the same headline again → no second alert');
await putNews('MAGB', [item('Magb Corp Faces Probe', 'bad', 1), item('Magb Corp Cuts <b>Guidance</b> & Falls', 'bad', 12)]);
ok((await events()).length === 2, 'a different new bad headline → one more alert');
await putNews('MOVB', [item('Movb Corp Prices Offering', 'bad', 5)]);
ok((await events()).length === 2, 'a bad headline on a mover that is not on his lists → no alert');
await putNews('LISTB', [item('Listb Corp Prices Offering', 'bad', 5)]);
ok((await events()).length === 3 && (await events())[2].symbol === 'LISTB', 'a bad headline on a Watchlist stock (also a mover) → alert');
await db.query(`insert into sp_user_watchlist values ($1, 'THEIRB')`, [OTHER]); await putNews('THEIRB', [item('Theirb Corp Prices Offering', 'bad', 5)]);
ok((await events()).length === 3, "another user's watchlist does not make an alert");
await db.exec(`insert into user_watchlist values ('FRESHG')`);
await putNews('FRESHG', [item('Freshg Corp Wins Contract', 'good', 5), item('Freshg Corp Prices Offering', 'bad', 20)]); const nb = (await events()).filter(x => x.kind === 'bad_news').length;
ok((await events()).filter(x => x.symbol === 'FRESHG').every(x => x.kind === 'good_news') && (await events()).filter(x => x.kind === 'bad_news').length === nb, 'a fresher GOOD headline: the good alert only, no bad one');
await db.exec(`insert into user_watchlist values ('NIGHTB')`); await clockTo('2026-12-09 22:00'); const nq = (await events()).length;
await putNews('NIGHTB', [item('Nightb Corp Prices Offering', 'bad', 30)]); ok((await events()).length === nq, 'after 8 PM: quiet, no alert');
await clockTo('2026-12-10 05:00'); await putNews('NIGHTB', [item('Nightb Corp Prices Offering', 'bad', 30 + 7 * 60)]); ok((await events()).length === nq + 1, 'the next morning (still fresh): the alert comes once');
await clockTo('2026-12-09 12:00');
await db.exec(`update pb_settings set news_bad_alert = false`); await db.exec(`insert into user_watchlist values ('OFFB')`); const n0 = (await events()).length;
await putNews('OFFB', [item('Offb Corp Prices Offering', 'bad', 5)]); ok((await events()).length === n0, 'news_bad_alert off → no bad-news alert');
await db.exec(`update pb_settings set news_bad_alert = true`);
// a bad-news alert text does not get a second news line, and the good-news alert is not affected by the bad switch
ok(!(await events()).some(x => /Bad news \(/.test(x.text)), 'the alert itself is not given a second "Bad news (…)" line');

// ── 5. who may run what ─────────────────────────────────────────────────────────────────────────────────
const fns = ['sp_news_listed(text, uuid, timestamptz)', 'sp_news_good_alert(text, timestamptz)', 'sp_news_bad_alert(text, timestamptz)', 'sp_news_bad_trg()', 'alarm_event_kind(text, bigint, text)', 'alarm_event_voice(text, text, uuid, timestamptz)', 'alarm_events_voice()'];
let leaks = [];
for (const f of fns) for (const role of ['anon', 'authenticated']) if ((await db.query(`select has_function_privilege('${role}', 'public.${f}', 'execute') p`)).rows[0].p) leaks.push(role + ':' + f);
ok(leaks.length === 0, `no signed-in user or visitor can run any new function (${leaks.join(', ') || 'none'})`);
ok((await db.query(`select count(*)::int c from pg_trigger where tgname in ('alarm_events_voice', 'sp_news_bad') and not tgisinternal`)).rows[0].c === 2, 'the two new triggers exist');
ok((await events()).every(x => x.user_id === OWNER), 'every alert written by the alert functions belongs to the owner');
// a failing decision never silences an alert
await db.exec(`alter table pb_settings rename to pb_settings_gone`); e = await send('NONE', 'Watch NONE — volume and price now.');
ok(e.voice === true, 'if the decision cannot be made the alert speaks (as before)'); await db.exec(`alter table pb_settings_gone rename to pb_settings`);
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
