// STEP 293: migration 20261250 (any stock with 1M+ shares today shows up, up or down) in an in-memory Postgres (PGlite). NOT applied to the real database. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const read = f => fs.readFileSync(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8');
const migration = read('20261250_volume_1m_any_direction.sql');
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|password|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_/i.test(migration), 'the migration has no address, key or secret');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
const center = read('20261231_alarm_center.sql');
const fn = name => center.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$fn\\$;`))[0];
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema cron; create function cron.schedule(n text, s text, c text) returns bigint language sql as $f$ select 1::bigint $f$;
  create table price_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, ext_price numeric, ext_change_pct numeric, market_state text, updated_at timestamptz, quote_date date);
  create table market_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, ext_price numeric, ext_change_pct numeric, market_state text, updated_at timestamptz);
  create table vol_accum (symbol text primary key, d date, today_vol bigint, pre_vol bigint, reg_vol bigint, post_vol bigint, prev_vol bigint, prev_date date, updated_at timestamptz default now());
  create table vol_accum_hist (symbol text not null, d date not null, at timestamptz not null default now(), today_vol bigint, pre_vol bigint, reg_vol bigint, post_vol bigint, primary key (symbol, d, at));
  create table intraday_px (symbol text not null, d date not null, at timestamptz not null, px numeric not null, day_low numeric, primary key (symbol, at));
  create table price_history (symbol text, trading_date date, low numeric, close numeric);
  create table tg_mute (symbol text primary key);
  create table alarm_events (id bigint generated always as identity primary key, user_id uuid not null, symbol text not null, fired_at timestamptz, text text not null, px numeric, say text, to_computer boolean);
  create table alarm_rules (type int, symbols text[], active boolean, to_telegram boolean, to_computer boolean, to_phone boolean);
  create table sp_compare (symbol text, list text);
  create table breakout_setups (symbol text, status text);
  create table fast_session (symbol text, d date, hi numeric, lo numeric);
  create table runner_alerts (symbol text, d date, at timestamptz);
  create table fast_alerts (symbol text, at timestamptz, kind text);
  create table phase_runners (symbol text, ig_d date);
  create table phase_cache (symbol text, line text);
  create table symbol_float (symbol text, float_shares numeric, shares_out numeric);
  create table fast_watch (symbol text);
  create function sp_size_tier_at(p_symbol text, p_px numeric, p_asof date default null) returns table(tier text) language sql as $f$ select case when p_symbol like 'BIGCAP%' then 'large' else 'small' end $f$;
  create function sp_quote_ok(p_symbol text, p_state text, p_price numeric, p_prev numeric, p_quote_date date) returns boolean language sql as $f$ select true $f$;
  create function public.sp_owner() returns uuid language sql as $f$ select '00000000-0000-0000-0000-000000000001'::uuid $f$;
  ${fn('alarm_fmt_vol')}
  ${fn('alarm_signed')}
`);
await db.exec(read('20261243_volume_feed.sql'));
await db.exec(read('20261248_pullback_watch_voice.sql'));
await db.exec(`create trigger vol_accum_log after insert or update on public.vol_accum for each row execute function public.vol_accum_log();`);
await db.exec(migration);
await db.exec(migration);   // twice: safe to run again
const q = async (sql, p) => (await db.query(sql, p)).rows;
const as = async (role, sql) => { await db.exec('set role ' + role); try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); } };
const todayD = (await q(`select (now() at time zone 'America/New_York')::date::text d`))[0].d;
const px = (sym, price, pct, volume, state = 'REGULAR', ahp = null) => db.query(`insert into price_live values ($1, $2, $3, $2, $4, $5, $6, $7, now(), null)`,
  [sym, price, pct, volume, state === 'PRE' ? price : null, state === 'PRE' ? pct : ahp, state]);
const vol = (sym, v, age = '0 seconds') => db.query(`insert into vol_accum (symbol, d, today_vol, reg_vol, updated_at) values ($1, $2::date, $3, $3, now() - $4::interval) on conflict (symbol) do update set today_vol = excluded.today_vol`, [sym, todayD, v, age]);
const reset = () => db.exec('delete from price_live; delete from market_live; delete from vol_accum; delete from vol_accum_hist; delete from pb_watch; delete from pb_surge; delete from alarm_events; delete from tg_mute');
const scan = async (mode = 'up', more = 'p_min_dollars => 0, p_min_shares => 1000000') => q(`select symbol, chg, vol, hv, vol_na from jr_live_scan(p_n => 1000, p_chg_mode => '${mode}', p_chg => 5, ${more})`);
const names = r => r.map(x => x.symbol).join();

