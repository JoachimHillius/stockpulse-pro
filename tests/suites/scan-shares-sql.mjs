// STEP 257: migration 20261233 (not applied to the real database) run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261233_scan_shares_live.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema cron; create table cron.calls (name text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $f$ insert into cron.calls values (n, s, c); select 1::bigint $f$;
  create table price_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, ext_price numeric, ext_change_pct numeric, market_state text, updated_at timestamptz, quote_date date);
  create table market_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, ext_price numeric, ext_change_pct numeric, market_state text, updated_at timestamptz);
  create table vol_accum (symbol text primary key, d date, today_vol bigint, pre_vol bigint, prev_vol bigint, updated_at timestamptz);
  create table fast_session (symbol text, d date, hi numeric, lo numeric);
  create table runner_alerts (symbol text, d date, at timestamptz);
  create table fast_alerts (symbol text, at timestamptz, kind text);
  create table phase_runners (symbol text, ig_d date);
  create table phase_cache (symbol text, line text);
  create table symbol_float (symbol text, float_shares numeric, shares_out numeric);
  create table fast_watch (symbol text);
  create table tg_mute (symbol text);
  create function sp_size_tier_at(p_symbol text, p_px numeric, p_asof date default null) returns table(tier text) language sql as $f$ select 'small'::text $f$;
  create function sp_quote_ok(p_symbol text, p_state text, p_price numeric, p_prev numeric, p_quote_date date) returns boolean language sql as $f$ select true $f$;
  -- the version in use today: seven arguments (the migration has to replace it, not add a second one)
  create function jr_live_scan(p_n integer default 20, p_syms text[] default null, p_min_px numeric default 0.10, p_max_px numeric default 20, p_chg_mode text default 'up', p_chg numeric default 5, p_min_dollars numeric default 500000)
    returns table(symbol text, close numeric) language sql as $f$ select 'OLD'::text, 0::numeric $f$;
