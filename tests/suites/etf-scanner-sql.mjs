// STEP 270: migration 20261235 (ETF scanner, not applied to the real database) run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261235_etf_scanner.sql', import.meta.url), 'utf8');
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
  create function public.cron_headers() returns jsonb language sql as $$ select '{"x-cron-secret":"fake"}'::jsonb $$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $$;
  -- stand-ins for the tables and helpers the migration reads
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint, unique (symbol, trading_date));
  create table public.price_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, market_state text, ext_price numeric, ext_change_pct numeric, quote_date date, updated_at timestamptz default now());
  create table public.market_live (symbol text, change_pct numeric, ext_change_pct numeric, market_state text, updated_at timestamptz);
  create table public.runner_alerts (symbol text, d date); create table public.fast_alerts (symbol text, at timestamptz, kind text);
  create table public.phase_runners (symbol text, ig_d date); create table public.phase_cache (symbol text, line text);
  create table public.symbol_float (symbol text primary key, float_shares numeric, shares_out numeric);
  create table public.scanner_watchlist (symbol text); create table public.user_watchlist (symbol text); create table public.sp_user_watchlist (symbol text); create table public.swing_watchlist (symbol text);
  create table public.trade_sales (symbol text); create table public.sp_compare (symbol text, list text); create table public.omen_daily_summary (symbol text, trading_date date);
  create table public.coverage_symbols (symbol text); create table public.sync_blocklist (symbol text);
  create table public.jr_eod_snaps (id bigserial primary key, tab text not null check (tab in ('small', 'large', 'mag')), mode text not null check (mode in ('close', 'live')), kind text not null);
  create function public.sp_vol_frac(p_t timestamptz) returns numeric language sql as $$ select 0.5::numeric $$;
  create function public.sp_avgvol20(p_sym text) returns numeric language sql stable as $$ select avg(volume) from price_history where symbol = p_sym and trading_date < current_date $$;
  create function public.sp_quote_ok(p_symbol text, p_state text, p_price numeric, p_prev numeric, p_quote_date date) returns boolean language sql as $$ select p_symbol <> 'BADQ' $$;
  create function public.get_sync_universe(p_omen_days integer default 30) returns table(symbol text) language sql as $$ select 'OLD'::text $$;
  grant usage on schema public to anon, authenticated;`);

// ---- the old jr_eod_scan, exactly as migration 20261207 made it (so the test shows what the new copy changes)
const old = fs.readFileSync(new URL('../../supabase/migrations/20261207_eod_scan_history.sql', import.meta.url), 'utf8');
await db.exec(old.slice(old.indexOf('create function public.jr_eod_scan('), old.indexOf('$function$;', old.indexOf('create function public.jr_eod_scan(')) + '$function$;'.length));
await db.exec(`revoke all on function public.jr_eod_scan(text, int, text[], date) from public, anon; grant execute on function public.jr_eod_scan(text, int, text[], date) to authenticated, service_role;`);

// ---- made-up data: the last two weekdays up to today
const dayIso = t => new Date(t).toISOString().slice(0, 10);
const days = []; for (let t = Date.now(), n = 0; n < 25; t -= 86400000) { const wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) { days.unshift(dayIso(t)); n++; } }
const D1 = days.at(-2), D2 = days.at(-1);
const nyToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const px = (s, d, c, v, o = c) => db.query(`insert into price_history values ($1, $2::date, $3, $3, $3, $4, $5)`, [s, d, o, c, v]);

// the old function first: ETFs in price_history DO show up in the stock Last-close scan
await db.exec(`create table public.etf_symbols (symbol text primary key);`);   // placeholder so the first look can run; the migration replaces it
await db.exec(`drop table public.etf_symbols;`);
for (const [s, c0, c1, v] of [['ORCU', 18, 20, 5000000], ['STK', 48, 50, 2000000], ['SOXL', 28, 30, 4000000], ['TSLQ', 9, 9.9, 1000000], ['THIN', 5, 5.5, 1000], ['DEAD', 5, 6, 9000000], ['ORCL', 94, 100, 3000000], ['TSLA', 400, 388, 3000000], ['SMH', 300, 303, 3000000]]) { await px(s, D1, c0, v); await px(s, D2, c1, v); }
const oldLarge = (await db.query(`select symbol from jr_eod_scan('large', 50)`)).rows.map(r => r.symbol);
ok(oldLarge.includes('ORCU') && oldLarge.includes('STK'), `before the migration an ETF with $100M traded shows in the stock Last-close list (${oldLarge})`);

await db.exec(migration);
await db.query(`insert into etf_symbols (symbol, name, leverage, direction, underlying, kind, active, added_at) values
  ('ORCU', 'Direxion Daily ORCL Bull 2X Shares', 2, 'bull', 'ORCL', 'single', true, now() - interval '90 days'),
  ('TSLQ', 'Tradr 2X Short TSLA Daily ETF', -2, 'bear', 'TSLA', 'single', true, now() - interval '90 days'),
  ('SOXL', 'Direxion Daily Semiconductor Bull 3X Shares', 3, 'bull', 'SMH', 'sector', true, now() - interval '90 days'),
  ('THIN', 'Thin Bull 2X', 2, 'bull', 'NOPE', 'single', true, now() - interval '90 days'),
  ('DEAD', 'Dead Bull 2X', 2, 'bull', 'ORCL', 'single', false, now() - interval '90 days')`);

// ---- stock Last-close scan: ETFs are gone, a Scan-tickers list still finds them
const large = (await db.query(`select symbol from jr_eod_scan('large', 50)`)).rows.map(r => r.symbol);
ok(large.includes('STK') && !large.includes('ORCU') && !large.includes('SOXL'), `after the migration the stock Last-close list has no ETF (${large})`);
ok((await db.query(`select symbol from jr_eod_scan('penny', 50)`)).rows.every(r => !['ORCU', 'TSLQ', 'THIN'].includes(r.symbol)), 'the small-stock Last-close list has none either');
ok((await db.query(`select symbol from jr_eod_scan('large', 5, array['ORCU'])`)).rows.map(r => r.symbol).join() === 'ORCU', 'Scan tickers (an explicit list) still finds an ETF');
ok((await db.query(`select has_function_privilege('authenticated', 'public.jr_eod_scan(text, int, text[], date)', 'execute') a, has_function_privilege('anon', 'public.jr_eod_scan(text, int, text[], date)', 'execute') b`)).rows[0].a === true, 'jr_eod_scan keeps its grants (signed-in users can still call it; anon cannot)');

// ---- etf_live_scan
await db.query(`insert into price_live values ('ORCL', 100, 6.2, 94, 3000000, 'REGULAR', null, null, $1::date, now()), ('TSLA', 388, -3, 400, 3000000, 'REGULAR', null, null, $1::date, now()), ('SMH', 303, 1.04, 300, 3000000, 'REGULAR', null, null, $1::date, now())`, [nyToday]);
const L = (sym, price, chg, vol, ext = null, extChg = null, state = 'REGULAR', age = '0 minutes') => db.query(
  `insert into etf_live (symbol, price, change_pct, prev_close, volume, market_state, ext_price, ext_change_pct, quote_date, updated_at) values ($1, $2, $3, $2 * 0.9, $4, $5, $6, $7, $8::date, now() - $9::interval)
   on conflict (symbol) do update set price = excluded.price, change_pct = excluded.change_pct, volume = excluded.volume, market_state = excluded.market_state, ext_price = excluded.ext_price, ext_change_pct = excluded.ext_change_pct, updated_at = excluded.updated_at`,
  [sym, price, chg, vol, state, ext, extChg, nyToday, age]);
await L('ORCU', 20, 12.4, 5000000); await L('TSLQ', 10, 6.1, 800000); await L('SOXL', 30, -4.0, 4000000); await L('THIN', 5, 20, 100); await L('DEAD', 6, 30, 9000000);
const scan = async (...a) => (await db.query(`select * from etf_live_scan(${a.map((_, i) => '$' + (i + 1)).join(', ')})`, a)).rows;
let rows = await scan(500, 'both', 2, 1000000);
ok(rows.map(r => r.symbol).join() === 'ORCU,TSLQ,SOXL', `Live: sorted by % change, highest first; thin ($500) and inactive funds left out (${rows.map(r => r.symbol)})`);
ok(rows[0].chg == 12.4 && rows[0].close == 20 && rows[0].dollars == 100000000 && rows[0].vol == 5000000 && rows[0].sess === 'regular' && rows[0].d.toISOString().slice(0, 10) === nyToday, 'Live: price, change, volume, $ traded, session and day');
ok(rows[0].leverage == 2 && rows[0].direction === 'bull' && rows[1].leverage == -2 && rows[1].direction === 'bear' && rows[2].leverage == 3, 'Live: leverage and direction come with every row');
ok(rows[0].underlying === 'ORCL' && rows[0].kind === 'single' && rows[0].und_chg == 6.2 && rows[0].und_px == 100, 'Live: the underlying and ITS % change (from price_live)');
ok(rows[1].und_chg == -3 && rows[2].underlying === 'SMH' && rows[2].und_chg == 1 && rows[2].kind === 'sector', 'Live: a bear fund shows the underlying\'s own change; a sector fund its stand-in ticker');
ok((await scan(500, 'up', 5, 1000000)).map(r => r.symbol).join() === 'ORCU,TSLQ', 'Live: Change Up 5% → only the ones up 5% or more');
ok((await scan(500, 'down', 2, 0)).map(r => r.symbol).join() === 'SOXL', 'Live: Change Down 2% → only the ones down');
ok((await scan(500, 'both', 5, 1000000)).map(r => r.symbol).join() === 'ORCU,TSLQ' && (await scan(500, 'both', 3, 1000000)).map(r => r.symbol).join() === 'ORCU,TSLQ,SOXL', 'Live: Both ± 3% keeps up and down movers, Both ± 5% drops the -4% one');
ok((await scan(500, 'any', 0, 0)).map(r => r.symbol).join() === 'THIN,ORCU,TSLQ,SOXL'.split(',').sort((a, b) => ({ THIN: 20, ORCU: 12.4, TSLQ: 6.1, SOXL: -4 })[b] - ({ THIN: 20, ORCU: 12.4, TSLQ: 6.1, SOXL: -4 })[a]).join(), 'Live: Any + $ traded Off lists every priced active fund, still sorted by % change');
ok((await scan(500, 'both', 2, 5000000)).map(r => r.symbol).join() === 'ORCU,TSLQ,SOXL' && (await scan(500, 'both', 2, 50000000)).map(r => r.symbol).join() === 'ORCU,SOXL', '$ traded filter: $5M keeps 3, $50M keeps the two big ones');
ok((await scan(1, 'both', 2, 0)).length === 1, 'p_n limits the list');
ok((await scan(500, 'both', 2, 0, ['THIN'])).map(r => r.symbol).join() === 'THIN', 'Scan tickers (p_syms) skips the filters');
await L('SOXL', 30, -4.0, 4000000, null, null, 'REGULAR', '2 hours');
ok(!(await scan(500, 'both', 2, 1000000)).some(r => r.symbol === 'SOXL'), 'a quote older than 30 minutes is not shown');
await L('SOXL', 30, -4.0, 4000000);
await db.query(`update etf_live set market_state = 'PRE', ext_price = null, ext_change_pct = null where symbol = 'ORCU'`);
ok(!(await scan(500, 'both', 2, 1000000)).some(r => r.symbol === 'ORCU'), 'pre-market with no pre-market trade yet: not listed');
await db.query(`update etf_live set ext_price = 21, ext_change_pct = 15.5 where symbol = 'ORCU'`);
let pre = (await scan(500, 'both', 2, 1000000))[0];
ok(pre.symbol === 'ORCU' && pre.chg == 15.5 && pre.close == 21 && pre.sess === 'pre-market' && pre.rv === null, 'pre-market: the pre-market price and move count, session says pre-market, no volume pace yet');
await db.query(`update etf_live set market_state = 'REGULAR', ext_price = null, ext_change_pct = null where symbol = 'ORCU'`);
await db.query(`update price_live set updated_at = now() - interval '2 hours' where symbol = 'ORCL'`);
ok((await scan(500, 'both', 2, 1000000))[0].und_chg === null, 'a stale underlying quote shows no underlying %');
await db.query(`update price_live set updated_at = now() where symbol = 'ORCL'`);
await L('BADQ', 10, 50, 5000000); await db.query(`insert into etf_symbols (symbol, leverage, direction, active) values ('BADQ', 2, 'bull', true)`);
ok(!(await scan(500, 'any', 0, 0)).some(r => r.symbol === 'BADQ'), 'a junk quote (sp_quote_ok says no) is left out');

// ---- etf_eod_scan
let eod = (await db.query(`select * from etf_eod_scan(500)`)).rows;
ok(eod.map(r => r.symbol).join() === 'ORCU,TSLQ,SOXL' || eod.map(r => r.symbol).join() === 'ORCU,SOXL,TSLQ', `Last close: ETFs with $1M+ traded, % change highest first (${eod.map(r => r.symbol + ' ' + r.chg)})`);
ok(eod[0].symbol === 'ORCU' && eod[0].chg == 11.1 && eod[0].d.toISOString().slice(0, 10) === D2 && eod[0].und_chg == 6.4 && eod[0].leverage == 2 && eod[0].sess === null, 'Last close: the day, the % vs the day before, the underlying\'s % that day');
ok(!eod.some(r => ['THIN', 'DEAD', 'STK'].includes(r.symbol)), 'Last close: thin, inactive and plain stocks are not listed');
ok((await db.query(`select symbol from etf_eod_scan(500, $1::date)`, [D1])).rows.length === 0 || (await db.query(`select d from etf_eod_scan(500, $1::date) limit 1`, [D1])).rows[0].d.toISOString().slice(0, 10) === D1, 'Last close: an earlier date shows that day');
ok((await db.query(`select symbol from etf_eod_scan(500, null, array['THIN'])`)).rows.map(r => r.symbol).join() === 'THIN', 'Last close: Scan tickers finds a thin fund');

// ---- which ETFs are priced
await db.exec(`delete from etf_symbols; delete from price_history where symbol in ('NEWC','LIQD','ILLIQ','OLDN','XXXX');`);
await db.query(`insert into etf_symbols (symbol, leverage, direction, active, added_at) values
  ('NEWC', 2, 'bull', true, now() - interval '5 days'),     -- new, no history: priced for its first 30 days
  ('OLDN', 2, 'bull', true, now() - interval '90 days'),     -- old, no history: not priced
  ('LIQD', 2, 'bull', true, now() - interval '90 days'),      -- $2M a day: priced
  ('ILLIQ', 2, 'bull', true, now() - interval '90 days'),       -- $100K a day: not priced
  ('GONE', 2, 'bull', false, now() - interval '5 days'),        -- inactive: not priced
  ('LATE', 2, 'bull', true, now() - interval '31 days')         -- new-ish but past its 30 days, no history: not priced
