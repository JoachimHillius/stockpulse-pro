// CRT rule in the database (migration 20261227, not applied to the real database): runs refresh_single_pattern() in an in-memory
// Postgres (PGlite) on made-up daily candles and checks the edges. Only the tables the function reads are stubbed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261227_single_pattern_crt.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(migration), 'no key or project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create table public.market_symbols (symbol text primary key, name text, exchange text);
  create table public.optionable_symbols (symbol text primary key);
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume numeric);
  create function public.sp_sector(s text) returns text language sql as $$ select 'Tech'::text $$;
  create function public.rsi_series(s text, n int) returns table (d date, rsi numeric) language sql as $$ select null::date, null::numeric where false $$;
  create table public.single_pattern (tier text, symbol text, signal_date date, name text, exchange text, open numeric, high numeric, low numeric, close numeric, prev_close numeric,
    close_pos integer, vol_x numeric, prior3d_pct numeric, dip_pct numeric, day_chg_pct numeric, dollar_vol numeric, atr numeric, target numeric, stop numeric, last_close numeric, last_date date,
    since_pct numeric, status text, updown text, down5 integer, rsi_signal numeric, rsi10 jsonb, computed_at timestamptz, sector text, target_date date, stop_date date, best_pct numeric,
    best_date date, body_pct numeric, near boolean);`);

// Made-up Large signals. Yesterday's candle: low 49, high 51. The signal candle is a doji (open = close) so it passes the Large rules.
// name: [signal low, signal open = close, signal high, expected CRT]
const CASES = {
  CRTYES: [48, 49.5, 52, true],    // dipped below 49, closed back above 49 and below 51
  LOWEQ: [49, 49.5, 52, false],    // low equal to yesterday's low: not below it
  CLOSEQ: [48, 49, 52, false],     // close equal to yesterday's low: not back above it
  NODIP: [49.2, 49.5, 52, false],  // never went below yesterday's low
  CLOSEHI: [48, 51, 53, false],    // close equal to yesterday's high: not below it
  ABOVE: [48, 51.5, 53, false],    // closed above yesterday's high
};
const D = await db.query(`select (current_date - 1)::text d`).then(r => r.rows[0].d);   // signal day = yesterday, inside the 10-day window
const row = (sym, off, o, h, l, c, v) => db.query(`insert into price_history values ($1, current_date - $2::int, $3, $4, $5, $6, $7)`, [sym, off, o, h, l, c, v]);
for (const sym of ['SPY', ...Object.keys(CASES)]) {
  for (let off = 30; off >= 8; off--) await row(sym, off, 60, 61, 59, 60, 1000000);   // flat history (volume average 1M)
  // five straight down closes into yesterday's candle: 55, 54, 53, 52, 51 → 50 (yesterday's close)
  for (const [off, close] of [[7, 55], [6, 54], [5, 53], [4, 52], [3, 51]]) await row(sym, off, close + 0.2, close + 0.8, close - 0.8, close, 1000000);
  await row(sym, 2, 50, 51, 49, 50, 1000000);   // yesterday's candle (the "previous day" of the signal): low 49, high 51, close 50
  const [low, mid, high] = sym === 'SPY' ? [49, 50, 51] : CASES[sym];
  await row(sym, 1, mid, high, low, mid, 2000000);   // the signal day
  if (sym !== 'SPY') { await db.query(`insert into market_symbols values ($1, $1 || ' Inc', 'NYSE')`, [sym]); await db.query(`insert into optionable_symbols values ($1)`, [sym]); }
}
// two rows that were already in the table before the migration (old columns only)
const old = (sym, low, close) => db.query(`insert into single_pattern (tier, symbol, signal_date, low, close) values ('large', $1, $2::date, $3, $4)`, [sym, D, low, close]);
await old('CRTYES', 48, 49.5); await old('LOWEQ', 49, 49.5); await old('CLOSEQ', 48, 49); await old('ABOVE', 48, 51.5);
await db.exec(migration);

const backfilled = Object.fromEntries((await db.query(`select symbol, crt, crt_target::float t, crt_prev_low::float pl from single_pattern`)).rows.map(r => [r.symbol, r]));
ok(backfilled.CRTYES.crt === true && backfilled.CRTYES.t === 51 && backfilled.CRTYES.pl === 49, 'existing rows: a CRT signal gets crt, target = yesterday\'s high (51) and yesterday\'s low (49)');
ok(backfilled.LOWEQ.crt === false && backfilled.CLOSEQ.crt === false && backfilled.ABOVE.crt === false && backfilled.LOWEQ.t === null, 'existing rows: equal low, equal close and a close above the high are not CRT, no target');

const n = (await db.query(`select refresh_single_pattern() n`)).rows[0].n;
ok(n === 6, `refresh_single_pattern() found the 6 made-up Large signals (${n})`);
const got = Object.fromEntries((await db.query(`select symbol, crt, crt_target::float t, crt_prev_low::float pl, near from single_pattern`)).rows.map(r => [r.symbol, r]));
for (const [sym, [, , , want]] of Object.entries(CASES)) ok(got[sym] && got[sym].crt === want, `${sym}: crt = ${want}${want ? '' : ' (edge case)'}`);
ok(got.CRTYES.t === 51 && got.CRTYES.pl === 49, 'CRT target = yesterday\'s high (51), yesterday\'s low (49) kept for the tooltip');
ok(['LOWEQ', 'CLOSEQ', 'NODIP', 'CLOSEHI', 'ABOVE'].every(s => got[s].t === null && got[s].pl === null), 'no CRT target on rows that are not CRT');
ok(Object.values(got).every(r => r.near === false), 'the six are real Large signals (doji), so CRT did not change the other rules');
ok((await db.query(`select count(*)::int c from single_pattern where crt`)).rows[0].c === 1, 'exactly one of the six is CRT');
ok(/security definer/i.test(migration) && /statement_timeout TO '240s'/i.test(migration), 'the function keeps SECURITY DEFINER and its 240 s timeout');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
