// STEP 290: which stocks news-check does next (migration 20261249, NOT applied to the real database), in an in-memory Postgres (PGlite).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261249_news_button_coverage.sql', import.meta.url), 'utf8');
ok(!/https?:\/\/|api_key|Bearer |eyJ|\bsb_/i.test(migration), 'the migration has no address, key or secret');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
// the live scan is stood in for by a table of movers; the clock is fixed by replacing now() for the function
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema cron; create table cron.job (name text primary key, schedule text, command text);
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ insert into cron.job values (a, b, c) on conflict (name) do update set schedule = excluded.schedule; select 1::bigint $f$;
  create table movers (symbol text, chg numeric);
  create function public.jr_live_scan(p_n int, p_chg_mode text, p_chg numeric, p_min_dollars numeric, p_min_shares numeric)
    returns table(symbol text, chg numeric) language sql stable as $f$ select symbol, chg from movers $f$;
  create table single_pattern (symbol text); create table sp_compare (symbol text); create table sp_live_state (key text, hits int);
  create table user_watchlist (symbol text); create table sp_user_watchlist (user_id int, symbol text); create table jr_watch (user_id int, symbol text);
  create table market_symbols (symbol text primary key, name text);
  create table sp_news (symbol text primary key, checked_at timestamptz);
  create schema t; create table t.clock (at timestamptz);
  insert into t.clock values ('2026-12-09 12:00 America/New_York');
  create function t.now() returns timestamptz language sql stable as $f$ select at from t.clock $f$;
`);
await db.exec(migration.replace("set search_path to 'public'", 'set search_path to t, public, pg_catalog'));
await db.exec(`
  insert into movers values ('NEWMOV', 40), ('BIGMOV', 90), ('STALEMOV', -12), ('FRESHMOV', 8);
  insert into single_pattern values ('SPOLD'), ('SPFRESH');
  insert into user_watchlist values ('WLNEW'), ('wlnew'), ('WLOLD'), ('WLFRESH'), ('not a ticker'), ('FRESHMOV');
  insert into sp_user_watchlist values (1, 'OTHERWL'); insert into jr_watch values (2, 'JRONLY');
  insert into market_symbols values ('NEWMOV', 'New Mover Inc');
  insert into sp_news select s, t.now() - a::interval from (values ('STALEMOV','16 min'), ('FRESHMOV','5 min'), ('SPOLD','50 min'), ('SPFRESH','10 min'),
    ('WLOLD','25 hours'), ('WLFRESH','3 hours')) v(s, a);
`);
const queue = async (n = 100) => (await db.query(`select * from public.sp_news_queue(${n})`)).rows;
let q = await queue();
const syms = q.map(r => r.symbol).join(',');
ok(syms === 'BIGMOV,NEWMOV,STALEMOV,SPOLD,JRONLY,OTHERWL,WLNEW,WLOLD', `order: new movers (biggest first), movers 15+ min old, Single Pattern 40+ min, then Watchlists, never-checked first (${syms})`);
ok(q.find(r => r.symbol === 'NEWMOV').name === 'New Mover Inc', 'the company name comes along for headline matching');
ok((await queue(2)).map(r => r.symbol).join(',') === 'BIGMOV,NEWMOV', 'the run limit keeps the movers');
await db.exec(`update t.clock set at = '2026-12-09 21:00 America/New_York'`);
q = await queue();
ok(!q.some(r => ['BIGMOV', 'NEWMOV'].includes(r.symbol)), 'after 8 PM movers are not pulled in');
await db.exec(`update t.clock set at = '2026-12-12 12:00 America/New_York'`);
ok(!(await queue()).some(r => r.symbol === 'BIGMOV'), 'nor on a Saturday');
const acl = (await db.query(`select has_function_privilege('anon', 'public.sp_news_queue(integer)', 'execute') a, has_function_privilege('authenticated', 'public.sp_news_queue(integer)', 'execute') u, has_function_privilege('service_role', 'public.sp_news_queue(integer)', 'execute') s`)).rows[0];
ok(!acl.a && !acl.u && acl.s, 'only the server can read the queue (it sees every user\'s Watchlist)');
await db.exec(migration.replace("set search_path to 'public'", 'set search_path to t, public, pg_catalog'));
const jobs = (await db.query('select name, schedule from cron.job order by name')).rows;
ok(jobs.length === 2 && jobs.every(j => j.schedule.startsWith('*/5 ')), 'safe to run twice; the two weekday jobs run every 5 minutes');
process.exit(fails ? 1 : 0);
