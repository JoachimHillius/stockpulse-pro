// Migration 20261228 (not applied to the real database): run in an in-memory Postgres (PGlite) on made-up data.
//  A) the new sp_options_flow_run gives the same jsonb as the old one;  B) float_sync_list lists market stocks that still have no market cap.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261228_flow_speed_mcap_fill.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https?:\/\/[a-z0-9]{10,}\.supabase|api[_-]?key|secret|password/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role service_role; create role authenticated; create role anon;
  create table public.omen_flow (symbol text, trading_date date, cp text, size text);
  create table public.runner_alerts (symbol text, d date);
  create table public.phase_cache (symbol text);
  create table public.fast_watch (symbol text);
  create table public.market_symbols (symbol text primary key);
  create table public.symbol_float (symbol text primary key, float_shares numeric, shares_out numeric, updated_at timestamptz default now(), error text);
  -- the version in the database today (what the migration replaces)
  create function public.sp_options_flow_run_old(p_syms text[]) returns jsonb language sql stable security definer as $$
    with f as (select symbol, trading_date, cp, nullif(regexp_replace(size, '[^0-9.]', '', 'g'), '')::numeric sz
               from omen_flow where symbol = any(p_syms)),
    last as (select symbol, max(trading_date) d from f group by symbol)
    select coalesce(jsonb_object_agg(l.symbol, jsonb_build_object('d', l.d, 'contracts', s.c, 'calls', s.calls, 'puts', s.puts, 'trades', s.n)), '{}'::jsonb)
    from last l cross join lateral (select sum(sz) c, sum(sz) filter (where cp ilike 'c%') calls, sum(sz) filter (where cp ilike 'p%') puts, count(*) n
                                    from f where f.symbol = l.symbol and f.trading_date = l.d) s; $$;
  create function public.sp_options_flow_run(p_syms text[]) returns jsonb language sql stable security definer as $$ select null::jsonb $$;
  revoke all on function public.sp_options_flow_run(text[]) from public; grant execute on function public.sp_options_flow_run(text[]) to service_role;
  create function public.float_sync_list(p_n int default 60) returns table(symbol text) language sql stable security definer set search_path to 'public' as $$
    select s from (select symbol s, 1 pri from runner_alerts where d = (now() at time zone 'America/New_York')::date
      union all select symbol, 2 from phase_cache union all select symbol, 3 from fast_watch) x
    where not exists (select 1 from symbol_float f where f.symbol = x.s and f.updated_at > now() - case when f.float_shares is null then interval '1 day' else interval '7 days' end)
    group by s order by min(pri), s limit p_n $$;
  revoke all on function public.float_sync_list(int) from public; grant execute on function public.float_sync_list(int) to service_role;`);

// ---- A: made-up flow: several dates per symbol, calls and puts, messy sizes, a symbol with no flow
const flow = [['AAA', '2026-12-01', 'Call', '10'], ['AAA', '2026-12-03', 'Call', '1,200'], ['AAA', '2026-12-03', 'Put', '300'], ['AAA', '2026-12-03', 'call', '5'],
  ['BBB', '2026-12-02', 'Put', '40'], ['BBB', '2026-12-02', 'PUT', '60'], ['BBB', '2026-11-20', 'Call', '999'],
  ['CCC', '2026-12-04', 'C', '7'], ['CCC', '2026-12-04', 'P', 'n/a'], ['CCC', '2026-12-04', 'Call', '3.5'],
  ['DDD', '2026-12-05', 'Put', ''], ['OTHER', '2026-12-05', 'Call', '1']];
for (const r of flow) await db.query(`insert into omen_flow values ($1, $2::date, $3, $4)`, r);
const same = async syms => {
  const a = (await db.query(`select public.sp_options_flow_run_old($1::text[]) j`, [syms])).rows[0].j;
  await db.exec(migration);
  const b = (await db.query(`select public.sp_options_flow_run($1::text[]) j`, [syms])).rows[0].j;
  return { a, b };
};
const input = ['AAA', 'BBB', 'CCC', 'DDD', 'NOFLOW', 'AAA', 'BBB'];   // a symbol with no flow, duplicates in the input
const { a, b } = await same(input);
ok(JSON.stringify(a) === JSON.stringify(b), `new and old return identical jsonb (${Object.keys(b).join(',')})`);
ok(a.AAA.d === '2026-12-03' && a.AAA.contracts === 1505 && a.AAA.calls === 1205 && a.AAA.puts === 300 && a.AAA.trades === 3, 'sanity: AAA = last date only (12-03), 3 trades, calls 1205 / puts 300 (the old version agrees)');
ok(b.BBB.d === '2026-12-02' && b.BBB.puts === 100 && b.BBB.calls === null, 'BBB: only the latest day counts, puts only');
ok(!('NOFLOW' in b) && Object.keys(b).length === 4, 'a symbol with no flow is left out; a duplicate input symbol appears once');
const e = (await db.query(`select public.sp_options_flow_run('{}'::text[]) j, public.sp_options_flow_run(array['NOFLOW']) k`)).rows[0];
ok(JSON.stringify(e.j) === '{}' && JSON.stringify(e.k) === '{}', 'an empty list or only unknown symbols gives {} (like before)');
ok((await db.query(`select has_function_privilege('service_role', 'public.sp_options_flow_run(text[])', 'execute') s`)).rows[0].s === true
  && (await db.query(`select has_function_privilege('authenticated', 'public.sp_options_flow_run(text[])', 'execute') u`)).rows[0].u === false, 'the grants stay as they were (service_role only)');
const props = (await db.query(`select prosecdef, provolatile from pg_proc where proname = 'sp_options_flow_run'`)).rows[0];
ok(props.prosecdef === true && props.provolatile === 's', 'still SECURITY DEFINER and STABLE');
// many symbols
const many = Array.from({ length: 1500 }, (_, i) => 'S' + i); for (const s of many.slice(0, 300)) await db.query(`insert into omen_flow values ($1, '2026-12-01', 'Call', '5')`, [s]);
const big = (await db.query(`select public.sp_options_flow_run($1::text[]) j`, [many])).rows[0].j; const bigOld = (await db.query(`select public.sp_options_flow_run_old($1::text[]) j`, [many])).rows[0].j;
ok(Object.keys(big).length === 300 && JSON.stringify(big) === JSON.stringify(bigOld), '1,500 symbols (300 with flow): identical to the old version');

// ---- B: float list
const sym = (s, m) => db.query(`insert into market_symbols values ($1)`, [s]);
for (const s of ['RUN1', 'PHASE1', 'FAST1', 'NEWROW', 'HASCAP', 'FAILNEW', 'FAILOLD', 'ZEROOLD', 'AAAFIRST']) await sym(s);
await db.query(`insert into runner_alerts values ('RUN1', (now() at time zone 'America/New_York')::date)`);
await db.query(`insert into phase_cache values ('PHASE1')`); await db.query(`insert into fast_watch values ('FAST1')`);
const fl = (s, fs_, so, days, err) => db.query(`insert into symbol_float values ($1, $2, $3, now() - ($4 || ' days')::interval, $5)`, [s, fs_, so, String(days), err]);
await fl('HASCAP', 5e9, 6e9, 30, null);                   // has shares_out > 0 (even though old)
await fl('FAILNEW', null, null, 2, 'HTTP 404');           // failed 2 days ago: leave it alone
await fl('FAILOLD', null, null, 9, 'HTTP 404');           // failed 9 days ago: ask again
await fl('ZEROOLD', null, 0, 20, null);                   // shares_out 0, old: ask again
const list = async n => (await db.query(`select symbol from float_sync_list($1)`, [n])).rows.map(r => r.symbol);
const all = await list(60);
ok(all.slice(0, 3).join() === 'RUN1,PHASE1,FAST1', `runner, phase and fast symbols still come first (${all.slice(0, 3)})`);
ok(all.includes('NEWROW') && all.includes('AAAFIRST'), 'a market symbol with no float row is listed');
ok(!all.includes('HASCAP'), 'a market symbol with shares_out > 0 is not listed');
ok(!all.includes('FAILNEW'), 'a failed row less than 7 days old is not listed');
ok(all.includes('FAILOLD') && all.includes('ZEROOLD'), 'a failed row (or shares_out 0) older than 7 days is listed');
ok(all.join() === 'RUN1,PHASE1,FAST1,AAAFIRST,FAILOLD,NEWROW,ZEROOLD', `order: priorities 1-3, then priority 4 by name (${all})`);
ok((await list(2)).join() === 'RUN1,PHASE1' && (await list(5)).slice(3).join() === 'AAAFIRST,FAILOLD', 'the limit still applies; priority 4 only fills what is left of it');
// priorities 1-3 keep their freshness rule: a runner whose float was checked an hour ago is skipped, even though it has no shares_out
await fl('RUN2', null, null, 0, null); await sym('RUN2'); await db.query(`insert into runner_alerts values ('RUN2', (now() at time zone 'America/New_York')::date)`);
ok(!(await list(60)).includes('RUN2'), 'priorities 1-3 keep their own freshness rule (a runner checked within a day is skipped)');
const fp = (await db.query(`select prosecdef, provolatile, proconfig::text cfg from pg_proc where proname = 'float_sync_list'`)).rows[0];
ok(fp.prosecdef && fp.provolatile === 's' && /search_path=public/.test(fp.cfg), 'float_sync_list stays SECURITY DEFINER, STABLE, search_path public');
ok((await db.query(`select has_function_privilege('service_role', 'public.float_sync_list(int)', 'execute') s`)).rows[0].s && !(await db.query(`select has_function_privilege('authenticated', 'public.float_sync_list(int)', 'execute') u`)).rows[0].u, 'float_sync_list grants stay: service_role only');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
