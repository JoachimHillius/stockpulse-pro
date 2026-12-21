// Live scan + spike alerts: the real migration run in an in-memory Postgres, made-up stocks, fixed clock.
// The in-memory Postgres (PGlite) is not a project dependency: it is used from tests/node_modules or the npm cache when present.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261219_scan_movers.sql', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(migration), 'no key or project address written in the migration');
ok(/const JR_LIVE_N = 500;/.test(app) && /const JR_LIVE_N_SMALL = 1000;/.test(app) && (app.match(/p_n: JR_LIVE_N\b/g) || []).length === 2 && app.includes('p_n: JR_LIVE_N_SMALL'), 'the page asks for every match in all three filtered Live lists (small, large, ETFs) (no 20-row cap)');

const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find((f) => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL behaviour checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }

const fixed = (sql) => sql.replaceAll('now()', 'test.now()');
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create schema test;
  create function test.now() returns timestamptz language sql stable as $f$ select current_setting('test.now')::timestamptz $f$;
  create table price_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, market_state text, ext_price numeric, ext_change_pct numeric, updated_at timestamptz, quote_date date);
  create table market_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, avg_vol10 bigint, market_state text, ext_price numeric, ext_change_pct numeric, updated_at timestamptz);
  create table price_history (symbol text, trading_date date, close numeric, volume bigint);
  create table vol_accum (symbol text, d date, today_vol bigint, pre_vol bigint, prev_vol bigint, updated_at timestamptz);
  create table fast_session (symbol text, d date, hi numeric, lo numeric);
  create table runner_alerts (symbol text, d date);
  create table fast_alerts (symbol text, at timestamptz, kind text);
  create table phase_runners (symbol text, ig_d date);
  create table symbol_float (symbol text, float_shares numeric, shares_out numeric);
  create table phase_cache (symbol text, line text);
  create table sp_compare (symbol text, list text);
  create table mag_steps (symbol text, step numeric);
  create table meter_state (symbol text, d date, kind text, level int);
  create table spike_alerts (symbol text, alert_date date, kind text, price numeric, change_pct numeric, volume bigint, vol_x numeric, primary key (symbol, alert_date, kind));
  create table spike_prev (symbol text primary key, px numeric, live_updated_at timestamptz);
  create table telegram_outbox (text text);
  create table tg_mute (symbol text);
  create function sp_vol_frac(timestamptz) returns numeric language sql as $f$ select 1::numeric $f$;
  create function sp_avgvol20(text) returns numeric language sql as $f$ select 1000000::numeric $f$;
  create function sp_meter_odds(text, int, numeric) returns int language sql as $f$ select 50 $f$;
`);
// stand-in for the live spike function: the same quote-reading lines and rules, without sending anything
await db.exec(fixed(`
create function public.check_spike_alerts() returns integer language plpgsql security definer as $function$
declare v_today date := (now() at time zone 'America/New_York')::date; v_n int; v_j int;
begin
  drop table if exists _q;
  create temp table _q as
    select p.symbol,
      case when p.market_state in ('PRE','POST','POSTPOST') and p.ext_price is not null then p.ext_price else p.price end px,
      case when p.market_state in ('PRE','POST','POSTPOST') and p.ext_change_pct is not null then p.ext_change_pct else p.change_pct end pct,
      p.volume, p.market_state, p.updated_at
    from price_live p
    where p.updated_at > now() - interval '15 minutes'
      and not exists (select 1 from tg_mute mu where mu.symbol = p.symbol);
  insert into telegram_outbox select 'WATCH ' || symbol from _q q where pct >= 30 and px >= 0.10 and px * volume >= 250000
    and not exists (select 1 from spike_alerts a where a.symbol = q.symbol and a.alert_date = v_today);
  get diagnostics v_n = row_count;
  insert into spike_alerts(symbol, alert_date, kind) select symbol, v_today, 'first' from _q where pct >= 30 on conflict do nothing;
  insert into telegram_outbox select 'JUMP ' || q.symbol from _q q join spike_prev s using (symbol)
    where q.updated_at - s.live_updated_at between interval '3 minutes' and interval '8 minutes' and q.px >= s.px * 1.10;
  get diagnostics v_j = row_count;
  insert into spike_prev select symbol, px, updated_at from _q where px is not null
    on conflict (symbol) do update set px = excluded.px, live_updated_at = excluded.live_updated_at;
  return v_n + v_j;
