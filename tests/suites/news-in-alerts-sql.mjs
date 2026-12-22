// STEP 300: news in the voice alarms and Telegram (migration 20261252, NOT applied to the real database), in an in-memory Postgres (PGlite).
// Made-up symbols, headlines and links only. The clock is fixed by putting a stand-in now() in front of the real one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const file = n => fs.readFileSync(new URL('../../supabase/migrations/' + n, import.meta.url), 'utf8');
const migration = file('20261252_news_in_alerts.sql');
ok(!/https?:\/\/[a-z0-9-]+\.supabase|api_key|Bearer |eyJ|\bsb_|password/i.test(migration), 'the migration has no project address, key or secret');
ok(!/net\.http|functions\/v1/i.test(migration), 'the migration calls no outside service and no edge function');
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
await db.exec(migration.replace(/set search_path = public/g, 'set search_path = t, public, pg_catalog').replace("set search_path to 'public'", 'set search_path to t, public, pg_catalog'));

const NOW = () => db.query(`select at from t.clock`).then(r => new Date(r.rows[0].at));
const setClock = ny => db.exec(`update t.clock set at = '${ny} America/New_York'`);
const item = (h, tag, minAgo, extra = {}, now = CLOCKMS) => ({ h, tag, t: new Date(now - minAgo * 60000).toISOString(), src: 'Test Wire', url: 'https://news.test/a', ...extra });
let CLOCKMS = (await NOW()).getTime();
const clockTo = async ny => { await setClock(ny); CLOCKMS = (await NOW()).getTime(); };
const putNews = async (sym, items, checkedMinAgo = 3, verdict = 'check') => {
  const good = items.filter(i => i.tag === 'good').length, bad = items.filter(i => i.tag === 'bad').length;
  await db.query(`insert into sp_news values ($1, $2, $3, $4, $5, $6::jsonb, t.now() - ($7 || ' minutes')::interval)
    on conflict (symbol) do update set verdict = excluded.verdict, n_articles = excluded.n_articles, n_good = excluded.n_good, n_bad = excluded.n_bad, items = excluded.items, checked_at = excluded.checked_at`,
    [sym, verdict, items.length, good, bad, JSON.stringify(items), String(checkedMinAgo)]);
};
const line = async (sym) => (await db.query(`select * from public.sp_news_line($1)`, [sym])).rows[0] || null;
const outbox = async () => (await db.query(`select text, parse_mode from telegram_outbox order by id`)).rows;
const events = async () => (await db.query(`select user_id, symbol, text, say, px from alarm_events order by id`)).rows;
const reset = async () => { await db.exec(`truncate telegram_outbox, alarm_events, sp_news_want, sp_news_seen, sp_news, user_watchlist, sp_user_watchlist, jr_watch, single_pattern, sp_compare, pb_watch, fast_watch, jr_trades, market_live, market_symbols;
  update pb_settings set news_in_alerts = true, news_good_alert = true, day_start = '04:00', day_end = '20:00'`); };
const sendTg = async (text, html = false) => { await db.query(`insert into telegram_outbox (text, parse_mode) values ($1, $2)`, [text, html ? 'HTML' : null]); return (await outbox()).at(-1).text; };
const sendEv = async (sym, text, say) => { await db.query(`insert into alarm_events (user_id, symbol, text, say) values ($1, $2, $3, $4)`, [OTHER, sym, text, say]); return (await events()).at(-1); };