`);
await db.exec(migration);
const one = async q => (await db.query(q)).rows;
const today = (await one(`select (now() at time zone 'America/New_York')::date d`))[0].d.toISOString().slice(0, 10);
// a stock in the live quote table; pre-market the quote's own volume is yesterday's, so the volume comes from vol_accum (what fast-scan measures)
const stock = async (sym, px, pct, vol, o = {}) => {
  await db.query(`insert into price_live values ($1, $2, $3, $2, 0, $4, $5, 'PRE', now(), null)`, [sym, px, 0, px, pct]);
  if (vol != null) await db.query(`insert into vol_accum values ($1, $2::date, $3, $3, null, now() - ($4 || ' seconds')::interval)`, [sym, today, vol, o.age ?? 30]);
};
const scan = async args => (await one(`select symbol from jr_live_scan(${args}) order by symbol`)).map(r => r.symbol).join();

// ── 1) the shares filter, the floor, one version only ────────────────────────────────────────
ok((await one(`select count(*)::int n from pg_proc where proname = 'jr_live_scan'`))[0].n === 1, 'only one jr_live_scan is left (the old seven-argument version was dropped)');
await stock('HUBC', 0.2, 82, 3780000);   // $756K traded: the $ filter would have removed it
await stock('PPCB', 2.08, 39, 2460000);
await stock('TRNR', 1.2, 20, 1200000);
await stock('V400', 3, 15, 400000); await stock('V700', 3, 15, 700000); await stock('V6M', 3, 15, 6000000);
await stock('CDT', 0.07, 30, 102000000);
await stock('TINY', 0.02, 30, 50000000);
await stock('QUIET', 3, 1, 9000000);
const base = 'p_n => 500, p_chg_mode => $$up$$, p_chg => 5';
ok(await scan(`${base}, p_min_dollars => 0, p_min_shares => 1000000`) === 'CDT,HUBC,PPCB,TRNR,V6M', 'Shares 1M: 1M and above stay (HUBC 3.78M shares at $0.20 is in), V400 / V700 are out');
ok(await scan(`${base}, p_min_dollars => 0, p_min_shares => 500000`) === 'CDT,HUBC,PPCB,TRNR,V6M,V700', 'Shares 500K: V700 comes in, V400 stays out');
ok(await scan(`${base}, p_min_dollars => 0, p_min_shares => 5000000`) === 'CDT,V6M', 'Shares 5M: only the big volume');
ok((await scan(`${base}, p_min_dollars => 0, p_min_shares => 0`)).includes('V400'), 'Shares Off (0): V400 is back');
ok(await scan(`${base}, p_min_dollars => 0`) === await scan(`${base}, p_min_dollars => 0, p_min_shares => 0`), 'no p_min_shares given (an older page): no shares limit');
ok(await scan(`${base}, p_min_dollars => 1000000, p_min_shares => 1000000`) === 'CDT,PPCB,TRNR,V6M', 'both filters together: $1M AND 1M shares (HUBC at $756K is out)');
ok(await scan(`${base}, p_min_dollars => 500000, p_min_shares => 0`) === 'CDT,HUBC,PPCB,TRNR,V400,V6M,V700', 'the $ filter alone still works ($500K, shares Off)');
ok(!(await scan(`${base}, p_min_dollars => 0, p_min_shares => 1000000`)).includes('QUIET'), 'the % change filter still applies');
// the share count is the volume today including pre-market (here only pre-market exists)
ok((await one(`select vol::bigint v from jr_live_scan(p_n => 5, p_syms => array[$$HUBC$$]) `))[0].v === 3780000, 'the share count is the same volume the list shows (pre-market included)');
// the floor
ok((await scan(`${base}, p_min_dollars => 0, p_min_shares => 0`)).includes('CDT') && !(await scan(`${base}, p_min_dollars => 0, p_min_shares => 0`)).includes('TINY'), 'price floor $0.025: CDT at $0.07 is in, TINY at $0.02 is out');
ok(!(await scan(`${base}, p_min_px => 0.10, p_min_dollars => 0, p_min_shares => 0`)).includes('CDT'), 'a page that still asks for $0.10 gets the old floor');
ok(await scan(`p_n => 5, p_syms => array[$$V400$$], p_chg_mode => $$any$$, p_min_shares => 5000000`) === 'V400', 'Scan tickers (a list of symbols) is not filtered by shares');
ok(await scan(`p_n => 500, p_min_px => 0.10, p_max_px => 20, p_chg_mode => $$up$$, p_chg => 5, p_min_dollars => 1000000`).then(x => x.length > 0), 'a call with the old seven argument names still works');
const as = async (role, sql) => { await db.exec('set role ' + role); try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); } };
ok((await as('authenticated', 'select * from jr_live_scan(p_n => 1)')).rows && (await as('anon', 'select * from jr_live_scan(p_n => 1)')).error, 'signed-in users can run the scan, a visitor cannot');

// ── 2) which movers get their volume measured ────────────────────────────────────────────────
await db.exec('delete from price_live; delete from vol_accum; delete from tg_mute');
const mover = async (sym, px, pct, age) => { await stock(sym, px, pct, age == null ? null : 1000, { age }); };
await mover('BIGNEW', 2, 40, null);    // 10%+ never measured
await mover('BIGOLD', 2, 25, 90);    // 10%+ measured 90 s ago → again (this is what makes it every 2-minute run)
await mover('BIGNOW', 2, 30, 30);    // 10%+ measured 30 s ago → wait
await mover('MIDMID', 2, 7, 90);     // 5-10% measured 90 s ago → not yet (5 minutes)
await mover('MIDOLD', 2, 6, 400);      // 5-10% measured 400 s ago → again
await mover('MIDNEW', 2, 8, null);     // 5-10% never measured
await mover('SMALLMOVE', 2, 4, null);   // under 5%
await mover('CDT', 0.07, 30, null);     // the new floor
await mover('TINY', 0.02, 30, null);
await mover('HIGH', 150, 30, null);     // over $100
await mover('MUTED', 2, 30, null); await db.exec(`insert into tg_mute values ('MUTED')`);
const list = async n => (await one(`select symbol from vol_movers_list(${n})`)).map(r => r.symbol);
let got = await list(60);
ok(JSON.stringify(got) === JSON.stringify(['BIGNEW', 'CDT', 'BIGOLD', 'MIDNEW', 'MIDOLD']) || (got.slice(0, 3).sort().join() === 'BIGNEW,BIGOLD,CDT' && got.slice(3).sort().join() === 'MIDNEW,MIDOLD'),
  `10%+ movers (never measured first) come before the 5-10% ones: ${got}`);
ok(got.includes('BIGOLD') && !got.includes('BIGNOW'), 'a 10%+ mover read 90 s ago is measured again, one read 30 s ago waits');
ok(!got.includes('MIDMID') && got.includes('MIDOLD') && got.includes('MIDNEW'), 'a 5-10% mover waits for 5 minutes');
ok(got.includes('CDT') && !got.includes('TINY') && !got.includes('HIGH') && !got.includes('SMALLMOVE') && !got.includes('MUTED'), 'price $0.025-$100, 5%+, not muted');
ok((await list(2)).length === 2, 'p_n limits the list');
// more than 100 candidates: capped at 100, the biggest first
await db.exec('delete from price_live; delete from vol_accum');
for (let i = 0; i < 130; i++) await stock('M' + String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + i % 26), 2, 10 + i * 0.1, null);
got = await list(500); ok(got.length === 100 && got[0] === 'MEZ', `more than 100 candidates → 100, the biggest move first (${got.length}, ${got[0]})`);
ok((await as('authenticated', 'select * from vol_movers_list(5)')).error && (await as('anon', 'select * from vol_movers_list(5)')).error, 'only the server can ask for the movers list');

// ── 3) what price-scan prices first ──────────────────────────────────────────────────────────
await db.exec('delete from price_live');
await db.exec(`insert into price_live values ('AHMOVE', 3, 0, 3, 0, 3.3, 8, 'POST', now() - interval '12 hours', null), ('AHQUIET', 3, 0, 3, 0, 3.03, 1, 'POST', now() - interval '12 hours', null),
  ('AHOLD', 3, 0, 3, 0, 4, 20, 'POST', now() - interval '40 hours', null), ('BAD$SYM', 3, 0, 3, 0, 4, 20, 'POST', now(), null)`);
await db.exec(`insert into runner_alerts values ('RUNTWO', (now() at time zone 'America/New_York')::date - 2, now()), ('RUNFIVE', (now() at time zone 'America/New_York')::date - 5, now());
  insert into phase_runners values ('PHASE', null); insert into fast_watch values ('FASTW'), ('PHASE');
  insert into fast_alerts values ('FASTA', now() - interval '10 hours', '1m'), ('FASTOLD', now() - interval '40 hours', '1m')`);
const pri = (await one('select symbol from price_priority_symbols() order by symbol')).map(r => r.symbol).join();
ok(pri === 'AHMOVE,FASTA,FASTW,PHASE,RUNTWO', `priority list: after-hours movers 5%+, runner alerts of 3 days, phase runners, fast list, fast alerts of 30 hours — each once (${pri})`);
ok((await as('authenticated', 'select * from price_priority_symbols()')).error && (await as('anon', 'select * from price_priority_symbols()')).error, 'only the server can read the priority list');

// ── 4) the cron job ──────────────────────────────────────────────────────────────────────────
const cron = await one('select * from cron.calls');
ok(cron.length === 1 && cron[0].name === 'vol-movers-a' && cron[0].schedule === '*/2 8-23 * * 1-5' && cron[0].command === 'select public.vol_movers_kick()', 'the movers cron now starts at 08:00 UTC (4:00 AM New York in summer time too), same command');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASS');
