// STEP 254: migration 20261232 (not applied to the real database) run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261232_fix_daily_open.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table price_history (id bigserial primary key, symbol text not null, trading_date date not null, open numeric not null, high numeric not null, low numeric not null, close numeric not null,
    volume bigint, source text default 'yahoo', fetched_at timestamptz default now(), unique (symbol, trading_date));
  create table bars_15m (symbol text not null, ts timestamptz not null, o real not null, h real not null, l real not null, c real not null, v bigint, primary key (symbol, ts));
  create table price_live (symbol text primary key, day_open numeric, quote_date date);
  create table omen_daily_summary (symbol text, trading_date date, open_price numeric, close_price numeric, updated_at timestamptz);
  create schema net; create table net._http_response (id bigserial primary key, created timestamptz default now(), status_code int, content_type text, content text);
  create table sp_log (at timestamptz default now());
  create function public.refresh_single_pattern() returns integer language sql as $f$ insert into sp_log default values returning 1 $f$;
`);
const one = async q => (await db.query(q)).rows;
const today = (await one(`select (now() at time zone 'America/New_York')::date d`))[0].d.toISOString().slice(0, 10);
const day = n => `(date '${today}' - ${n})`;
const bar = (sym, n, hhmm, o) => `insert into bars_15m values ('${sym}', ((${day(n)} + time '${hhmm}') at time zone 'America/New_York'), ${o}, ${o + 1}, ${o - 1}, ${o}, 1000);`;
const ph = (sym, n, o, h, l, c) => `insert into price_history (symbol, trading_date, open, high, low, close) values ('${sym}', ${day(n)}, ${o}, ${h}, ${l}, ${c});`;
await db.exec([
  // BSX (today): stored open = close 45.275, real open 44.46 in price_live.day_open
  ph('BSX', 0, 45.275, 46.115, 43.942, 45.275), `insert into price_live values ('BSX', 44.46, ${day(0)});`,
  // FANG (3 days ago): stored 170.955, the 09:30 bar says 173.32
  ph('FANG', 3, 170.955, 175, 169, 170.955), bar('FANG', 3, '09:30', 173.32),
  // a real doji: the 09:30 bar open equals the close within 0.1% → left alone
  ph('DOJI', 3, 50, 51, 49, 50), bar('DOJI', 3, '09:30', 50.02),
  // no range (high = low) → not looked at; open ≠ close → not looked at; no bar → nothing to use; only a 09:45 bar → not the open
  ph('FLAT', 3, 20, 20, 20, 20), bar('FLAT', 3, '09:30', 25),
  ph('REAL', 3, 30, 32, 29, 31), bar('REAL', 3, '09:30', 35),
  ph('NOBAR', 3, 40, 42, 39, 40),
  ph('LATE', 3, 60, 62, 59, 60), bar('LATE', 3, '09:45', 66),
  // older than 60 days → not touched
  ph('OLD', 70, 10, 12, 9, 10), bar('OLD', 70, '09:30', 11.5),
  // today's row, price_live.day_open is from another day (stale) and there is no bar → not touched
  ph('STALE', 0, 15, 16, 14, 15), `insert into price_live values ('STALE', 14.2, ${day(1)});`,
  // today's row without day_open but with a 09:30 bar → the bar is used; the real open is below the old low, so the low widens
  ph('TBAR', 0, 80, 82, 79, 80), bar('TBAR', 0, '09:30', 78), `insert into price_live values ('TBAR', null, ${day(0)});`,
  // day_open present but the bar says otherwise: today uses day_open
  ph('BOTH', 0, 90, 92, 89, 90), bar('BOTH', 0, '09:30', 91), `insert into price_live values ('BOTH', 88, ${day(0)});`,
].join('\n'));

// apply the whole migration (the repair runs inside it and returns the count)
const res = await db.exec(migration);
const changed = res.flatMap(r => r.rows || []).find(r => 'rows_changed' in r)?.rows_changed;
const row = async s => (await one(`select open::float o, high::float h, low::float l, close::float c from price_history where symbol='${s}' order by trading_date desc limit 1`))[0];
let r = await row('BSX'); ok(r.o === 44.46 && r.c === 45.275 && r.h === 46.115 && r.l === 43.942, 'BSX (today): open 45.275 → 44.46 from price_live.day_open; close, high, low unchanged');
r = await row('FANG'); ok(r.o === 173.32 && r.c === 170.955, 'FANG: open 170.955 → 173.32 from the 09:30 bar');
r = await row('DOJI'); ok(r.o === 50 && r.c === 50, 'a real doji (the bar open equals the close within 0.1%) is left alone');
r = await row('FLAT'); ok(r.o === 20, 'a row with no range (high = low) is left alone');
r = await row('REAL'); ok(r.o === 30, 'a row whose open already differs from the close is left alone');
r = await row('NOBAR'); ok(r.o === 40, 'no 15-minute bar → the row is left alone');
r = await row('LATE'); ok(r.o === 60, 'a 09:45 bar is not the open → the row is left alone');
r = await row('OLD'); ok(r.o === 10, 'rows older than 60 days are left alone');
r = await row('STALE'); ok(r.o === 15, "today's row with a day_open from another day (no bar) is left alone");
r = await row('TBAR'); ok(r.o === 78 && r.l === 78 && r.h === 82, "today's row without day_open uses the 09:30 bar, and the low widens to the real open");
r = await row('BOTH'); ok(r.o === 88, "today's row: price_live.day_open (88) wins over the bar (91)");
ok(Number(changed) === 4, `the repair returns the number of changed rows (4: BSX, FANG, TBAR, BOTH): ${changed}`);
ok((await one(`select count(*)::int n from sp_log`))[0].n === 1, 'refresh_single_pattern() was called once after the repair');
ok(Number((await one(`select public.fix_daily_open() as n`))[0].n) === 0, 'running the repair again changes nothing');
ok(/revoke all on function public\.fix_daily_open\(date\) from public, anon, authenticated/.test(migration) && /grant execute on function public\.fix_daily_open\(date\) to service_role/.test(migration), 'fix_daily_open() is closed to visitors (service role only)');

// ── parse_pending_yahoo_prices_run(): a missing open is never the market price ───────────────
const stamp = n => Math.floor(Date.parse(new Date(Date.parse(today + 'T17:00:00Z') - n * 864e5).toISOString()) / 1000);
const response = (symbol, price, days) => JSON.stringify({ chart: { result: [{ meta: { symbol, regularMarketPrice: price }, timestamp: days.map(d => stamp(d.n)),
  indicators: { quote: [{ open: days.map(d => d.o), high: days.map(d => d.h), low: days.map(d => d.l), close: days.map(d => d.c), volume: days.map(() => 1000) }] } }] } });
const feed = async (symbol, price, days) => db.query(`insert into net._http_response (status_code, content_type, content) values (200, 'application/json', $1)`, [response(symbol, price, days)]);
await feed('PAA', 12.5, [{ n: 1, o: 11, h: 13, l: 10.5, c: 12 }, { n: 0, o: null, h: null, l: null, c: null }]);      // today partial: no open / high / low / close yet
await db.exec(ph('PAB', 0, 21.5, 23, 21, 22.5));                                                                   // already stored with a real open
await feed('PAB', 22.5, [{ n: 0, o: 22.5, h: 24, l: 21, c: 22.5 }]);                                                // today again open = close with a range
await feed('PAC', 30.5, [{ n: 0, o: 29, h: 31, l: 28.5, c: 30.5 }]);                                                // a full bar with a real open
await db.exec(`select * from public.parse_pending_yahoo_prices_run();`);
const sym = async s => (await one(`select trading_date::text d, open::float o, high::float h, low::float l, close::float c from price_history where symbol='${s}' order by trading_date`));
let p = await sym('PAA');
ok(p.length === 1 && p[0].o === 11 && p[0].c === 12, 'PAA: yesterday\'s full bar is stored; today\'s partial bar (no open) is left out, the market price is not used');
p = await sym('PAB'); ok(p.length === 1 && p[0].o === 21.5 && p[0].c === 22.5 && p[0].h === 24, "PAB: today's bar shows open = close with a range → the stored real open (21.5) is kept, close / high move");
p = await sym('PAC'); ok(p.length === 1 && p[0].o === 29 && p[0].c === 30.5, 'PAC: a full bar with a real open is stored as it is');
ok(!/coalesce\(\(e\.opens/i.test(migration) && !/coalesce\(\(e\.highs/i.test(migration) && !/coalesce\(\(e\.lows/i.test(migration), 'the SQL writer has no COALESCE(open / high / low, market_price) any more');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASS');