// ── 1. the helper: which headline counts ───────────────────────────────────
await reset();
await putNews('GOODA', [item('Alpha Corp Shares Rise After Deal', 'good', 125)]);
let l = await line('GOODA');
ok(l && l.kind === 'good' && l.headline === 'Alpha Corp Shares Rise After Deal' && l.age_text === '2h ago' && l.src === 'Test Wire' && l.url === 'https://news.test/a', `fresh good headline → kind good, "2h ago" (${l && l.kind} ${l && l.age_text})`);
await putNews('BADN', [item('Beta Corp Prices Public Offering', 'bad', 35), item('Beta Corp Wins Contract', 'good', 90)]);
l = await line('BADN'); ok(l && l.kind === 'bad' && l.age_text === '35m ago', 'bad newer than good → bad wins');
await putNews('GOODN', [item('Gamma Corp Wins Contract', 'good', 20), item('Gamma Corp Prices Offering', 'bad', 200)]);
l = await line('GOODN'); ok(l && l.kind === 'good' && l.headline === 'Gamma Corp Wins Contract', 'good newer than an older bad → good');
await putNews('TIEKIND', [item('Delta good', 'good', 30), item('Delta bad', 'bad', 30)]);
l = await line('TIEKIND'); ok(l && l.kind === 'bad', 'same minute: bad wins');
await putNews('NEUT', [item('Epsilon Corp Announces Meeting', 'neutral', 70)]);
l = await line('NEUT'); ok(l && l.kind === 'news' && l.age_text === '1h ago', 'only neutral → "news"');
await putNews('OLDN', [item('Zeta Corp Wins Award', 'good', 30 * 60)]);
ok(await line('OLDN') === null, 'a headline 30 hours old (Wednesday noon) → nothing');
await putNews('PLUGLIKE', [item('Eta Corp Stock Guide', 'neutral', 2 * 24 * 60)], 3, 'good');
ok(await line('PLUGLIKE') === null, 'verdict "good" but the only item is neutral and 2 days old → nothing');
ok(await line('NOSUCH') === null, 'a stock news-check never saw → nothing');
await putNews('MIXED', [item('Old good', 'good', 40 * 60), item('Fresh neutral', 'neutral', 50)]);
l = await line('MIXED'); ok(l && l.kind === 'news' && l.headline === 'Fresh neutral', 'an old good item does not count; the fresh neutral one does');
// Monday morning still sees Friday evening
await clockTo('2026-12-14 09:00');
await putNews('FRIEVE', [item('Theta Friday evening', 'good', 63 * 60)]);            // Friday 18:00
await putNews('FRIAFT', [item('Iota Friday afternoon', 'good', 66 * 60)]);           // Friday 15:00, before the 4 PM close
l = await line('FRIEVE'); ok(l && l.kind === 'good', 'Monday 9:00: Friday 6 PM news is still fresh');
ok(await line('FRIAFT') === null, 'Monday 9:00: Friday 3 PM news (before the close, over 24 h) is not');
await clockTo('2026-12-09 12:00');

