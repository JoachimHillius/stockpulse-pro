// STEP 330: etf_eod_scan, the fast version (migration 20261260, NOT applied to the real database), against the old one — in an in-memory Postgres (PGlite). Made-up funds and prices.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261260_etf_eod_fast.sql', import.meta.url), 'utf8');
const code = migration.replace(/--.*$/gm, '');
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_|net\.http/i.test(migration), 'the migration holds no address, key or secret and calls no outside service');
ok(!/join etf_symbols e on e\.symbol = h\.symbol/.test(code) && /cross join lateral \(select h\.trading_date d from price_history h where h\.symbol = e\.symbol/.test(code) && /order by h\.trading_date desc limit 1\) z/.test(code), 'the newest-date step is one index lookup per fund (no join over the whole price table)');
ok(/security definer set search_path to 'public'/.test(code) && /grant execute on function public\.etf_eod_scan\(integer, date, text\[\]\) to authenticated, service_role/.test(code) && /revoke all on function public\.etf_eod_scan\(integer, date, text\[\]\) from public, anon/.test(code), 'same security as before: definer, search_path public, signed-in users and the server only');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
const OLD = String.raw`
  with t as (select max(h.trading_date) d from price_history h join etf_symbols e on e.symbol = h.symbol
              where h.trading_date <= coalesce(p_d, (now() at time zone 'America/New_York')::date)),
  ph as (
    select p.symbol, p.close, p.volume::numeric volume, t.d,
      (select q.close from price_history q where q.symbol = p.symbol and q.trading_date < t.d and q.close > 0 order by q.trading_date desc limit 1) pc,
      (select avg(z.volume) from (select q.volume from price_history q where q.symbol = p.symbol and q.trading_date < t.d order by q.trading_date desc limit 20) z) av
    from price_history p join etf_symbols e on e.symbol = p.symbol and e.active cross join t
    where p.trading_date = t.d and p.close > 0 and (p_syms is null and p.close * p.volume >= 1000000 or p.symbol = any(p_syms))),
  x as (
    select ph.*, e.name, e.leverage, e.direction, e.underlying, e.kind,
      (ph.close / nullif(ph.pc, 0) - 1) * 100 dchg,
      u.close uclose, (u.close / nullif((select q.close from price_history q where q.symbol = e.underlying and q.trading_date < ph.d and q.close > 0
                                           order by q.trading_date desc limit 1), 0) - 1) * 100 uchg
    from ph join etf_symbols e on e.symbol = ph.symbol
    left join price_history u on u.symbol = e.underlying and u.trading_date = ph.d)
  select x.symbol, x.close, round(x.dchg, 1), x.volume, round(x.volume / nullif(x.av, 0), 1), round(x.close * x.volume),
    round(least(abs(coalesce(x.dchg, 0)), 30) * 2 + least(coalesce(x.volume / nullif(x.av, 0), 0), 10) * 4, 1),
    null::text, x.d, x.name, x.leverage, x.direction, x.underlying, x.kind, x.uclose, round(x.uchg, 1)
  from x
  order by x.dchg desc nulls last, x.symbol
  limit greatest(1, least(p_n, 1000))
`;
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create table public.etf_symbols (symbol text primary key, name text, leverage numeric, direction text, underlying text, kind text, active boolean not null default true);
  create table public.price_history (symbol text not null, trading_date date not null, close numeric, volume bigint, unique (symbol, trading_date));
  create index on public.price_history (symbol, trading_date desc);
`);
// 6 funds on 3 stocks; E6 is inactive and has a LATER day than the others (the old query counted it for the date, so the new one must too)
await db.exec(`
  insert into etf_symbols values ('E1','Bull one',2,'bull','U1','etf',true),('E2','Bear one',-2,'bear','U1','etf',true),('E3','Bull two',2,'bull','U2','etf',true),
    ('E4','Bear two',-1,'bear','U2','etf',true),('E5','Bull three',3,'bull','U3','etf',true),('E6','Retired',2,'bull','U3','etf',false);
  insert into price_history select s, d::date, 10 + (extract(day from d)::int % 5) * 0.7 + length(s) * 0.1, 900000 + (extract(day from d)::int * 70000) from unnest(array['E1','E2','E3','E4','E5','U1','U2','U3']) s,
    generate_series('2026-11-02'::date, '2026-12-09'::date, interval '1 day') d where extract(isodow from d) <= 5;
  insert into price_history values ('E6','2026-12-10',5,2000000),('E6','2026-12-09',5.5,2000000);
  update price_history set close = 0 where symbol = 'E3' and trading_date = '2026-12-09';   -- a zero close on the newest day is skipped, as before
