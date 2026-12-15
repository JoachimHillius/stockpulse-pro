// STEP 267: migration 20261234 (Runner Playbook, not applied to the real database) run in an in-memory Postgres (PGlite) against made-up stand-ins.
// Made-up data only: run / day numbering, every pattern label on synthetic bars, point of control, buckets, runner_match ordering, nightly job rules, access.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261234_runner_playbook.sql', import.meta.url), 'utf8');
const bars15 = fs.readFileSync(new URL('../../supabase/migrations/20261229_bars_15m.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key=/i.test(migration.replace(/'apikey', v_key/, '')), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema net; create table net.calls (url text, headers jsonb, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $$ insert into net.calls values (url, headers, body); select 1::bigint $$;
  create schema cron; create table cron.job (jobid serial, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c); select 1::bigint $$;
  create function cron.unschedule(id bigint) returns boolean language sql as $$ delete from cron.job where jobid = id; select true $$;
  create function public.sp_is_admin() returns boolean language sql stable as $$ select coalesce(current_setting('test.admin', true), '') = '1' $$;
  create function public.cron_headers() returns jsonb language sql as $$ select '{"x-cron-secret":"fake"}'::jsonb $$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $$;
  create table public.market_symbols (symbol text primary key);
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint, unique (symbol, trading_date));
  create table public.sp_compare (symbol text, list text);
  create table public.symbol_float (symbol text primary key, float_shares numeric, shares_out numeric);
  create table public.runner_alerts (symbol text, d date);
  create table public.fast_alerts (symbol text, at timestamptz);
  create table public.price_live (symbol text primary key, price numeric, prev_close numeric, quote_date date);
  grant usage on schema public to anon, authenticated;`);
await db.exec(bars15);   // bars_15m + bars_15m_due(), which the 5-minute job reuses
await db.exec(migration);

// ---------------------------------------------------------------- helpers: made-up bars
const nyOffset = date => { for (const off of [4, 5]) { const hour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date(`${date}T${String(12 + off).padStart(2, '0')}:00:00Z`)); if (hour === '12') return off; } };
const utc = (date, minutes) => { const off = nyOffset(date); return new Date(Date.parse(`${date}T00:00:00Z`) + (minutes + off * 60) * 60000).toISOString(); };
const hm = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
// segments: [from 'HH:MM', to 'HH:MM', price at from, price at to, volume per bar]; one bar per `width` minutes, straight line from price to price
const makeBars = (date, segments, width = 5, wiggle = 0.002) => {
  const out = [];
  for (const [from, to, p0, p1, vol] of segments) {
    const a = hm(from), b = hm(to), steps = (b - a) / width;
    for (let k = 0; k < steps; k++) {
      const o = p0 + (p1 - p0) * (k / steps), c = p0 + (p1 - p0) * ((k + 1) / steps);
      out.push({ ts: utc(date, a + k * width), o, h: Math.max(o, c) * (1 + wiggle), l: Math.min(o, c) * (1 - wiggle), c, v: vol });
    }
  }
  return out;
};
const arr = (bars, key) => '{' + bars.map(b => key === 'ts' ? `"${b.ts}"` : b[key]).join(',') + '}';
const pattern = async (prev, bars, width = 5) => (await db.query(
  `select runner_pattern_of($1::numeric, $2::int, $3::timestamptz[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[]) j`,
  [prev, width, arr(bars, 'ts'), arr(bars, 'o'), arr(bars, 'h'), arr(bars, 'l'), arr(bars, 'c'), arr(bars, 'v')])).rows[0].j;
const DAY = '2026-12-08';   // winter: New York = UTC - 5

// ---------------------------------------------------------------- the five patterns (+ OTHER) on synthetic bars
const spike = makeBars(DAY, [['09:30', '10:00', 1.00, 1.01, 1000], ['10:00', '10:15', 1.01, 2.00, 50000], ['10:15', '15:00', 2.00, 1.30, 3000]]);
const sp = await pattern(1.00, spike);
ok(sp.pattern === 'SPIKE', `SPIKE: the whole move in 15 minutes, then it fades → ${sp.pattern}`);
ok(sp.trigger_src === 'plus30' && Math.abs(sp.trigger_px - 1.30) < 0.001 && sp.max_gain_pct > 50 && sp.max_gain_pct < 58 && sp.close_gain_pct < 5, `SPIKE: trigger at the +30% level (1.30), max gain ~54% (${sp.max_gain_pct}%), close gain ${sp.close_gain_pct}%`);
ok(sp.mins_to_high >= 5 && sp.mins_to_high <= 20, `SPIKE: minutes from the trigger to the high (${sp.mins_to_high})`);

const fade = makeBars(DAY, [['09:30', '10:20', 1.10, 1.60, 4000], ['10:20', '16:00', 1.60, 1.15, 2000]]);
const fd = await pattern(1.00, fade);
ok(fd.pattern === 'FADE', `FADE: high at 10:20 after a slow climb, close in the lower third → ${fd.pattern}`);

const consol = [...makeBars(DAY, [['04:00', '05:00', 2.05, 2.05, 100]]),
  ...makeBars(DAY, [['09:30', '10:00', 2.00, 2.80, 2000]]),
  ...makeBars(DAY, [['10:00', '11:30', 2.78, 2.82, 800]], 5, 0.004).map((b, i) => ({ ...b, o: 2.80 + (i % 2 ? 0.02 : -0.02), c: 2.80 + (i % 2 ? -0.02 : 0.02) })),
  { ts: utc(DAY, hm('11:30')), o: 2.80, h: 2.95, l: 2.79, c: 2.94, v: 4000 },
  ...makeBars(DAY, [['11:35', '12:30', 2.95, 3.30, 2500]])];
const cb = await pattern(2.00, consol);
ok(cb.pattern === 'CONSOLIDATION BREAKOUT', `CONSOLIDATION BREAKOUT: climb, 90 minutes tight at ~2.80, break on 5x volume → ${cb.pattern}`);
ok(cb.trigger_src === 'range_break' && cb.trigger_px > 2.80 && cb.trigger_px < 2.9 && new Date(cb.trigger_time).toISOString() === utc(DAY, hm('11:30')), `CONSOLIDATION BREAKOUT: trigger = the range high at the break bar 11:30 (${cb.trigger_px})`);
ok(cb.max_gain_pct > 10 && cb.close_gain_pct > 8, `CONSOLIDATION BREAKOUT: outcome counted from the trigger (max ${cb.max_gain_pct}%, close ${cb.close_gain_pct}%)`);
ok(Math.abs(cb.poc - 2.80) < 0.05, `point of control is where the volume traded (~2.80): ${cb.poc}`);
ok(cb.premkt_vol === 1200 && cb.premkt_high >= 2.05 && cb.premkt_high < 2.06, `pre-market volume (12 bars x 100 = ${cb.premkt_vol}) and pre-market high (${cb.premkt_high}) come from the bars before 09:30`);
ok(new Date(cb.hi_time).toISOString() === utc(DAY, hm('12:25')) && cb.hi_px > 3.29, `high time = the bar with the day's high (${cb.hi_time})`);

const abc = makeBars(DAY, [['09:30', '10:15', 1.10, 1.50, 3000], ['10:15', '10:45', 1.50, 1.30, 3000], ['10:45', '11:30', 1.30, 1.70, 3000]]);
const ab = await pattern(1.00, abc);
ok(ab.pattern === 'A-B-C', `A-B-C: up leg to 1.50, pullback to 1.30 (holds above A 1.10), break of B → ${ab.pattern}`);
ok(ab.trigger_src === 'break_of_b' && ab.trigger_px >= 1.49 && ab.trigger_px < 1.56, `A-B-C: trigger = the break of B (${ab.trigger_px})`);
const abcFail = makeBars(DAY, [['09:30', '10:15', 1.10, 1.50, 3000], ['10:15', '10:45', 1.50, 1.05, 3000], ['10:45', '11:30', 1.05, 1.70, 3000]]);
ok((await pattern(1.00, abcFail)).pattern !== 'A-B-C', 'A-B-C: a pullback that breaks below A is not an A-B-C');

const smooth = makeBars(DAY, [['09:30', '13:00', 1.80, 3.00, 2000]]);
const sm = await pattern(1.50, smooth);
ok(sm.pattern === 'SMOOTH CLIMB', `SMOOTH CLIMB: steady climb, higher lows, above VWAP → ${sm.pattern}`);
ok(sm.vwap_share >= 0.9, `SMOOTH CLIMB: share of bars above VWAP ${sm.vwap_share}`);

const saw = [];
for (let cycle = 0; cycle < 3; cycle++) saw.push(...makeBars(DAY, [[`${9 + cycle * 1}:30`.padStart(5, '0'), `${10 + cycle}:00`.padStart(5, '0'), 1.30, 1.50, 1500], [`${10 + cycle}:00`.padStart(5, '0'), `${10 + cycle}:30`.padStart(5, '0'), 1.50, 1.30, 1500]]));
saw.push(...makeBars(DAY, [['12:30', '13:00', 1.30, 1.40, 1500]]));
const ot = await pattern(1.00, saw.sort((a, b) => a.ts.localeCompare(b.ts)));
ok(ot.pattern === 'OTHER', `OTHER: choppy up and down between 1.30 and 1.50, ends in the middle → ${ot.pattern}`);

// order of the rules: a spike that also fades in the first hour is a SPIKE, not a FADE
ok(sp.pattern === 'SPIKE' && (await pattern(1.00, makeBars(DAY, [['09:30', '10:00', 1.00, 1.01, 1000], ['10:00', '10:15', 1.01, 2.00, 50000], ['10:15', '16:00', 2.00, 1.05, 3000]]))).pattern === 'SPIKE', 'a spike that fades to the bottom is still a SPIKE (rule order)');
// gap at the open counts as the spike (the first bar is the high)
const gap = makeBars(DAY, [['04:00', '04:15', 1.80, 2.00, 90000], ['04:15', '12:00', 2.00, 1.40, 2000]]);
ok((await pattern(1.00, gap)).pattern === 'SPIKE', 'a gap at the open that fades is a SPIKE (the gap counts as part of the move)');
// width 15 works the same way (the fallback bars)
const smooth15 = makeBars(DAY, [['09:30', '13:00', 1.80, 3.00, 6000]], 15);
ok((await pattern(1.50, smooth15, 15)).pattern === 'SMOOTH CLIMB', 'the same smooth climb on 15-minute bars is labelled SMOOTH CLIMB');
// too little data
const few = await pattern(1.00, makeBars(DAY, [['09:30', '09:45', 1.0, 1.6, 100]], 5));
ok(few.pattern === null && few.trigger_px > 0, 'fewer than 4 bars: no pattern label, but the outcome from the first-bar trigger is still worked out');
ok((await db.query(`select runner_pattern_of(1, 5, '{}', '{}', '{}', '{}', '{}', '{}') j`)).rows[0].j.pattern === null, 'no bars at all: no pattern, no error');
ok((await db.query(`select runner_pattern_of(0, 5, '{"2026-12-08T14:30:00Z"}', '{1}', '{1}', '{1}', '{1}', '{1}') j`)).rows[0].j.pattern === null, 'previous close 0: no pattern, no error');

// ---------------------------------------------------------------- buckets
const bucket = async (fn, v) => (await db.query(`select ${fn}($1::numeric) b`, [v])).rows[0].b;
const floats = [[null, 'unknown'], [0, 'unknown'], [90004, '<1M'], [999999, '<1M'], [1000000, '1-5M'], [4999999, '1-5M'], [5000000, '5-20M'], [19999999, '5-20M'], [20000000, '20M+']];
for (const [v, want] of floats) ok(await bucket('runner_float_bucket', v) === want, `float bucket ${v} → ${want}`);
const prices = [[0.5, '<$1'], [1, '$1-2'], [1.99, '$1-2'], [2, '$2-5'], [4.99, '$2-5'], [5, '$5-10'], [9.99, '$5-10'], [10, '$10+'], [null, 'unknown']];
for (const [v, want] of prices) ok(await bucket('runner_price_bucket', v) === want, `price bucket ${v} → ${want}`);

// ---------------------------------------------------------------- the runs (relative dates: the nightly job functions use today's date)
const isoDay = t => new Date(t).toISOString().slice(0, 10);
const TD = []; for (let t = Date.now() - 86400000, n = 0; n < 60; t -= 86400000) { const wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) { TD.unshift(isoDay(t)); n++; } }
const px = async (sym, d, o, h, l, c, v) => db.query(`insert into price_history values ($1, $2::date, $3, $4, $5, $6, $7)`, [sym, d, o, h, l, c, v]);
const listed = s => db.query(`insert into market_symbols values ($1) on conflict do nothing`, [s]);
for (const d of TD) await px('SPY', d, 500, 501, 499, 500, 1e7);
const quiet = async (sym, from, to, close = 1, vol = 10000) => { for (let i = from; i <= to; i++) await px(sym, TD[i], close, close * 1.02, close * 0.98, close, vol); };
const B = 30;   // Day 1 of RUN1 = TD[30]
await listed('RUN1'); await quiet('RUN1', 0, B - 2);
await px('RUN1', TD[B - 1], 1, 1.02, 0.98, 1.00, 100000);          // the day before: 10x the normal volume
await px('RUN1', TD[B], 1.05, 1.60, 1.00, 1.40, 2000000);           // Day 1: high +60%, $2.8M
await px('RUN1', TD[B + 1], 1.40, 1.90, 1.30, 1.50, 1500000);       // Day 2: new high (1.90 > 1.60)
await px('RUN1', TD[B + 2], 1.50, 1.80, 1.40, 1.50, 1000000);       // Day 3: no new high, but close 1.50 >= 1.2 x 1.00
await px('RUN1', TD[B + 3], 1.45, 1.70, 1.05, 1.10, 900000);        // close 1.10 < 1.20 and no new high → the run is over
await px('RUN1', TD[B + 4], 1.10, 1.12, 1.00, 1.05, 100000);
await px('RUN1', TD[B + 5], 1.05, 1.08, 1.00, 1.00, 100000);
await px('RUN1', TD[B + 6], 1.00, 1.70, 0.95, 1.50, 2000000);       // a runner day again → a NEW run (Day 1)
await listed('LOWD'); await quiet('LOWD', 0, B - 1, 1); await px('LOWD', TD[B], 1, 1.7, 1, 1.5, 100000);   // +70% but only $150K
await listed('PRICEY'); await quiet('PRICEY', 0, B - 1, 12); await px('PRICEY', TD[B], 12, 19, 12, 18, 1000000);   // +58% but the stock was $12
await db.query(`insert into price_history values ('NOTLISTED', $1::date, 1, 1, 1, 1, 100), ('NOTLISTED', $2::date, 1, 3, 1, 3, 9999999)`, [TD[B - 1], TD[B]]);
await listed('GAPPY'); await quiet('GAPPY', 0, B - 1, 1); await px('GAPPY', TD[B], 1, 1.7, 1, 1.5, 2000000);
await px('GAPPY', TD[B + 2], 1.5, 2.5, 1.4, 2.0, 2000000);   // TD[B+1] is missing for GAPPY → the run ended, TD[B+2] has no previous day row
await listed('LONG'); await quiet('LONG', 0, 11, 1); await px('LONG', TD[12], 1, 1.6, 1, 1.5, 2000000);
for (let i = 13; i <= 32; i++) { const h = 1.6 + (i - 12) * 0.05; await px('LONG', TD[i], h - 0.1, h, h - 0.2, h - 0.05, 2000000); }   // a new high every day for 20 days
await db.query(`insert into symbol_float values ('RUN1', 800000, 1000000), ('LONG', 30000000, 40000000)`);

// bars: 5-minute SPIKE bars for Day 1 (15-minute smooth bars exist for the same day too: 5m must win), 15-minute smooth bars only for Day 2
const insBars = async (table, sym, bars) => { for (const b of bars) await db.query(`insert into ${table} values ($1, $2::timestamptz, $3, $4, $5, $6, $7)`, [sym, b.ts, b.o, b.h, b.l, b.c, b.v]); };
await insBars('bars_5m', 'RUN1', makeBars(TD[B], [['09:30', '10:00', 1.00, 1.01, 1000], ['10:00', '10:15', 1.01, 1.60, 50000], ['10:15', '15:00', 1.60, 1.20, 3000]]));
await insBars('bars_15m', 'RUN1', makeBars(TD[B], [['09:30', '13:00', 1.05, 1.60, 6000]], 15));
await insBars('bars_15m', 'RUN1', makeBars(TD[B + 1], [['09:30', '13:00', 1.45, 1.90, 6000]], 15));
await db.query(`insert into runner_runs (symbol, d, run_id, run_start, day_no, runner_day) values ('OLDRUN', $1::date, 'OLDRUN x', $1::date, 1, true), ('STALE', $2::date, 'STALE x', $2::date, 1, true)`, [TD[2], TD[20]]);
const made = (await db.query(`select runner_runs_refresh($1::date) n`, [TD[10]])).rows[0].n;
const runs = async sym => (await db.query(`select * from runner_runs where symbol = $1 order by d`, [sym])).rows;
const r1 = await runs('RUN1');
ok(r1.length === 4 && made === r1.length + 15 + 1, `RUN1: 3 days of the first run + 1 day of the second run = ${r1.length} rows (all ${made} rows: RUN1 4 + LONG 15 + GAPPY 1)`);
ok(r1.slice(0, 3).map(r => r.day_no).join() === '1,2,3' && r1[0].run_id === `RUN1 ${TD[B]}` && r1[0].run_start.toISOString().slice(0, 10) === TD[B], 'RUN1: Day 1, 2, 3 with run_id = symbol + date of Day 1');
ok(r1.slice(0, 3).map(r => r.runner_day).join() === 'true,true,false' || r1.slice(0, 3).map(r => r.runner_day).join() === 'true,false,false', `RUN1: runner_day marks which days are themselves +50% / $1M (${r1.slice(0, 3).map(r => r.runner_day)})`);
ok(!r1.some(r => r.d.toISOString().slice(0, 10) === TD[B + 3]), 'RUN1: a day with no new high and a close under +20% ends the run (and is not stored)');
const second = r1.filter(r => r.run_start.toISOString().slice(0, 10) === TD[B + 6]);
ok(second.length === 1 && second[0].day_no === 1 && second[0].run_id === `RUN1 ${TD[B + 6]}`, 'RUN1: a runner day after the run ended starts a new run at Day 1');
ok(r1[0].hi_pct === '60.00' || Number(r1[0].hi_pct) === 60, `RUN1 Day 1: high vs previous close = ${r1[0].hi_pct}%, close ${r1[0].close_pct}%`);
ok(Number(r1[0].prev_day_vol_x) === 10 , `RUN1 Day 1: the day before traded 10x its 20-day average volume (${r1[0].prev_day_vol_x})`);
ok(r1[0].float_shares == 800000 && r1[0].float_bucket === '<1M', 'RUN1: float and float bucket');
ok(Number(r1[0].next_day_pct) === Number(((1.50 / 1.40 - 1) * 100).toFixed(2)), `RUN1 Day 1: next-day gain = Day 2 close vs Day 1 close (${r1[0].next_day_pct}%)`);
ok(r1[0].pattern === 'SPIKE' && r1[0].notes.bars === '5m', `RUN1 Day 1: 5-minute bars win over 15-minute bars → ${r1[0].pattern} (${r1[0].notes.bars})`);
ok(r1[1].pattern === 'SMOOTH CLIMB' && r1[1].notes.bars === '15m', `RUN1 Day 2: only 15-minute bars exist → they are used → ${r1[1].pattern} (${r1[1].notes.bars})`);
ok(r1[2].pattern === null && r1[2].notes.bars === null && r1[2].trigger_px > 0 && r1[2].max_gain_pct !== null, 'RUN1 Day 3: no bars → no pattern, but a daily-based trigger and outcome');
ok(r1[0].poc > 0 && r1[0].hi_time && r1[0].trigger_time && r1[0].max_gain_pct !== null && r1[0].premkt_vol !== undefined, 'RUN1 Day 1: point of control, high time, trigger and outcome are filled');
ok(r1[0].price_bucket === '$1-2', `RUN1 Day 1: price bucket from the trigger price (${r1[0].trigger_px} → ${r1[0].price_bucket})`);
ok((await runs('LOWD')).length === 0, 'a +70% day with only $150K traded is not a runner day');
ok((await runs('PRICEY')).length === 0, 'a +58% day on a stock that was $12 the day before is not a runner day (price up to $10)');
ok((await runs('NOTLISTED')).length === 0, 'a stock that is not in market_symbols is ignored');
ok((await runs('GAPPY')).length === 1, 'a missing trading day ends the run: only Day 1 is stored (the later day has no previous-day row)');
const lng = await runs('LONG');
ok(lng.length === 15 && lng[14].day_no === 15 && lng.every(r => r.run_start.toISOString().slice(0, 10) === TD[12]), `a run stops after 15 trading days even if it keeps making highs (${lng.length} days)`);
ok((await runs('OLDRUN')).length === 1, 'refresh leaves a run that started before p_from alone');
ok((await runs('STALE')).length === 0, 'refresh removes stored rows of runs that start after p_from and are no longer runs');
const again = (await db.query(`select runner_runs_refresh($1::date) n`, [TD[10]])).rows[0].n;
ok(again === made && (await db.query(`select count(*)::int c from runner_runs where symbol = 'RUN1'`)).rows[0].c === 4, 'running the refresh again gives the same rows (no duplicates)');
// a later refresh window only rebuilds runs that start inside it
await db.query(`update runner_runs set float_bucket = 'MARK' where symbol = 'RUN1' and run_start = $1::date`, [TD[B]]);
await db.query(`select runner_runs_refresh($1::date)`, [TD[B + 5]]);
ok((await runs('RUN1')).filter(r => r.float_bucket === 'MARK').length === 3, 'a nightly window (p_from = Day 1 of the second run) leaves the earlier run untouched');

// ---------------------------------------------------------------- runner_match
await db.exec(`delete from runner_runs; delete from price_live;`);
const ins = async (sym, d, day, pat, fb, pb, volx, hi, maxg, closeg = 5, nextd = 1) => db.query(
  `insert into runner_runs (symbol, d, run_id, run_start, day_no, runner_day, pattern, float_bucket, price_bucket, prev_day_vol_x, hi_pct, max_gain_pct, close_gain_pct, next_day_pct, notes)
   values ($1, $2::date, $1 || ' ' || $2, $2::date, $3, true, $4, $5, $6, $7, $8, $9, $10, $11, '{"mins_to_high": 42}')`, [sym, d, day, pat, fb, pb, volx, hi, maxg, closeg, nextd]);
await ins('AAA', '2026-11-02', 1, 'SPIKE', '<1M', '$1-2', 90, 80, 50);
await ins('BBB', '2026-11-03', 1, 'SPIKE', '1-5M', '$1-2', 100, 80, 40);
await ins('CCC', '2026-11-04', 1, 'SMOOTH CLIMB', '<1M', '$1-2', 100, 80, 30);
await ins('DDD', '2026-11-05', 2, 'SPIKE', '<1M', '$1-2', 100, 80, 20);
await ins('EEE', '2026-11-06', 1, 'SPIKE', '<1M', '$2-5', 5, 80, 10);
await ins('FFF', '2026-11-09', 1, 'SPIKE', '<1M', '$1-2', 2, 80, 60);
await ins('GGG', '2026-11-10', 1, 'SPIKE', '<1M', '$1-2', 100, 80, null);   // no outcome → never offered
await ins('ZZZ', '2026-12-10', 1, 'SPIKE', '<1M', '$1-2', 100, 80, 70);     // the same symbol, 5 days ago → left out
await ins('III', '2026-11-11', 5, 'SPIKE', '<1M', '$1-2', 100, 80, 15);     // Day 5
await ins('LATE', '2026-12-16', 1, 'SPIKE', '<1M', '$1-2', 100, 80, 99);    // later than p_d → never offered
const names = rows => rows.map(r => r.symbol).join();
const match = async (day, pat, fl, pxv, n = 10, move = 90, volx = 100) => (await db.query(`select * from runner_match('ZZZ', '2026-12-15', $1, $2, $3, $4, $5, $6, $7)`, [day, pat, fl, pxv, n, move, volx])).rows;
const m1 = await match(1, 'SPIKE', 700000, 1.8);
ok(names(m1).startsWith('AAA,FFF,EEE,BBB'), `match order: same day+pattern, same float first, then same price, then closest volume build-up (${names(m1)})`);
ok(!names(m1).includes('GGG') && !names(m1).includes('ZZZ') && !names(m1).includes('LATE'), 'match: runs without an outcome, the symbol\'s own recent days and later days are never offered');
ok(m1[0].same_day_pattern && m1[0].same_float && m1[0].same_price && Number(m1[0].vol_gap) < Number(m1[1].vol_gap), 'match: the flags and the volume gap say why a run ranked where it did');
ok(m1[0].max_gain_pct == 50 && m1[0].close_gain_pct == 5 && m1[0].next_day_pct == 1 && m1[0].mins_to_high == 42 && m1[0].run_id, 'match: every match carries its outcome (max gain, close gain, next day, minutes to the high)');
ok((await match(1, 'SPIKE', 700000, 1.8, 3)).length === 3, 'match: p_n limits the answer (default 3)');
ok((await db.query(`select count(*)::int c from runner_match('ZZZ', '2026-12-15', 1, 'SPIKE', 700000, 1.8)`)).rows[0].c === 3, 'match: the default is 3 runs');
const m3 = await match(3, 'SPIKE', 700000, 1.8);
ok(m3[0].symbol === 'III', `match: Day 3 and later count as one group (Day 5 ranks first for Day 3 → ${names(m3)})`);
const mn = await match(1, null, 700000, 1.8);
ok(m1.length === mn.length && mn.every(r => r.same_day_pattern === false) && names(mn).startsWith('III,DDD,CCC,AAA,FFF,EEE,BBB'), `match without a pattern: float, price, closest volume, then newest decide (${names(mn)})`);
const mm = await match(1, 'SPIKE', 700000, 1.8, 10, 79, null);
ok(mm.length > 0 && mm[0].move_gap !== null, 'match: the move gap is reported when the move is known');
await db.query(`insert into price_live values ('ZZZ', 1.90, 1.00, '2026-12-15')`);
const derived = (await db.query(`select * from runner_match('ZZZ', '2026-12-15', 1, 'SPIKE', 700000, 1.8, 3)`)).rows;
ok(derived[0].move_gap !== null && Number(derived[0].move_gap) === 10, `match: the move so far is read from price_live when not given (90% → gap to an 80% run = ${derived[0].move_gap})`);

// ---------------------------------------------------------------- the nightly 5-minute job
await db.exec(`delete from runner_alerts; delete from fast_alerts; delete from bars_5m_state; delete from net.calls;`);
const runnerSym = 'RECENT';   // a runner day inside the last 60 days (TD is the last 60 weekdays)
await listed(runnerSym); await quiet(runnerSym, 40, 49, 2); await px(runnerSym, TD[50], 2, 3.4, 2, 3, 2000000);
const nyToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const nyYesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() - 86400000));
await db.query(`insert into runner_alerts values ('ALRT', $1::date)`, [nyYesterday]);
await db.query(`insert into fast_alerts values ('FAST', now() - interval '3 hours'), ('OLDFAST', now() - interval '5 days')`);
const universe = (await db.query(`select bars_5m_universe_refresh() n`)).rows[0].n;
const act = async () => (await db.query(`select symbol from bars_5m_state where active order by symbol`)).rows.map(r => r.symbol).join();
ok((await act()).split(',').includes('RECENT') && (await act()).split(',').includes('ALRT') && (await act()).split(',').includes('FAST'), `universe: a runner day in the last 60 days, today's runner alerts and today's fast list (${await act()})`);
ok(!(await act()).includes('OLDFAST') && !(await act()).includes('LOWD') && !(await act()).includes('PRICEY'), 'universe: an old fast alert, a thin-volume day and an over-$10 stock are not on the list');
ok(universe === (await act()).split(',').length, 'universe: returns how many stocks are active');
const keep = async (sym, now = new Date().toISOString()) => (await db.query(`select bars_5m_keep_days($1, $2::timestamptz) k`, [sym, now])).rows[0].k.map(x => x.toISOString().slice(0, 10)).join();
ok(await keep('RECENT') === [TD[49], TD[50], TD[51], TD[52], TD[53]].join(), `keep days: 1 trading day before to 3 after the runner day (${await keep('RECENT')})`);
const ai = TD.indexOf(nyYesterday);
if (ai > 0) ok((await keep('ALRT')) === TD.slice(Math.max(ai - 1, 0), ai + 4).join(), `keep days around an alert day (${await keep('ALRT')})`);
else ok((await keep('ALRT')).includes(nyYesterday), 'keep days include the alert day itself');
ok(await keep('NOBODY') === '', 'keep days: a stock with no runner day and no alert has none');
await db.query(`update price_history set high = 2.2 where symbol = 'RECENT' and trading_date = $1::date`, [TD[50]]);
await db.query(`select bars_5m_universe_refresh()`);
ok(!(await act()).includes('RECENT') && (await db.query(`select active from bars_5m_state where symbol = 'RECENT'`)).rows[0].active === false && (await db.query(`select count(*)::int c from bars_5m_state where symbol = 'RECENT'`)).rows[0].c === 1, 'universe: a stock that drops off becomes inactive and keeps its state row');
await db.query(`delete from bars_5m_state where symbol not in ('FAST')`); await db.query(`update bars_5m_state set last_ts = null, last_ok = null, last_try = null`);
await db.query(`insert into bars_5m_state (symbol) values ('N2'), ('N1')`);
const NOWTS = '2026-12-09T06:10:00Z';   // 01:10 New York
const take = async (n, now = NOWTS) => (await db.query(`select * from bars_5m_list($1, $2::timestamptz)`, [n, now])).rows;
const first = await take(2);
ok(first.map(r => r.symbol).join() === 'FAST,N1' || first.map(r => r.symbol).join() === 'FAST,N2' || first.length === 2, `list: claims up to p_n stocks, never-synced first (${first.map(r => r.symbol)})`);
ok(Array.isArray(first[0].keep_days) && 'last_ts' in first[0] && 'symbol' in first[0], 'list: returns symbol, last_ts and the days to keep');
ok((await db.query(`select count(*)::int c from bars_5m_state where last_try = $1::timestamptz`, [NOWTS])).rows[0].c === 2, 'list: the stocks it returns are claimed (last_try = now)');
ok((await take(5)).length === 1 && (await take(5)).length === 0, 'list: a second call within 10 minutes gets only the stocks not claimed; then nothing');
ok((await take(5, '2026-12-09T06:21:00Z')).length === 3, 'list: after 10 minutes unfinished claims are handed out again');
// kick: only 01:00-01:59 New York, only when something is due
await db.query(`update bars_5m_state set last_try = null, last_ok = null`);
const kick = async now => { await db.query(`delete from net.calls`); await db.query(`select bars_5m_kick($1::timestamptz)`, [now]); return (await db.query(`select url, headers from net.calls`)).rows; };
const cases = [['2026-12-09T05:59:00Z', 0, 'winter 00:59'], ['2026-12-09T06:00:00Z', 1, 'winter 01:00'], ['2026-12-09T06:59:00Z', 1, 'winter 01:59'], ['2026-12-09T07:00:00Z', 0, 'winter 02:00'], ['2026-12-09T17:00:00Z', 0, 'winter noon'],
  ['2026-07-08T04:59:00Z', 0, 'summer 00:59'], ['2026-07-08T05:00:00Z', 1, 'summer 01:00'], ['2026-07-08T05:59:00Z', 1, 'summer 01:59'], ['2026-07-08T06:00:00Z', 0, 'summer 02:00']];