// ── 2. the lines on the alert ───────────────────────────────────────────────
await reset();
await putNews('SRFM', [item('Surf Air Mobility Shares Rise After Flexjet Software Deal', 'good', 125, { src: 'Wire One' })]);
const watchText = 'SRFM on watch, volume surging — watch volume and price now.';
let txt = await sendTg(watchText, false);
ok(txt === watchText + '\n🟢 Good news (2h ago): Surf Air Mobility Shares Rise After Flexjet Software Deal — Wire One · https://news.test/a', `plain Telegram text: line added, link after it (${txt.split('\n')[1]})`);
txt = await sendTg(watchText, true);
ok(txt.split('\n')[1] === '🟢 Good news (2h ago): <a href="https://news.test/a">Surf Air Mobility Shares Rise After Flexjet Software Deal</a> — Wire One', 'HTML Telegram text: the headline is the link');
let ev = await sendEv('SRFM', watchText, watchText);
ok(ev.say === watchText.replace(/now\.$/, 'now.') + ' Good news: Surf Air Mobility Shares Rise After Flexjet Software Deal.', `voice: sentence after the alert words (${ev.say})`);
ok(ev.text.split('\n')[1] === txt.split('\n')[1], 'banner text carries the same line as Telegram');
await putNews('USAR', [item('Usar Corp Warns Of Default Risk', 'bad', 35, { url: null })]);
txt = await sendTg('🔔 <b>ALARM USAR $2.10</b> · ⬆️ crossed above 2.00', true);
ok(/\n🔴 Bad news \(35m ago\): Usar Corp Warns Of Default Risk — Test Wire$/.test(txt), 'bad news line (no link when the item has none); "ALARM USAR" finds the stock behind the word ALARM');
ev = await sendEv('USAR', 'USAR on watch', 'USAR on watch');
ok(/Bad news: Usar Corp Warns Of Default Risk\.$/.test(ev.say) && / on watch\. Bad news/.test(ev.say), 'voice says "Bad news: …" after a full stop of its own');
await putNews('OMSW', [item('Omsw Corp Holds Annual Meeting', 'neutral', 70)]);
txt = await sendTg('OMSW volume surge: 1.2M shares in 10 minutes'); ev = await sendEv('OMSW', 'OMSW volume surge', 'OMSW volume surge');
ok(/\n📰 News \(1h ago\): Omsw Corp Holds Annual Meeting — Test Wire/.test(txt) && /\. There is news\.$/.test(ev.say), 'only neutral → "📰 News" and "There is news."');
txt = await sendTg('🟨 NOFRESH back near the previous close'); ev = await sendEv('NOFRESH', 'NOFRESH x', 'NOFRESH x');
ok(txt === '🟨 NOFRESH back near the previous close' && ev.say === 'NOFRESH x' && ev.text === 'NOFRESH x', 'no fresh news → text and voice unchanged');
// the other writers' first words
for (const [text, want] of [['🔥🔥 RUNNER 📈 SRFM new intraday high $5.20', 'SRFM'], ['📐 SRFM — A-B-C-D setup forming', 'SRFM'], ['🚨 SRFM hit your STOP $3.87\nnow 3.80', 'SRFM'],
  ['📈 SRFM new pre-market high $1.10', 'SRFM'], ['🌅 PRE 4:05 — 🟢 SRFM ↑ next 3–5 days', 'SRFM']]) {
  const got = await sendTg(text); ok(got.includes('Good news (2h ago)'), `finds the stock in "${text.split('\n')[0].slice(0, 40)}" (${want})`);
}
await db.query(`insert into market_symbols values ('USAR', 'x'), ('SRFM', 'x')`);
txt = await sendTg('SRFM and USAR both moved today'); ok(txt === 'SRFM and USAR both moved today', 'two different stocks in the text → not sure → nothing added');
txt = await sendTg('🟣 SINGLE PATTERN LARGE · 🌅 PRE\nSRFM  ·  3.1'); ok(!txt.includes('news'), 'a Single Pattern list is a list → nothing added');
const sent = await db.query(`insert into telegram_outbox (text, status) values ('SRFM logged', 'sent') returning text`);
ok(sent.rows[0].text === 'SRFM logged', 'a row already marked sent (a log, not a message to send) is left alone');
// a headline with < > & and a link
await putNews('ESCT', [item('Nova <b>Corp</b> & Co beats > estimates see https://evil.test/x?a=1&b=2 now "wow" it’s big', 'good', 10, { src: 'A&B <News>', url: 'https://news.test/p?a=1&b="2"' })]);
txt = await sendTg('ESCT on watch', true);
ok(txt.split('\n')[1] === '🟢 Good news (10m ago): <a href="https://news.test/p?a=1&amp;b=&quot;2&quot;">Nova &lt;b&gt;Corp&lt;/b&gt; &amp; Co beats &gt; estimates see https://evil.test/x?a=1&amp;b=2 now &quot;wow&quot; it’s big</a> — A&amp;B &lt;News&gt;', `Telegram: < > & " escaped in the headline, link and source (${txt.split('\n')[1]})`);
ev = await sendEv('ESCT', 'ESCT on watch', 'ESCT on watch');
ok(ev.say === 'ESCT on watch. Good news: Nova Corp Co beats estimates see now wow it\'s big.', `voice: no tags, link or symbols (${ev.say})`);
await putNews('LONGH', [item('One two three four five six seven eight nine ten eleven twelve thirteen fourteen', 'good', 10)]);
ev = await sendEv('LONGH', 'LONGH x', 'LONGH x'); ok(/Good news: One two three four five six seven eight nine ten eleven twelve\.$/.test(ev.say), 'voice cut to 12 words');
await putNews('UNSF', [item('Odd link', 'good', 10, { url: 'javascript:alert(1)' })]);
txt = await sendTg('UNSF on watch', true); ok(txt.split('\n')[1] === '🟢 Good news (10m ago): Odd link — Test Wire', 'a link that is not http(s) is not linked');
// a stale stock is queued; a fresh one is not
await reset();
await putNews('STLA', [item('Stale Corp Wins', 'good', 90)], 120); await putNews('FRSH', [item('Fresh Corp Wins', 'good', 90)], 5);
await sendTg('STLA on watch'); await sendTg('FRSH on watch'); await sendTg('NEVR on watch');
await db.query(`insert into market_symbols values ('NEVR', 'x')`); await sendTg('NEVR on watch');
let want = (await db.query(`select symbol from sp_news_want order by symbol`)).rows.map(r => r.symbol).join();
ok(want === 'NEVR,STLA', `a stock news-check has not looked at for 30+ minutes is queued at alert time; a fresh one is not (${want})`);
const q = (await db.query(`select symbol from public.sp_news_queue(50)`)).rows.map(r => r.symbol).join();
ok(q === 'NEVR,STLA', `news-check's next run takes them (${q})`);
await putNews('STLA', [], 0);
ok(!(await db.query(`select symbol from public.sp_news_queue(50)`)).rows.some(r => r.symbol === 'STLA'), 'checked again → no longer queued');
// switch off
await reset();
await putNews('SRFM', [item('Surf Air Mobility Shares Rise', 'good', 125)]);
await db.exec(`update pb_settings set news_in_alerts = false`);
txt = await sendTg('SRFM on watch'); ev = await sendEv('SRFM', 'SRFM on watch', 'SRFM on watch');
ok(txt === 'SRFM on watch' && ev.say === 'SRFM on watch' && ev.text === 'SRFM on watch', 'news_in_alerts off → no line, no sentence');
ok((await db.query(`select count(*)::int c from sp_news_want`)).rows[0].c === 0, '… and nothing is queued');
await db.exec(`update pb_settings set news_in_alerts = true`);
txt = await sendTg('SRFM on watch'); ok(txt.includes('Good news'), 'switched on again → the line is back');

