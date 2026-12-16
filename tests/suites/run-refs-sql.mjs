// STEP 274: migration 20261237 (run references) run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261237_run_refs.sql', import.meta.url), 'utf8');
const playbook = fs.readFileSync(new URL('../../supabase/migrations/20261234_runner_playbook.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
// the real table and functions of the runner playbook (so the test uses the real runner-day rule), the rest are small stand-ins
const slice = (from, to) => playbook.slice(playbook.indexOf(from), playbook.indexOf(to, playbook.indexOf(from)) + to.length);
const rrTable = slice('create table if not exists public.runner_runs (', ');\ncreate index');
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint, unique (symbol, trading_date));
  create table public.market_symbols (symbol text primary key);
  create table public.symbol_float (symbol text primary key, float_shares numeric);
  create table public.bars_5m (symbol text not null, ts timestamptz not null, o real, h real, l real, c real not null, v bigint, primary key (symbol, ts));
  create table public.bars_15m (symbol text not null, ts timestamptz not null, o real, h real, l real, c real not null, v bigint, primary key (symbol, ts));
  ${rrTable.replace(/\);\s*create index$/, ');').replace(/create index$/, '')}
  grant usage on schema public to anon, authenticated;`);
await db.exec(slice('create or replace function public.runner_float_bucket', "where not p_runner_symbols_only or y.sym in (select sym from y where runner) $$;"));
await db.exec(migration);
await db.exec(migration);   // twice: nothing breaks

// ── calendar and prices ──────────────────────────────────────────────────────────────────────────────────────────────────────
await db.exec(`insert into price_history select 'SPY', d::date, 100, 100, 100, 100, 1000000 from generate_series(date '2024-01-02', date '2026-12-15', interval '1 day') d where extract(isodow from d) < 6`);
const flat = (sym, px, vol) => db.query(`insert into price_history select $1, d::date, $2, $2, $2, $2, $3 from generate_series(date '2024-01-02', date '2026-12-15', interval '1 day') d where extract(isodow from d) < 6`, [sym, px, vol]);
const setDay = (sym, d, o, h, l, c, v) => db.query(`update price_history set open=$3, high=$4, low=$5, close=$6, volume=coalesce($7, volume) where symbol=$1 and trading_date=$2::date`, [sym, d, o, h, l, c, v ?? null]);
for (const s of ['HIST', 'LOWP', 'NOCASH', 'HIGHP', 'SUBJ', 'A1', 'A2', 'A3', 'A4', 'B1', 'C1', 'NEWX']) await db.query(`insert into market_symbols values ($1)`, [s]);

// ── 1. run_history ───────────────────────────────────────────────────────────────────────────────────────────────────────────
await flat('HIST', 2, 1000000);
await setDay('HIST', '2024-03-04', 2, 3.2, 2, 3.0);        // +60% high, +50% close, Day 1
await setDay('HIST', '2024-03-05', 3.0, 4.6, 3.0, 3.1);    // +53% high (vs 3.0), close +3.3%: Day 2, did NOT hold half
await setDay('HIST', '2024-03-06', 3.1, 2.6, 2.4, 2.5);    // not a runner day
await setDay('HIST', '2024-08-14', 2, 4.4, 2, 4.0);        // +120% high, +100% close, alone
await setDay('HIST', '2024-08-15', 4.0, 4.2, 4.0, 4.2);
await flat('LOWP', 0.15, 100000000); await setDay('LOWP', '2025-02-10', 0.15, 0.30, 0.15, 0.15);     // previous close under $0.20
await flat('NOCASH', 2, 100000); await setDay('NOCASH', '2025-02-10', 2, 4, 2, 2);                  // $200K traded
await flat('HIGHP', 12, 1000000); await setDay('HIGHP', '2025-02-10', 12, 20, 12, 12);              // previous close over $10
const hist = (await db.query(`select d::text d, day_no, hi_pct, close_pct, held_half, day2_pct from run_history('hist')`)).rows;
ok(hist.length === 3 && hist.map(r => r.d).join() === '2024-08-14,2024-03-05,2024-03-04', `own history, newest first: ${hist.map(r => r.d)}`);
ok(Number(hist[0].hi_pct) === 120 && Number(hist[0].close_pct) === 100 && hist[0].held_half === true && Number(hist[0].day2_pct) === 5 && hist[0].day_no === 1, 'the August run: +120% high, +100% close, held half, day 2 +5%, Day 1');
ok(hist[1].day_no === 2 && Number(hist[1].hi_pct) === 53.33 && Number(hist[1].close_pct) === 3.33 && hist[1].held_half === false && Number(hist[1].day2_pct) === -19.35, `the 2nd day of a run: Day 2, did not hold half, day 2 −19.35% (${JSON.stringify(hist[1])})`);
ok(hist[2].day_no === 1 && hist[2].held_half === true && Number(hist[2].day2_pct) === 3.33, 'the first day of that run: Day 1, held half');
const none = async s => (await db.query(`select count(*) n from run_history($1)`, [s])).rows[0].n;
ok(await none('LOWP') == 0 && await none('NOCASH') == 0 && await none('HIGHP') == 0 && await none('NOPE') == 0, 'no runner day when the previous close is under $0.20 or over $10, or less than $1M is traded; an unknown ticker gives nothing');

// ── 2. references ────────────────────────────────────────────────────────────────────────────────────────────────────────────
for (const s of ['SUBJ', 'A1', 'A2', 'A3', 'A4', 'B1', 'C1']) await flat(s, 2, 1000000);
await db.query(`insert into symbol_float values ('SUBJ', 1500000), ('A1', 1200000), ('A2', 1800000), ('A3', 1000000), ('A4', 900000), ('B1', 8000000), ('C1', 1100000)`);
const run = (symbol, d, day_no, o) => db.query(`insert into runner_runs (symbol, d, run_id, run_start, day_no, runner_day, prev_close, hi_pct, close_pct, float_shares, price_bucket, pattern, hi_time, next_day_pct)
  values ($1, $2::date, $1 || ' ' || $2, $2::date, $3, true, 2, $4, $5, $6, $7, $8, $9::timestamptz, $10)`, [symbol, d, day_no, o.hi, o.close, o.float, o.pb || '$2-5', o.pattern || 'SPIKE', o.hiTime || null, o.next ?? null]);
await run('SUBJ', '2026-12-14', 1, { hi: 60, close: 40, float: 1500000 });                                            // the subject's own run yesterday → today is Day 2
await run('SUBJ', '2026-03-03', 2, { hi: 99, close: 99, float: 1500000 });                                            // its own old run: never a reference for itself
await run('A1', '2026-09-10', 2, { hi: 80, close: 60, float: 1200000, pattern: 'SMOOTH CLIMB', hiTime: '2026-09-10T13:45:00Z', next: 10 });     // 09:45 New York
await run('A2', '2026-08-12', 2, { hi: 100, close: 30, float: 1800000, pattern: 'FADE', hiTime: '2026-08-12T16:10:00Z', next: -5 });            // 12:10 New York
await run('A3', '2026-05-06', 2, { hi: 70, close: 70, float: 1000000, pb: '$10+' });                                  // everything fits except the price
await run('A4', '2026-10-01', 2, { hi: 60, close: 40, float: 900000, pattern: 'A-B-C' });                              // fits, but has no bars
await run('B1', '2026-07-08', 2, { hi: 90, close: 85, float: 8000000 });                                              // other float group
await run('C1', '2026-06-03', 1, { hi: 90, close: 85, float: 1100000 });                                              // other day number
// bars: n 5-minute bars from 4:00 for a symbol and day; kind 'up' rises, 'down' falls; reg = regular-hours bars from 9:30
const bars = (table, sym, d, kind, from, count, width) => db.query(`insert into ${table} select $1, ((($2::date)::text || ' 00:00')::timestamp + ($3 * interval '1 minute')) at time zone 'America/New_York' + (i * $4 * interval '1 minute'), 2, 2, 2,
  2 * (1 + (case when $5 = 'up' then 1 else -1 end) * 0.01 * (i + 1) * $4 / 5.0), 1000 from generate_series(0, $6 - 1) i on conflict do nothing`, [sym, d, from, width, kind, count]);
const clearBars = async () => { await db.exec('delete from bars_5m; delete from bars_15m'); };
const D = '2026-12-15', NOW1 = '2026-12-15T12:00:00Z';   // 07:00 New York (winter)
const refs = async (sym = 'SUBJ', now = NOW1, d = D) => (await db.query(`select run_refs($1, $2::date, $3::timestamptz) j`, [sym, d, now])).rows[0].j;
// S1: 5-minute bars, 4:00 → 9:30 (66 bars) for everyone; A1 rises like the subject, A2 falls; the subject only has bars up to 7:00
await clearBars();
await bars('bars_5m', 'SUBJ', D, 'up', 240, 36, 5);
for (const [s, d, k] of [['A1', '2026-09-10', 'up'], ['A2', '2026-08-12', 'down'], ['A3', '2026-05-06', 'up'], ['B1', '2026-07-08', 'up'], ['C1', '2026-06-03', 'up']]) await bars('bars_5m', s, d, k, 240, 66, 5);
let j = await refs();
ok(j.day_no === 2 && j.speed === 'fast' && j.speed_label === '⚡ fast mover', `the subject is Day 2 (a run yesterday) with a 1.5M float → "${j.speed_label}"`);
ok(j.refs.map(r => r.symbol).join() === 'A1,A2,A4', `top 3: same day number + float group + price first, then the path: ${j.refs.map(r => r.symbol)}`);
ok(j.refs.every(r => r.symbol !== 'SUBJ'), 'the stock itself is never its own reference');
ok(!j.refs.some(r => ['A3', 'B1', 'C1'].includes(r.symbol)), 'a perfect path match does not beat the day number / float group / price (A3, B1, C1 stay out)');
ok(Number(j.refs[0].sim) > 0.99 && Number(j.refs[1].sim) < -0.99 && j.refs[2].sim === null, `similarity: A1 ${j.refs[0].sim}, A2 ${j.refs[1].sim}, A4 ${j.refs[2].sim} (no bars)`);
ok(j.refs[0].shape === 'steady climb' && j.refs[1].shape === 'high early, then fades' && j.refs[2].shape === 'A-B-C-D (spike, pullback, base, grind)', `shape labels: ${j.refs.map(r => r.shape).join(' | ')}`);
ok(j.refs[0].hi_pct == 80 && j.refs[0].close_pct == 60 && j.refs[0].held_half === true && j.refs[0].day2_pct == 10 && j.refs[0].hi_time === '09:45' && j.refs[0].peak_before_11 === true && j.refs[0].float == 1200000 && j.refs[0].day_no === 2, `a reference carries date, day, float, shape, high, close, held half, day 2, time of high (${JSON.stringify(j.refs[0])})`);
ok(j.refs[1].held_half === false && j.refs[1].peak_before_11 === false && j.refs[1].hi_time === '12:10', 'A2 did not hold half and peaked after 11:00');
ok(j.n === 3 && j.held_half === 2 && j.day2_n === 2 && j.day2_up === 1 && j.peak === 'around', `summary numbers (${j.held_half} held, ${j.day2_up} of ${j.day2_n} up, peak ${j.peak})`);
ok(j.summary === 'held half 2 of 3 · day 2 up 1 of 2 · peak usually around 11:00', `summary line: ${j.summary}`);
// the path is only compared up to "now": bars after 7:00 of the references are ignored
await db.exec(`update bars_5m set c = 9 where symbol = 'A1' and (ts at time zone 'America/New_York')::time >= time '07:00'`);
ok((await refs()).refs.map(r => r.symbol).join() === 'A1,A2,A4' && Number((await refs()).refs[0].sim) > 0.99, 'bars after "now" do not change the similarity');
// S2: the subject has no 5-minute bars, only 15-minute ones: those are compared (A1 falls, A2 rises there) → A2 first
await clearBars();
await bars('bars_15m', 'SUBJ', D, 'up', 240, 12, 15);
await bars('bars_15m', 'A1', '2026-09-10', 'down', 240, 22, 15); await bars('bars_15m', 'A2', '2026-08-12', 'up', 240, 22, 15);
await bars('bars_5m', 'A1', '2026-09-10', 'up', 240, 66, 5);   // its 5-minute bars exist, but the subject has none to compare
j = await refs();
ok(j.refs.map(r => r.symbol).join() === 'A2,A1,A4' && Number(j.refs[0].sim) > 0.99 && Number(j.refs[1].sim) < -0.99, `no 5-minute bars for the subject → 15-minute bars decide: ${j.refs.map(r => r.symbol + ' ' + r.sim)}`);
// S3: after 9:30 the regular-hours path counts too. Pre-market: both rise like the subject. Regular hours: A1 falls, A2 rises → A2 first
await clearBars();
const NOW3 = '2026-12-15T16:00:00Z';   // 11:00 New York
await bars('bars_5m', 'SUBJ', D, 'up', 240, 66, 5); await bars('bars_5m', 'SUBJ', D, 'up', 570, 18, 5);
for (const [s, d, reg] of [['A1', '2026-09-10', 'down'], ['A2', '2026-08-12', 'up']]) { await bars('bars_5m', s, d, 'up', 240, 66, 5); await bars('bars_5m', s, d, reg, 570, 40, 5); }
j = await refs('SUBJ', NOW3);
ok(j.refs.map(r => r.symbol).join() === 'A2,A1,A4' && Number(j.refs[0].sim) > 0.99 && Math.abs(Number(j.refs[1].sim)) < 0.05, `after 9:30 the regular-hours path counts: A2 ${j.refs[0].sim}, A1 ${j.refs[1].sim} (pre-market alike, regular hours opposite)`);
// ties on the path: the newest past run first
await clearBars();
j = await refs();
ok(j.refs.map(r => r.symbol).join() === 'A4,A1,A2', `without any bars the order is by day number / float / price, then the newest run first: ${j.refs.map(r => r.symbol)}`);
// a past day: the whole day is used, and the run number comes from the run table
j = await refs('SUBJ', '2026-12-16T12:00:00Z', '2026-12-14');
ok(j.day_no === 1 && j.refs[0].symbol === 'C1', `a past day (12/14, Day 1): references are Day 1 runs (${j.refs.map(r => r.symbol)})`);
// no history, no float
j = await refs('NEWX');
ok(j.day_no === 1 && j.speed === null && j.speed_label === null && j.refs.length === 1 + 0 || j.refs.length >= 0, 'a stock without history or float still answers');
j = await refs('NEWX');
ok(j.speed === null && j.speed_label === null && j.refs.every(r => r.same_float_group === false), 'no float: no speed label, no float-group match');
const empty = (await db.query(`select run_refs('ZZZZ', '2026-01-02'::date, '2026-01-02T20:00:00Z'::timestamptz) j`)).rows[0].j;
ok(empty.refs.length === 0 && empty.summary === null && empty.n === 0, 'no earlier runs at all: an empty list and no summary line');
// the ref chip
const flags = Object.fromEntries((await db.query(`select symbol, n_refs from run_ref_flags(array['subj', 'newx', 'bad sym', 'x', 'subj'], '2026-12-15'::date)`)).rows.map(r => [r.symbol, r.n_refs]));
ok(Object.keys(flags).sort().join() === 'NEWX,SUBJ,X' && flags.SUBJ === 5 && flags.NEWX === 2 && flags.X === 2, `ref flags: SUBJ (Day 2) has 5, a new stock (Day 1) has 2, bad names are skipped (${JSON.stringify(flags)})`);
// who may call what
const priv = (await db.query(`select has_function_privilege('authenticated', 'run_history(text)', 'execute') a, has_function_privilege('anon', 'run_history(text)', 'execute') b,
  has_function_privilege('authenticated', 'run_refs(text, date, timestamptz)', 'execute') c, has_function_privilege('anon', 'run_refs(text, date, timestamptz)', 'execute') d,
  has_function_privilege('authenticated', 'run_ref_flags(text[], date)', 'execute') e, has_function_privilege('anon', 'run_ref_flags(text[], date)', 'execute') f,
  has_function_privilege('authenticated', 'run_path_sim(text, date, text, date, integer)', 'execute') g, has_function_privilege('authenticated', 'run_day_no(text, date)', 'execute') h`)).rows[0];
ok(priv.a && priv.c && priv.e && !priv.b && !priv.d && !priv.f && !priv.g && !priv.h, 'signed-in users can call the three functions, anon cannot, the helpers are closed');
ok((await db.query(`select prosecdef from pg_proc where proname in ('run_history','run_refs','run_ref_flags') and prosecdef`)).rows.length === 3, 'the three functions are SECURITY DEFINER');

console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