// ── the scanner on "Up" ──
await reset();
await px('DROP3M', 2, -24, 3000000);
await px('DROP400K', 2, -24, 400000);
await px('UP12', 2, 12, 2000000);
await px('UP40', 2, 40, 1500000);
await px('FLAT9M', 2, 0, 9000000);
await px('SOFT2M', 2, 3, 2000000);
await px('EXACT', 2, -2, 1000000);
await px('BIGCAPX', 15, -3, 50000000);
await px('BIGCAP2', 25, -10, 5000000);
let r = await scan();
ok(names(r) === 'UP40,UP12,FLAT9M,DROP3M,SOFT2M,EXACT', `movers first by %, then high volume by shares (${names(r)})`);
ok(r.find(x => x.symbol === 'DROP3M').hv === true && Number(r.find(x => x.symbol === 'DROP3M').chg) === -24, 'a -24% stock with 3M shares is on "Up", marked high volume');
ok(!names(r).includes('DROP400K'), 'a -24% stock with 400K shares is not');
ok(r.find(x => x.symbol === 'UP12').hv === false, 'a +12% stock appears as before, unmarked');
ok(!names(r).includes('BIGCAPX') && !names(r).includes('BIGCAP2'), 'the size-tier rule still applies (large caps stay off)');
ok(names(await scan('up', 'p_min_dollars => 0, p_min_shares => 5000000')) === 'FLAT9M', 'the Shares filter still applies on top');
ok(names(await scan('down')) === 'DROP3M', `"Down" unchanged (${names(await scan('down'))})`);
ok(names(await scan('both')) === 'UP40,DROP3M,UP12' && (await scan('both')).every(x => !x.hv), '"Both" unchanged, nothing marked');
ok((await scan('any')).every(x => !x.hv), '"Any": nothing marked');
ok((await q(`select hv from jr_live_scan(p_n => 5, p_syms => array['DROP3M'])`))[0].hv === false, 'Scan tickers: not marked');
await db.exec(`update pb_settings set scan_vol_shares = 2500000 where id = 1`);
ok(names(await scan()) === 'UP40,UP12,FLAT9M,DROP3M', 'the limit is changed with one update');
await db.exec(`update pb_settings set scan_vol_shares = 1000000 where id = 1`);

// ── unknown volume is never a pass ──
await reset();
await px('PREQ', 2, -24, 3000000, 'PRE');            // the quote's 3M is YESTERDAY's
await px('PRENULL', 2, -24, 3000000, 'PRE'); await vol('PRENULL', null);
await px('PREOLD', 2, -24, 3000000, 'PRE'); await db.query(`insert into vol_accum (symbol, d, today_vol) values ('PREOLD', $1::date - 1, 5000000)`, [todayD]);
await px('CLOSEDQ', 2, -24, 3000000, 'CLOSED');
ok((await scan()).length === 0, 'pre-market or closed with no reading for today: not listed through the volume rule');
ok((await q('select * from vol_movers_list(48)')).length >= 0, 'movers list runs');
await reset();
await px('PREMEAS', 2, -24, 3000000, 'PRE'); await vol('PREMEAS', 1200000);
ok(names(await scan()) === 'PREMEAS', 'pre-market with a fresh reading of 1M+: listed (works by itself once a volume source returns)');

// ── what gets measured ──
const movers = async n => (await q(`select symbol from vol_movers_list(${n})`)).map(x => x.symbol);
await reset();
await px('FLATHV', 2, 1, 4000000);
await px('FLATLOW', 2, 1, 400000);
await px('FLATPRE', 2, 1, 4000000, 'PRE');
await px('FLATPRICEY', 50, 1, 4000000);
let m = await movers(48);
ok(m.join() === 'FLATHV', `a flat stock with 1M+ shares is measured; 400K, yesterday's pre-market number and a $50 stock are not (${m})`);
await reset();
for (let i = 0; i < 60; i++) await px('MOV' + String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26), 2, 30, 100000);
for (let i = 0; i < 30; i++) await px('FLT' + String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26), 2, 1, 2000000 + i);
await db.query(`insert into pb_watch (symbol, d, state, on_at, high) values ('WATCHD', $1::date, 'on', now(), 3)`, [todayD]);
m = await movers(48);
ok(m.length === 48 && m[0] === 'WATCHD' && m.filter(s => s.startsWith('FLT')).length === 12 && m.filter(s => s.startsWith('MOV')).length === 35,
  `a full run: the watched stock first, 12 places for flat high-volume stocks, 35 movers (${m.length}: ${m.filter(s => s.startsWith('FLT')).length} flat, ${m.filter(s => s.startsWith('MOV')).length} movers)`);
await db.exec(`update pb_settings set scan_vol_slots = 0 where id = 1`);
ok((await movers(48)).filter(s => s.startsWith('FLT')).length === 0, 'scan_vol_slots = 0: movers first, as before');
await db.exec(`update pb_settings set scan_vol_slots = 12 where id = 1`);
await db.exec(`delete from price_live where symbol like 'MOV%'`);
ok((await movers(48)).filter(s => s.startsWith('FLT')).length === 30, 'few movers: the flat ones fill the free places');
await reset();
await px('QUIET', 2, 1, 5000000); await vol('QUIET', 4990000, '10 minutes');
await px('BUSY', 2, 1, 3000000); await vol('BUSY', 1500000, '10 minutes');
ok((await movers(48)).join() === 'BUSY,QUIET', 'the stock that traded most since its last reading comes first');
ok(!!(await as('authenticated', 'select * from vol_movers_list(5)')).error && !!(await as('anon', 'select * from jr_live_scan(p_n => 1)')).error && !!(await as('authenticated', 'select * from jr_live_scan(p_n => 1)')).rows,
  'access as before: the movers list is server only, the scan needs a signed-in user');

// ── the volume-surge voice, for a falling stock ──
await reset();
const at = hm => `2026-12-17T${hm}:00-05:00`;
for (const [hm, v] of [['10:52', 2000000], ['11:00', 3200000]]) await db.query(`insert into vol_accum_hist (symbol, d, at, today_vol, pre_vol, post_vol, px, pct) values ('FALLER', '2026-12-17', $1, $2, 0, 0, 1.52, -24)`, [at(hm), v]);
const msg = (await q(`select public.pb_eval($1) r`, [at('11:00')]))[0].r.messages;
const ev = await q('select say from alarm_events');
ok(msg.length === 1 && /^FALLER volume surge: .*−24% vs yesterday/.test(msg[0]) && ev.length === 1 && ev[0].say === 'Watch FALLER — volume and price now.', `the surge voice fires for a falling stock trading 1M+ in 10 minutes (${JSON.stringify(msg)})`);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