// ── 3. the good-news alert ───────────────────────────────────────────────────
const good = async (sym) => (await db.query(`select public.sp_news_good_alert($1) n`, [sym])).rows[0].n;
await reset();
await db.query(`insert into user_watchlist values ('WATCHED')`);
await db.query(`insert into market_live values ('WATCHED', 2.5, 12.34, 'REGULAR', null, null)`);
// the news-check write is an upsert: the trigger on sp_news does the work
await putNews('WATCHED', [item('Watched Corp Wins Big Contract', 'good', 12, { url: 'https://news.test/w' })]);
ev = await events(); let tg = await outbox();
ok(ev.length === 1 && tg.length === 1, `new good headline on a watched stock → exactly one alert (events ${ev.length}, Telegram ${tg.length})`);
ok(ev[0].user_id === OWNER && ev[0].symbol === 'WATCHED', 'the voice / banner row is written for the owner only');
ok(ev[0].say === 'WATCHED good news: Watched Corp Wins Big Contract.' && ev[0].text.startsWith('WATCHED good news: Watched Corp Wins Big Contract.') && ev[0].text.includes('$2.5 · +12.3% vs yesterday'), `voice and banner words (${ev[0].say})`);
ok(tg[0].parse_mode === 'HTML' && tg[0].text.startsWith('🟢 <b>WATCHED</b> good news: <a href="https://news.test/w">Watched Corp Wins Big Contract</a> — Test Wire') && tg[0].text.includes('$2.5 · +12.3% vs yesterday'), 'Telegram: headline linked, price and % vs yesterday');
ok(!/📰|Good news \(|Bad news \(/.test(tg[0].text) && tg[0].text.split('\n').length === 2, 'the alert itself does not get a second news line added');
await putNews('WATCHED', [item('Watched Corp Wins Big Contract', 'good', 12, { url: 'https://news.test/w' })]);   // news-check saves it again
await putNews('WATCHED', [item('Watched Corp Wins Big Contract', 'good', 7, { url: 'https://news.test/w' })]);
ok((await events()).length === 1 && (await outbox()).length === 1, 'the same headline saved again → no second alert');
await putNews('WATCHED', [item('Watched Corp Signs Second Deal', 'good', 2), item('Watched Corp Wins Big Contract', 'good', 12)]);
ok((await events()).length === 2, 'a different new good headline → one more alert');
await putNews('NOTWATCHED', [item('Nobody Corp Wins Big Contract', 'good', 5)]);
ok((await events()).length === 2 && (await outbox()).length === 2, 'a stock that is not watched → no alert');
await db.query(`insert into sp_user_watchlist values ($1, 'THEIRS')`, [OTHER]);
await putNews('THEIRS', [item('Theirs Corp Wins Big Contract', 'good', 5)]);
ok((await events()).length === 2, "another user's own watchlist does not make an alert");
await db.query(`insert into jr_watch values ($1, 'THEIRJR', '2026-12-09')`, [OTHER]); await db.query(`insert into jr_trades (user_id, symbol, d) values ($1, 'THEIRTR', '2026-12-08')`, [OTHER]);
await putNews('THEIRJR', [item('Theirjr Corp Wins Big Contract', 'good', 5)]); await putNews('THEIRTR', [item('Theirtr Corp Wins Big Contract', 'good', 5)]);
ok((await events()).length === 2, "another user's daily list and open trade do not make an alert");
// every other list that counts
const lists = [['SPLIST', `insert into single_pattern values ('SPLIST')`], ['PBLIST', `insert into pb_watch values ('PBLIST', 'on')`], ['FASTLIST', `insert into fast_watch values ('FASTLIST', 'mover')`],
  ['CMPLIST', `insert into sp_compare values ('CMPLIST', 'mag7')`], ['MYWL', `insert into sp_user_watchlist values ('${OWNER}', 'MYWL')`], ['MYDAY', `insert into jr_watch values ('${OWNER}', 'MYDAY', '2026-12-09')`],
  ['MYPOS', `insert into jr_trades (user_id, symbol, d) values ('${OWNER}', 'MYPOS', '2026-12-08')`]];
for (const [sym, sql] of lists) { const before = (await events()).length; await db.exec(sql); await putNews(sym, [item(sym + ' Corp Wins Big Contract', 'good', 5)]); ok((await events()).length === before + 1, `${sym}: on a list that counts → alert`); }
const beforeClosed = (await events()).length;
await db.exec(`insert into jr_trades (user_id, symbol, d, exit) values ('${OWNER}', 'MYCLOSED', '2026-12-08', 3.2)`); await putNews('MYCLOSED', [item('Myclosed Corp Wins Big Contract', 'good', 5)]);
ok((await events()).length === beforeClosed, 'a closed trade is not a watched stock');
// a fresher bad headline: no good-news alert
await db.query(`insert into user_watchlist values ('MIXEDW')`); const b4 = (await events()).length;
await putNews('MIXEDW', [item('Mixedw Corp Wins Big Contract', 'good', 30), item('Mixedw Corp Prices Offering', 'bad', 10)]);
ok((await events()).length === b4, 'a fresher bad headline wins → no good-news alert');
// an old good headline is not new news
await db.query(`insert into user_watchlist values ('OLDW')`); const b5 = (await events()).length;
await putNews('OLDW', [item('Oldw Corp Wins Big Contract', 'good', 30 * 60)]); ok((await events()).length === b5, 'a headline older than the fresh window → no alert');
// switch off
await db.exec(`update pb_settings set news_good_alert = false`); await db.query(`insert into user_watchlist values ('OFFW')`); const b6 = (await events()).length, o6 = (await outbox()).length;
await putNews('OFFW', [item('Offw Corp Wins Big Contract', 'good', 5)]);
ok((await events()).length === b6 && (await outbox()).length === o6, 'news_good_alert off → no good-news alert');
await db.exec(`update pb_settings set news_good_alert = true`);
await putNews('OFFW', [item('Offw Corp Wins Big Contract', 'good', 5)]);
ok((await events()).length === b6 + 1, 'switched on again → the headline that came while it was off is still new, and alerts once');
// quiet hours: nothing at night, the alert comes when the day starts, once
await db.query(`insert into user_watchlist values ('NIGHTW')`); const b7 = (await events()).length;
await clockTo('2026-12-09 22:00'); await putNews('NIGHTW', [item('Nightw Corp Wins Big Contract', 'good', 30)]);
ok((await events()).length === b7, 'after 8 PM → quiet, no alert');
await clockTo('2026-12-10 05:00'); await putNews('NIGHTW', [item('Nightw Corp Wins Big Contract', 'good', 30 + 7 * 60, {}, CLOCKMS)]);
ok((await events()).length === b7 + 1, 'the next morning (still fresh) → the alert comes once');
await putNews('NIGHTW', [item('Nightw Corp Wins Big Contract', 'good', 30 + 7 * 60)]);
ok((await events()).length === b7 + 1, '… and not again');
await clockTo('2026-12-12 10:00'); await db.query(`insert into user_watchlist values ('WKEND')`); const b8 = (await events()).length;
await putNews('WKEND', [item('Wkend Corp Wins Big Contract', 'good', 30)]); ok((await events()).length === b8, 'Saturday → quiet, no alert');
await clockTo('2026-12-09 12:00');
// turning it on does not fire for what is already there
const m2 = migration.slice(migration.indexOf('insert into public.sp_news_seen'), migration.indexOf('-- ── helpers'));
ok(/e->>'tag' = 'good'/.test(m2) && /on conflict do nothing/.test(m2), 'the migration marks the headlines already stored as seen, so applying it does not alert for old news');

// ── 4. only the database may call any of it ─────────────────────────────────
const fns = ['sp_news_esc(text)', 'sp_news_cutoff(timestamptz)', 'sp_news_line(text, timestamptz)', 'sp_news_want_check(text, timestamptz)', 'sp_news_tg(text, timestamptz, boolean)', 'sp_news_voice(text, int)',
  'sp_news_say(text, timestamptz)', 'sp_news_text_symbol(text)', 'tg_outbox_news()', 'alarm_events_news()', 'sp_news_watched(text, uuid, timestamptz)', 'sp_news_good_alert(text, timestamptz)', 'sp_news_good_trg()', 'sp_news_queue(integer)'];
let leaks = [];
for (const f of fns) for (const role of ['anon', 'authenticated']) if ((await db.query(`select has_function_privilege('${role}', 'public.${f}', 'execute') p`)).rows[0].p) leaks.push(role + ':' + f);
ok(leaks.length === 0, `no function can be run by a signed-in user or a visitor (${leaks.join(', ') || 'none'})`);
leaks = [];
for (const tb of ['sp_news_want', 'sp_news_seen']) for (const role of ['anon', 'authenticated']) for (const pr of ['select', 'insert', 'update', 'delete']) if ((await db.query(`select has_table_privilege('${role}', 'public.${tb}', '${pr}') p`)).rows[0].p) leaks.push(role + ':' + tb + ':' + pr);
ok(leaks.length === 0, `the two new tables can be read and changed by the database only (${leaks.join(', ') || 'none'})`);
ok((await db.query(`select relrowsecurity r from pg_class where relname in ('sp_news_want', 'sp_news_seen')`)).rows.every(r => r.r), 'row security is on for both');
ok((await db.query(`select count(*)::int c from alarm_events where user_id <> $1 and text like '% good news: %'`, [OWNER])).rows[0].c === 0, 'every good-news alert row belongs to the owner');
const nuke = await db.query(`select count(*)::int c from pg_trigger where tgname in ('tg_outbox_news', 'alarm_events_news', 'sp_news_good') and not tgisinternal`);
ok(nuke.rows[0].c === 3, 'the three triggers exist');
// a failing news lookup never holds an alert back
await db.exec(`alter table sp_news rename to sp_news_gone`);
txt = await sendTg('SRFM on watch'); ev = await sendEv('SRFM', 'SRFM on watch', 'SRFM on watch');
ok(txt === 'SRFM on watch' && ev.text === 'SRFM on watch', 'if the news lookup fails, the alert still goes out unchanged');
await db.exec(`alter table sp_news_gone rename to sp_news`);

console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
