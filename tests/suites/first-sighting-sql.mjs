// STEP 302: faster promotion around the close and in pre-market (migration 20261253, NOT applied to the real database), in an in-memory Postgres (PGlite).
// Made-up symbols only. The clock is fixed by putting a stand-in now() in front of the real one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261253_first_sighting.sql', import.meta.url), 'utf8');
ok(!/https?:\/\/|api_key|Bearer |eyJ|\bsb_|password|net\.http/i.test(migration), 'the migration has no address, key or secret and calls no outside service');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema cron; create table cron.job (name text primary key, schedule text, command text);
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ insert into cron.job values (a, b, c) on conflict (name) do update set schedule = excluded.schedule, command = excluded.command; select 1::bigint $f$;
  insert into cron.job values ('fast-promote-a', '2-59/5 8-23 * * 1-5', 'select public.fast_promote()'), ('fast-promote-b', '2-59/5 0 * * 2-6', 'select public.fast_promote()');
  create schema t; create table t.clock (at timestamptz);
  create function t.now() returns timestamptz language sql stable as $f$ select at from t.clock $f$;
  set search_path = t, public, pg_catalog;
  create table public.price_live (symbol text primary key, price numeric, volume bigint, updated_at timestamptz, market_state text, ext_price numeric);
  create table public.market_live (symbol text primary key, price numeric, volume bigint, updated_at timestamptz, market_state text, ext_price numeric);
  create table public.fast_prev5 (symbol text primary key, px numeric, at timestamptz);
  create table public.fast_watch (symbol text primary key, added_at timestamptz default now(), last_move_at timestamptz default now(), reason text);
  create table public.vol_accum (symbol text primary key, d date, px numeric, pct numeric, updated_at timestamptz);
