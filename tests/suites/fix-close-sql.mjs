// STEP 261: migration 20261233 (not applied to the real database) run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261233_fix_close_1214.sql', import.meta.url), 'utf8');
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
    volume bigint, fetched_at timestamptz default now(), unique (symbol, trading_date));
  create table price_live (symbol text primary key, price numeric, volume bigint, quote_date date);
  create table sp_log (at timestamptz default now());
  create function public.refresh_single_pattern() returns integer language sql as $f$ insert into sp_log default values returning 1 $f$;
  insert into price_history (symbol, trading_date, open, high, low, close, volume) values
    ('XTLB', '2026-12-14', 1.88, 2.05, 1.80, 2.02, 100),     -- close 2.02 is intraday, the official close is 1.82 → below the stored low? no: low 1.80 ≤ 1.82, stays
    ('HIGH', '2026-12-14', 10, 11, 9.5, 10.5, 100),          -- official close 12 is above the stored high → high widens
    ('LOWW', '2026-12-14', 10, 11, 9.5, 10.5, 100),          -- official close 9 is below the stored low → low widens
    ('SAME', '2026-12-14', 10, 11, 9.5, 10.5, 100),          -- official close 10.52 is within 0.5% → untouched
    ('OLDQ', '2026-12-14', 10, 11, 9.5, 10.5, 100),          -- price_live quote is from another day → untouched
    ('ZERO', '2026-12-14', 10, 11, 9.5, 10.5, 100),          -- price 0 → untouched
    ('PREV', '2026-12-11', 10, 11, 9.5, 10.5, 100),          -- another trading day → untouched
    ('NOLV', '2026-12-14', 10, 11, 9.5, 10.5, 100);          -- no price_live row → untouched
  insert into price_live values ('XTLB', 1.82, 90, '2026-12-14'), ('HIGH', 12, 500, '2026-12-14'), ('LOWW', 9, 50, '2026-12-14'), ('SAME', 10.52, 100, '2026-12-14'),
    ('OLDQ', 8, 100, '2026-12-11'), ('ZERO', 0, 100, '2026-12-14'), ('PREV', 8, 100, '2026-12-14');
`);
const res = await db.exec(migration);
const rows = (await db.query(`select symbol, high, low, close, volume from price_history order by symbol`)).rows;
const r = s => rows.find(x => x.symbol === s);
const changed = res.find(x => x.fields?.some(f => f.name === 'rows_changed'))?.rows?.[0]?.rows_changed;
ok(Number(changed) === 3, `the migration reports 3 rows changed (${changed})`);
ok(Number(r('XTLB').close) === 1.82 && Number(r('XTLB').high) === 2.05 && Number(r('XTLB').low) === 1.8 && Number(r('XTLB').volume) === 100, 'XTLB: close 2.02 → 1.82 (the official close), high / low still contain it, volume not lowered (90 < 100)');
ok(Number(r('HIGH').close) === 12 && Number(r('HIGH').high) === 12 && Number(r('HIGH').volume) === 500, 'a close above the stored high widens the high, volume rises to the official 500');
ok(Number(r('LOWW').close) === 9 && Number(r('LOWW').low) === 9, 'a close below the stored low widens the low');
ok(['SAME', 'OLDQ', 'ZERO', 'PREV', 'NOLV'].every(s => Number(r(s).close) === 10.5), 'within 0.5%, an old quote, price 0, another day and no live row are all left alone');
ok(Number((await db.query('select count(*) c from sp_log')).rows[0].c) === 1, 'refresh_single_pattern() runs once afterwards');
const grants = (await db.query(`select has_function_privilege('anon', 'public.fix_close_for_day(date)', 'execute') a, has_function_privilege('authenticated', 'public.fix_close_for_day(date)', 'execute') u, has_function_privilege('service_role', 'public.fix_close_for_day(date)', 'execute') s`)).rows[0];
ok(!grants.a && !grants.u && grants.s, 'only service_role may run the repair function');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASS');