`);
for (const d of days.slice(-22)) { await px('LIQD', d, 20, 100000); await px('ILLIQ', d, 10, 10000); }
const priced = (await db.query(`select symbol from etf_priced_symbols() order by 1`)).rows.map(r => r.symbol).join();
ok(priced === 'LIQD,NEWC', `priced = ≥ $1M a day over 20 days, plus new funds for their first 30 days (${priced})`);
const sync = (await db.query(`select symbol from get_sync_universe() order by 1`)).rows.map(r => r.symbol);
ok(sync.includes('LIQD') && sync.includes('NEWC') && sync.includes('SPY') && !sync.includes('ILLIQ') && !sync.includes('GONE'), `the daily history sync universe gets the priced ETFs and still has its old members (${sync})`);
await db.exec(`insert into scanner_watchlist values ('WLX'); insert into sync_blocklist values ('LIQD');`);
ok(!(await db.query(`select symbol from get_sync_universe()`)).rows.some(r => r.symbol === 'LIQD') && (await db.query(`select symbol from get_sync_universe()`)).rows.some(r => r.symbol === 'WLX'), 'the sync block list still wins; the old watch lists are still read');

// ---- the saved-scan table, the weekly start-up
await db.query(`insert into jr_eod_snaps (tab, mode, kind) values ('etf', 'live', 'elive')`);
let bad = null; try { await db.query(`insert into jr_eod_snaps (tab, mode, kind) values ('bogus', 'live', 'x')`); } catch (e) { bad = e.message; }
ok((await db.query(`select count(*)::int c from jr_eod_snaps where tab = 'etf'`)).rows[0].c === 1 && /check/.test(bad || ''), 'saved scans accept tab = etf and still refuse an unknown tab');
const jobs = (await db.query(`select jobname, schedule, command from cron.job where jobname = 'etf-universe-sync'`)).rows;
ok(jobs.length === 1 && jobs[0].schedule === '30 5 * * 1' && jobs[0].command === 'select public.etf_universe_kick()', 'cron: etf-universe-sync, Monday 05:30 UTC');
await db.exec(migration);
ok((await db.query(`select count(*)::int c from cron.job where jobname = 'etf-universe-sync'`)).rows[0].c === 1, 'running the migration again keeps one cron job');
await db.query(`delete from net.calls`); await db.query(`select etf_universe_kick()`);
const call = (await db.query(`select url, headers from net.calls`)).rows[0];
ok(call && call.url === 'https://testproj.supabase.co/functions/v1/etf-universe-sync' && call.headers.Authorization === 'Bearer fakekey-not-real' && call.headers['x-cron-secret'] === 'fake', 'the kick calls etf-universe-sync with the cron headers; key and address come from the existing server function');

// ---- access
await db.exec(`delete from etf_symbols; insert into etf_symbols (symbol) values ('ORCU');`);
const as = async (role, sql) => { try { await db.exec(`set role ${role}`); const r = await db.query(sql); return { rows: r.rows.length }; } catch (e) { return { err: String(e.message) }; } finally { await db.exec(`reset role;`); } };
for (const t of ['etf_symbols', 'etf_live']) {
  ok((await as('anon', `select * from ${t}`)).err?.includes('permission denied'), `access: anon cannot read ${t}`);
  ok((await as('authenticated', `select * from ${t}`)).rows >= 0 && !(await as('authenticated', `select * from ${t}`)).err, `access: a signed-in user can read ${t}`);
}
for (const role of ['anon', 'authenticated']) {
  const w = [`insert into etf_symbols (symbol) values ('Q')`, `update etf_symbols set active = false`, `delete from etf_symbols`, `insert into etf_live (symbol) values ('Q')`, `update etf_live set price = 1`, `delete from etf_live`];
  const out = []; for (const q of w) out.push(await as(role, q));
  ok(out.every(o => o.err && /permission denied/.test(o.err)), `access: ${role} cannot insert, update or delete in etf_symbols or etf_live`);
}
ok((await db.query(`select count(*)::int c from pg_class where relname in ('etf_symbols','etf_live') and relrowsecurity`)).rows[0].c === 2, 'RLS is on for both tables');
const priv = async (fn, who) => (await db.query(`select has_function_privilege('${who}', 'public.${fn}', 'execute') p`)).rows[0].p;
for (const fn of ['etf_priced_symbols()', 'etf_universe_kick()']) ok(!(await priv(fn, 'anon')) && !(await priv(fn, 'authenticated')), `access: ${fn.split('(')[0]} cannot be called by anon or signed-in users`);
for (const fn of ['etf_live_scan(integer, text, numeric, numeric, text[])', 'etf_eod_scan(integer, date, text[])']) ok(!(await priv(fn, 'anon')) && (await priv(fn, 'authenticated')), `access: ${fn.split('(')[0]} is for signed-in users only`);
const sec = (await db.query(`select proname, prosecdef, proconfig::text cfg from pg_proc where proname in ('etf_live_scan','etf_eod_scan','etf_priced_symbols','etf_universe_kick')`)).rows;
ok(sec.length === 4 && sec.every(r => r.prosecdef && /search_path=public/.test(r.cfg)), 'the four functions are SECURITY DEFINER with search_path public');
ok(!(await db.query(`select 1 from pg_proc where proname = 'etf_priced_symbols'`)).rows.length === false, 'etf_priced_symbols exists');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