`);
await db.exec(`create function public.etf_eod_old(p_n integer default 500, p_d date default null, p_syms text[] default null)
 returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, d date, name text, leverage numeric, direction text, underlying text, kind text, und_px numeric, und_chg numeric)
 language sql stable security definer set search_path to 'public' as $f$${OLD}$f$;`);
await db.exec(`create function public.etf_eod_scan(p_n integer default 500, p_d date default null, p_syms text[] default null)
 returns table(symbol text, close numeric, chg numeric, vol numeric, rv numeric, dollars numeric, score numeric, sess text, d date, name text, leverage numeric, direction text, underlying text, kind text, und_px numeric, und_chg numeric)
 language sql stable security definer set search_path to 'public' as $f$${OLD}$f$;
 revoke all on function public.etf_eod_scan(integer, date, text[]) from public; grant execute on function public.etf_eod_scan(integer, date, text[]) to authenticated, service_role;`);
await db.exec(migration);
await db.exec(migration);   // safe to run again
ok(true, 'the migration runs, and runs again');
const same = async (label, args) => {
  const a = (await db.query(`select count(*)::int n from (select * from public.etf_eod_old(${args}) except select * from public.etf_eod_scan(${args})) x`)).rows[0].n;
  const b = (await db.query(`select count(*)::int n from (select * from public.etf_eod_scan(${args}) except select * from public.etf_eod_old(${args})) x`)).rows[0].n;
  const n = (await db.query(`select count(*)::int n from public.etf_eod_scan(${args})`)).rows[0].n;
  const o1 = JSON.stringify((await db.query(`select symbol from public.etf_eod_old(${args})`)).rows), o2 = JSON.stringify((await db.query(`select symbol from public.etf_eod_scan(${args})`)).rows);
  ok(a === 0 && b === 0 && o1 === o2, `${label}: same rows, same columns, same order as the old function (${n} row(s))`);
  return n;
};
ok(await same('the full list for a past day', `20, '2026-12-09', null`) >= 3, 'the full list has rows');
await same('a single ticker', `1, '2026-12-09', array['E1']`);
await same('three tickers', `100, '2026-12-08', array['E1','E2','E5']`);
await same('a ticker with a zero close on the newest day', `10, '2026-12-09', array['E3']`);
await same('the retired fund (not shown, but its later day sets the date)', `10, '2026-12-10', array['E6','E1']`);
await same('no date given (today)', `5, null, null`);
await same('a small p_n', `2, '2026-12-09', null`);
await same('a date before any data', `10, '2020-01-01', array['E1']`);
// same date logic: the retired fund's 12/10 row is the newest, so the date is 12/10 and nothing active has a row that day (as the old function)
const d10 = (await db.query(`select count(*)::int n from public.etf_eod_scan(10, '2026-12-10', array['E1'])`)).rows[0].n;
ok(d10 === 0, 'the date is the newest of ALL fund rows, like before (12/10 comes from the retired fund)');
// permissions kept
const priv = (await db.query(`select has_function_privilege('anon','public.etf_eod_scan(integer,date,text[])','execute') a, has_function_privilege('authenticated','public.etf_eod_scan(integer,date,text[])','execute') b, has_function_privilege('service_role','public.etf_eod_scan(integer,date,text[])','execute') c`)).rows[0];
ok(!priv.a && priv.b && priv.c, 'anon cannot run it; signed-in users and the server can');
ok((await db.query(`select prosecdef from pg_proc where proname = 'etf_eod_scan'`)).rows[0].prosecdef === true && (await db.query(`select count(*)::int n from pg_proc where proname = 'etf_eod_scan'`)).rows[0].n === 1, 'still security definer, still one version of the function');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