end $function$;`));

const at = (iso) => db.exec(`set test.now = '${iso}'`);
const wipe = () => db.exec('truncate price_live, market_live, price_history, vol_accum, spike_alerts, spike_prev, telegram_outbox');
const quote = (symbol, o) => {
  const q = { price: 2, change_pct: 0, prev_close: 2, volume: 5e6, market_state: 'POST', ext_price: null, ext_change_pct: null, quote_date: '2026-12-09', ...o };
  return db.query(`insert into price_live values ($1,$2,$3,$4,$5,$6,$7,$8, test.now() - interval '1 minute', $9)
    on conflict (symbol) do update set price=$2, change_pct=$3, prev_close=$4, volume=$5, market_state=$6, ext_price=$7, ext_change_pct=$8, updated_at=test.now() - interval '1 minute', quote_date=$9`,
  [symbol, q.price, q.change_pct, q.prev_close, q.volume, q.market_state, q.ext_price, q.ext_change_pct, q.quote_date]);
};
const hist = (symbol, d, close) => db.query('insert into price_history values ($1,$2,$3,1000000)', [symbol, d, close]);
const scan = async (args = "p_n => 500, p_min_px => 0.10, p_max_px => 10, p_chg_mode => 'both', p_chg => 10, p_min_dollars => 1000000") =>
  (await db.query(`select symbol, chg::float, ah::float from jr_live_scan(${args})`)).rows;
const sent = async () => (await db.query('select text from telegram_outbox order by text')).rows.map((r) => r.text);

// ---- before the migration: the false 4:02 alert exists in the stand-in ----
await at('2026-12-10T09:02:00Z');   // 4:02 AM New York
const yesterdayMover = { price: 7.92, change_pct: 146.7, prev_close: 3.21, volume: 43315400, market_state: 'PRE' };
await quote('NOTRADE', yesterdayMover);
await db.query('select check_spike_alerts()');
ok((await sent()).join() === 'WATCH NOTRADE', 'old rule: pre-market with no pre-market price alerted yesterday\'s move');

await db.exec(fixed(migration));
await db.exec(fixed(migration));
ok(true, 'migration applies, and a second run is harmless');

// ---- evening, 7:49 PM New York ----
await wipe(); await db.exec('delete from price_live');
await at('2026-12-10T00:49:00Z');
await quote('BIGUP', { price: 7.92, change_pct: 146.7, prev_close: 3.21, volume: 43315400, ext_price: 8.09, ext_change_pct: 2.1 }); await hist('BIGUP', '2026-12-08', 3.21);
await quote('SUBTWO', { price: 1.14, change_pct: 105.4, prev_close: 0.555, volume: 79137212, ext_price: 1.09, ext_change_pct: -4 }); await hist('SUBTWO', '2026-12-08', 0.555);
for (let i = 0; i < 150; i++) await quote('F' + String(i).padStart(3, '0'), { change_pct: 11 + (i % 20), ext_price: 2, ext_change_pct: 0 });
await quote('AHONLY', { change_pct: 1, ext_price: 2.4, ext_change_pct: 20 });
await quote('BADPREV', { price: 2, change_pct: 18081.8, prev_close: 0.011, ext_price: 2, ext_change_pct: 0 }); await hist('BADPREV', '2026-12-08', 2);
await quote('OLDQUOTE', { price: 1.93, change_pct: 2240.2, prev_close: 0.0823, quote_date: '2026-11-27', ext_price: 1.93, ext_change_pct: 0 }); await hist('OLDQUOTE', '2026-12-08', 1.55);
await db.exec(`insert into market_live values ('BADMKT', 1.93, 2240.2, 0.0823, 5000000, null, 'POST', 1.93, 0, test.now())`); await hist('BADMKT', '2026-12-08', 1.55);
await quote('RSPLIT', { price: 2.5, change_pct: 25, prev_close: 2, ext_price: 2.5, ext_change_pct: 0 }); await hist('RSPLIT', '2026-12-08', 0.1);
let rows = await scan(), names = rows.map((r) => r.symbol);
ok(names[0] === 'BIGUP' && rows[0].chg === 146.7 && rows[0].ah === 2.1, '+147% day with $343M traded is listed first, Change = the day, after-hours beside it');
ok(names[1] === 'SUBTWO' && rows[1].chg === 105.4, '+105% stock under $2 with $90M traded is listed');
ok(rows.length === 154, `every match is listed, no hidden cap (${rows.length} of 154)`);
ok(names.includes('AHONLY') && names.includes('RSPLIT'), 'an after-hours-only mover and a reverse split stay in');
ok(!names.includes('BADPREV') && !names.includes('BADMKT'), 'a clearly wrong previous close is left out (both quote tables)');
ok(!names.includes('OLDQUOTE'), 'a quote from an earlier day is left out');
ok((await scan("p_n => 2, p_max_px => 10, p_chg_mode => 'both', p_chg => 10")).map((r) => r.symbol).join() === 'BIGUP,SUBTWO', 'if a cap bites, the biggest % movers stay');

// ---- 4:02 / 4:07 AM ----
await wipe(); await db.exec('delete from price_live');
await at('2026-12-10T09:02:00Z');
await quote('NOTRADE', yesterdayMover);
await quote('PREUP', { price: 2, change_pct: 1, market_state: 'PRE', ext_price: 3, ext_change_pct: 50 });
await quote('STALEPRE', { price: 1.93, change_pct: 2240.2, prev_close: 0.0823, market_state: 'PRE', quote_date: '2026-11-27', ext_price: 2.9, ext_change_pct: 50 });
await db.exec(`insert into vol_accum values ('PREUP', '2026-12-10', 900000, 900000, 100000, test.now())`);
await db.query('select check_spike_alerts()');
ok((await sent()).join() === 'WATCH PREUP', 'PRE with no pre-market price → no spike alert; a real pre-market move still alerts');
ok((await scan()).map((r) => r.symbol).join() === 'PREUP', 'pre-market list: only stocks with a pre-market trade today');
await db.exec('truncate telegram_outbox');
await at('2026-12-10T09:07:00Z');
await quote('NOTRADE', { ...yesterdayMover, ext_price: 7.46, ext_change_pct: -5.8 });
await db.query('select check_spike_alerts()');
ok(!(await sent()).length, 'first pre-market trade below yesterday\'s close → no "in 5 min" jump and no alert');

// ---- large caps ----
await wipe(); await db.exec('delete from price_live');
await quote('BIGPRE', { price: 100, change_pct: 8, prev_close: 92, market_state: 'PRE' });
await quote('BIGEXT', { price: 100, change_pct: 0, market_state: 'PRE', ext_price: 104, ext_change_pct: 4 });
const big = async () => (await db.query("select symbol from jr_big_live_scan('large', 500, 10, null, 'both', 2, 5000000)")).rows.map((r) => r.symbol).join();
ok(await big() === 'BIGEXT', 'large caps pre-market: yesterday\'s move does not count');
await at('2026-12-09T17:00:00Z');
await quote('BIGPRE', { price: 100, change_pct: 8, prev_close: 92, market_state: 'REGULAR' });
await quote('BIGEXT', { price: 100, change_pct: 3, prev_close: 97, market_state: 'REGULAR' });
ok(await big() === 'BIGPRE,BIGEXT', 'large caps in the day: biggest % first');

process.exit(fails ? 1 : 0);