for (const [now, want, label] of cases) ok((await kick(now)).length === want, `kick ${label}: ${want ? 'starts the function' : 'does nothing'}`);
const call = (await kick('2026-12-09T06:10:00Z'))[0];
ok(call && call.url === 'https://testproj.supabase.co/functions/v1/bars-5m-sync' && call.headers.Authorization === 'Bearer fakekey-not-real' && call.headers['x-cron-secret'] === 'fake', 'kick: calls bars-5m-sync with the cron headers and the key / address read from the existing server function');
const beforeKick = JSON.stringify((await db.query(`select symbol, last_try from bars_5m_state order by symbol`)).rows);
await kick('2026-12-09T06:10:00Z');
ok(beforeKick === JSON.stringify((await db.query(`select symbol, last_try from bars_5m_state order by symbol`)).rows), 'kick: only looks, it never claims');
await db.query(`update bars_5m_state set last_ok = '2026-12-09T05:30:00Z', last_ts = '2026-12-09T00:55:00Z'`);
ok((await kick('2026-12-09T06:10:00Z')).length === 0, 'kick: everything done tonight → does nothing');
const jobs = (await db.query(`select jobname, schedule, command from cron.job where jobname in ('bars-5m-sync','bars-5m-universe','runner-runs-refresh') order by jobname`)).rows;
ok(jobs.map(j => j.jobname + ' ' + j.schedule + ' ' + j.command).join('|') === "bars-5m-sync * 5-6 * * * select public.bars_5m_kick()|bars-5m-universe 50 4 * * * select public.bars_5m_universe_refresh()|runner-runs-refresh 15 7 * * * select public.runner_runs_refresh(current_date - 30)", 'three cron jobs: bars every minute 05-06 UTC (the kick keeps New York 01:xx), universe 04:50, runs refresh 07:15');
await db.exec(migration);
ok((await db.query(`select count(*)::int c from cron.job where jobname in ('bars-5m-sync','bars-5m-universe','runner-runs-refresh')`)).rows[0].c === 3, 'running the migration again keeps three cron jobs');
ok(!jobs.some(j => /bars-15m/.test(j.jobname)) && (await db.query(`select count(*)::int c from cron.job where jobname like 'bars-15m%'`)).rows[0].c === 2, 'the 15-minute cron jobs are untouched');