`);
const setClock = ny => db.exec(`update t.clock set at = '${ny} America/New_York'`);
await db.exec(`insert into t.clock values ('2026-12-09 16:05 America/New_York')`);
await db.exec(migration.replace(/set search_path = public/g, 'set search_path = t, public, pg_catalog'));
const tick = async ny => { await setClock(ny); return (await db.query(`select public.fast_promote_quick_tick(t.now()) r`)).rows[0].r; };
const list = async () => (await db.query(`select symbol, reason from fast_watch order by symbol`)).rows;
const reset = () => db.exec(`truncate price_live, market_live, fast_prev5, fast_watch, vol_accum`);
const seed = async (ny = '2026-12-09 16:05') => {
  await setClock(ny);   // the readings are "1 minute old" at THIS time
  await reset();
  await db.exec(`
    insert into price_live values ('SLOW', 1.00, 5000000, t.now() - interval '1 minute', 'POST', 1.001), ('JUMP', 1.00, 5000000, t.now() - interval '1 minute', 'POST', 1.20);
    insert into fast_prev5 values ('SLOW', 1.00, t.now() - interval '4 minutes'), ('JUMP', 1.00, t.now() - interval '4 minutes');
    insert into vol_accum values ('VOLUP', t.now()::date, 2.5, 22, t.now() - interval '1 minute'), ('VOLDN', t.now()::date, 1.0, -17, t.now() - interval '2 minutes'),
      ('SMALLMV', t.now()::date, 2.5, 9, t.now() - interval '1 minute'), ('OLDMV', t.now()::date, 2.5, 30, t.now() - interval '10 minutes'),
      ('PENNY', t.now()::date, 0.05, 40, t.now() - interval '1 minute'), ('YESTMV', t.now()::date - 1, 2.5, 40, t.now() - interval '1 minute');
    insert into fast_watch (symbol, reason) values ('ALARMED', 'alarm');`);
};

// inside the windows, on a minute the old jobs do not run
await seed();
let r = await tick('2026-12-09 16:05');
ok(r.ran === true, '4:05 PM Wednesday: runs');
let l = (await list()).map(x => x.symbol).join();
ok(l === 'ALARMED,JUMP,VOLDN,VOLUP', `a stock that jumped (price) and the volume run's 15%+ movers (up and down) are put on the 1-minute list; a small mover, an old reading, a penny and yesterday's are not (${l})`);
ok((await list()).find(x => x.symbol === 'VOLUP').reason === 'mover 22% (volume run)', 'the reason says where it came from');
ok((await db.query(`select count(*)::int c from fast_prev5 where at < t.now() - interval '3 minutes'`)).rows[0].c === 2, 'the 5-minute snapshot is left as it was');
// the old jobs' minute: only the movers part
await seed('2026-12-09 16:07'); r = await tick('2026-12-09 16:07');
l = (await list()).map(x => x.symbol).join();
ok(r.ran === true && l === 'ALARMED,VOLDN,VOLUP', `minute :07 (the old job runs then): only the volume-run part, no price part (${l})`);
// window edges, New York time, summer and winter
for (const [ny, want] of [['2026-12-09 15:54', false], ['2026-12-09 15:55', true], ['2026-12-09 16:31', true], ['2026-12-09 18:30', true], ['2026-12-09 19:55', true], ['2026-12-09 20:00', true], ['2026-12-09 20:01', false], ['2026-12-09 03:59', false], ['2026-12-09 04:00', true],
  ['2026-12-09 09:35', true], ['2026-12-09 09:36', false], ['2026-12-09 12:00', false], ['2026-07-15 15:56', true], ['2026-07-15 19:15', true], ['2026-07-15 20:05', false], ['2026-07-15 09:34', true], ['2026-07-15 11:00', false],
  ['2026-12-12 16:05', false], ['2026-12-13 05:00', false]]) {   // the last two: Saturday, Sunday
  await seed(ny); const x = await tick(ny); ok(x.ran === want, `${ny}: ${want ? 'runs' : 'does nothing'}`);
  if (!want) ok((await list()).length === 1, `${ny}: nothing was added to the list`);
}
// already on the list
await seed(); await db.exec(`insert into fast_watch (symbol, reason) values ('VOLUP', 'moved 1 in 5 min')`);
await tick('2026-12-09 16:05'); ok((await list()).find(x => x.symbol === 'VOLUP').reason === 'moved 1 in 5 min', 'a stock already on the list keeps its reason');
await seed(); await db.exec(`update fast_watch set reason = 'alarm'`); await db.exec(`insert into price_live values ('ALARMED', 1, 5000000, t.now(), 'POST', 1.5); insert into fast_prev5 values ('ALARMED', 1, t.now() - interval '4 minutes')`);
await tick('2026-12-09 16:05'); ok((await list()).find(x => x.symbol === 'ALARMED').reason === 'alarm', 'a stock pinned by an alarm stays pinned');
// the cron jobs
const jobs = (await db.query(`select name, schedule from cron.job order by name`)).rows;
ok(jobs.length === 8 && jobs.filter(j => j.name.startsWith('fast-promote-q-')).length === 6, 'six new jobs, the two old ones are still there');
ok(jobs.find(j => j.name === 'fast-promote-a').schedule === '2-59/5 8-23 * * 1-5' && jobs.find(j => j.name === 'fast-promote-b').schedule === '2-59/5 0 * * 2-6', 'the old every-5-minutes jobs are not changed');
// every cron minute (the evening after midnight UTC counts as the next calendar day's hour 0)
// every cron minute of a weekday, summer and winter: which minutes of the two windows are covered by the new jobs
const matches = (field, v) => field === '*' ? true : field.split(',').some(p => { const m = p.match(/^(\d+)-(\d+)$/); return m ? v >= +m[1] && v <= +m[2] : +p === v; });
const covered = (utcH, utcM) => jobs.filter(j => j.name.startsWith('fast-promote-q-')).some(j => { const [mi, h] = j.schedule.split(' '); return matches(h, utcH) && matches(mi, utcM); });
for (const [label, off] of [['summer (UTC-4)', 4], ['winter (UTC-5)', 5]]) {
  let missing = 0;
  for (let m = 15 * 60 + 55; m <= 20 * 60; m++) if (!covered(Math.floor(((m + off * 60) % 1440) / 60), (m + off * 60) % 60)) missing++;
  for (let m = 4 * 60; m <= 9 * 60 + 35; m++) if (!covered(Math.floor(((m + off * 60) % 1440) / 60), (m + off * 60) % 60)) missing++;
  ok(missing === 0, `${label}: every minute of both windows is covered by a job`);
}
let extra = 0; for (let h = 0; h < 24; h++) for (let m = 0; m < 60; m++) if (covered(h, m)) extra++;
ok(extra < 800, `the six jobs fire ${extra} times a weekday (the function exits at once outside the windows)`);
// who may run it
for (const f of ['fast_promote_movers()', 'fast_promote_quick()', 'fast_promote_quick_tick(timestamptz)'])
  for (const role of ['anon', 'authenticated']) ok(!(await db.query(`select has_function_privilege('${role}', 'public.${f}', 'execute') p`)).rows[0].p, `${role} cannot run ${f}`);
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