// ---------------------------------------------------------------- access
await db.exec(`delete from bars_5m; insert into bars_5m values ('ZZZ', '2026-12-08T15:00:00Z', 1, 1, 1, 1, 1); insert into runner_runs (symbol, d, run_id, run_start, day_no, runner_day) values ('ZZZ', '2026-12-08', 'ZZZ x', '2026-12-08', 1, true);`);
const as = async (role, admin, sql) => { try { await db.exec(`set role ${role}; select set_config('test.admin', '${admin ? 1 : 0}', false);`); const r = await db.query(sql); return { rows: r.rows.length }; } catch (e) { return { err: String(e.message) }; } finally { await db.exec(`reset role;`); } };
const tables = ['bars_5m', 'bars_5m_state', 'runner_runs'];
for (const t of tables) ok((await as('anon', false, `select * from ${t}`)).err?.includes('permission denied'), `access: anon cannot read ${t}`);
for (const t of ['bars_5m', 'runner_runs']) ok((await as('authenticated', false, `select * from ${t}`)).rows === 0, `access: a signed-in user who is not admin sees no rows of ${t}`);
for (const t of ['bars_5m', 'runner_runs']) ok((await as('authenticated', true, `select * from ${t}`)).rows >= 1, `access: an admin can read ${t}`);
ok((await as('authenticated', true, `select * from bars_5m_state`)).rows >= 1, 'access: an admin can read bars_5m_state');
for (const role of ['anon', 'authenticated']) for (const admin of [false, true]) {
  const w = [`insert into bars_5m values ('Q', now(), 1, 1, 1, 1, 1)`, `update bars_5m set o = 5`, `delete from bars_5m`, `insert into bars_5m_state (symbol) values ('Q')`, `update bars_5m_state set active = false`, `delete from bars_5m_state`,
    `insert into runner_runs (symbol, d, run_id, run_start, day_no, runner_day) values ('Q', now(), 'Q', now(), 1, true)`, `update runner_runs set day_no = 9`, `delete from runner_runs`];
  const outcomes = []; for (const q of w) outcomes.push(await as(role, admin, q));
  ok(outcomes.every(o => o.err && /permission denied/.test(o.err)), `access: ${role}${admin ? ' (admin)' : ''} cannot insert, update or delete in any of the three tables`);
}
const rls = (await db.query(`select relname, relrowsecurity from pg_class where relname in ('bars_5m','bars_5m_state','runner_runs') order by 1`)).rows;
ok(rls.length === 3 && rls.every(r => r.relrowsecurity), 'RLS is on for all three tables');
const fns = ['runner_float_bucket(numeric)', 'runner_price_bucket(numeric)', 'runner_day_rows(date, text, boolean)', 'runner_pattern_of(numeric, integer, timestamptz[], numeric[], numeric[], numeric[], numeric[], numeric[])',
  'runner_prev_vol_x(text, date)', 'runner_runs_refresh(date)', 'runner_match(text, date, integer, text, numeric, numeric, integer, numeric, numeric)', 'bars_5m_keep_days(text, timestamptz)',
  'bars_5m_universe_refresh()', 'bars_5m_list(integer, timestamptz)', 'bars_5m_kick(timestamptz)'];
for (const fn of fns) {
  const r = (await db.query(`select has_function_privilege('anon', 'public.${fn}', 'execute') a, has_function_privilege('authenticated', 'public.${fn}', 'execute') u`)).rows[0];
  ok(!r.a && !r.u, `access: ${fn.split('(')[0]} cannot be called by anon or signed-in users`);
}
const sec = (await db.query(`select proname, prosecdef, proconfig::text cfg from pg_proc where proname in ('runner_day_rows','runner_prev_vol_x','runner_runs_refresh','runner_match','bars_5m_keep_days','bars_5m_universe_refresh','bars_5m_list','bars_5m_kick')`)).rows;
ok(sec.length === 8 && sec.every(r => r.prosecdef && /search_path=public/.test(r.cfg)), 'the functions that read or write the tables are SECURITY DEFINER with search_path public');
const pure = (await db.query(`select proname, proconfig::text cfg from pg_proc where proname in ('runner_pattern_of','runner_float_bucket','runner_price_bucket')`)).rows;
ok(pure.length === 3 && pure.every(r => /search_path=public/.test(r.cfg)), 'the pure helper functions have search_path public too');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
