// Migration 20261247 (volume n/a limit), in an in-memory Postgres (PGlite). NOT applied to the real database.
// check_spike_alerts here is a SMALL COPY with the same places the patch changes; the patch itself is the real one from the migration file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261247_volume_na_limit.sql', import.meta.url), 'utf8');
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_/i.test(migration), 'the migration has no address, key or secret');
ok(/alter table public\.volna_log enable row level security/.test(migration) && /revoke all on public\.volna_log from public, anon, authenticated/.test(migration) && !/create policy/i.test(migration), 'volna_log: row level security on, nothing for anon or signed-in users');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table vol_accum (symbol text, d date, today_vol bigint, updated_at timestamptz default now());
  create table telegram_outbox (id bigint generated always as identity primary key, text text);
  create function public.dollars_today(p_symbol text, p_state text, p_px numeric, p_vol numeric) returns numeric language sql as $f$ select p_px * coalesce(p_vol, 0) $f$;
  create function public.vol_line(p_symbol text, p_state text, p_vol numeric) returns text language sql as $f$ select 'Volume ' || coalesce(p_vol, 0) $f$;
  create table qin (symbol text, market_state text, px numeric, pct numeric, volume numeric);
  create function public.check_spike_alerts() returns integer language plpgsql as $f$
  declare v_n int := 0; v_j int := 0;
  begin
    create temp table _new on commit drop as select * from qin q where pct >= 30 and px >= 0.10 and public.dollars_today(q.symbol, q.market_state, q.px, q.volume) >= 250000;
    select count(*) into v_n from _new;
    insert into telegram_outbox(text) select 'SPIKE ' || symbol || coalesce(E'\\n' || public.vol_line(_new.symbol, _new.market_state, _new.volume), '') from _new;
    create temp table _jump on commit drop as select * from qin q where pct < 30 and pct >= 10 and px >= 0.10 and public.dollars_today(q.symbol, q.market_state, q.px, q.volume) >= 250000;
    select count(*) into v_j from _jump;
    insert into telegram_outbox(text) select 'JUMP ' || symbol || coalesce(E'\\n' || public.vol_line(_jump.symbol, _jump.market_state, _jump.volume), '') from _jump;
    return v_n + v_j;
  end $f$;
`);
await db.exec(migration);
const q = async sql => (await db.query(sql)).rows;
const claim = async (s, src = 'fast') => (await q(`select public.volna_claim('${s}', '${src}') g`))[0].g;

// ---- the shared limit: 3 a day, 30 minutes apart, one count for both sources
ok(await claim('TKLF', 'fast') === true, 'first "volume n/a" of the day: allowed');
ok(await claim('TKLF', 'spike') === false, 'a second one right away (even from the other source): refused, inside 30 minutes');
await db.exec(`update public.volna_log set at = now() - interval '31 minutes' where symbol = 'TKLF'`);
ok(await claim('TKLF', 'spike') === true, '31 minutes later: allowed (second of the day)');
ok(await claim('TKLF', 'fast') === false, 'again right away: refused');
await db.exec(`update public.volna_log set at = now() - interval '61 minutes' where symbol = 'TKLF'`);
ok(await claim('TKLF', 'fast') === true, 'third of the day: allowed');
await db.exec(`update public.volna_log set at = now() - interval '120 minutes' where symbol = 'TKLF'`);
ok(await claim('TKLF', 'fast') === false && await claim('TKLF', 'spike') === false, 'the 4th of the day is refused, from either source, even hours later');
ok(await claim('OTHR', 'fast') === true, 'another stock has its own count');
await db.exec(`update public.volna_log set d = d - 1 where symbol = 'TKLF'`);
ok(await claim('TKLF', 'fast') === true, 'the next day it starts again');
ok(await claim('tklf; drop table x') === false && (await q(`select count(*)::int c from public.volna_log`))[0].c === 5, 'a bad ticker is refused');
const src = await q(`select src from public.volna_log where symbol = 'TKLF' order by at`);
ok(src.some(r => r.src === 'spike') && src.some(r => r.src === 'fast'), 'both sources write into the same log');

// ---- check_spike_alerts after the patch
const run = async rows => { await db.exec(`delete from qin; delete from telegram_outbox; delete from public.volna_log; delete from vol_accum; ` + rows); const n = (await q(`select public.check_spike_alerts() n`))[0].n; return { n, msgs: (await q(`select text from telegram_outbox order by id`)).map(r => r.text) }; };
let r = await run(`insert into qin values ('TKLF', 'PRE', 3.08, 112, 4811)`);
ok(r.n === 1 && r.msgs[0] === 'SPIKE TKLF\n📊 Volume n/a', 'TKLF pre-market +112%, yesterday 4,811 shares: the spike alert goes out with "Volume n/a"');
r = await run(`insert into qin values ('KNWN', 'PRE', 3.08, 112, 4811); insert into vol_accum values ('KNWN', (now() at time zone 'America/New_York')::date, 50000, now())`);
ok(r.n === 0, 'known volume ($154K today): still not sent');
r = await run(`insert into qin values ('KNW2', 'PRE', 3.08, 112, 4811); insert into vol_accum values ('KNW2', (now() at time zone 'America/New_York')::date, 500000, now())`);
ok(r.n === 1 && r.msgs[0].includes('Volume 4811'), 'known volume $1.5M: sent, the old volume line stays');
r = await run(`insert into qin values ('REG', 'REGULAR', 3.08, 112, 1000)`);
ok(r.n === 0, 'regular hours: unchanged (volume 1,000 is too small)');
r = await run(`insert into qin values ('LOWP', 'PRE', 0.25, 112, 10)`);
ok(r.n === 0, 'unknown volume but price $0.25: not sent');
r = await run(`insert into qin values ('JUMP', 'PRE', 2.0, 22, 10), ('SMLJ', 'PRE', 2.0, 12, 10)`);
ok(r.n === 1 && r.msgs[0] === 'JUMP JUMP\n📊 Volume n/a', '5-minute jump: +22% session with unknown volume is sent; +12% is not');
r = await run(`insert into qin values ('TKLF', 'PRE', 3.08, 112, 4811), ('TKLF', 'PRE', 3.10, 114, 4811)`);
ok(r.n === 1, 'two rows for one stock in one run: only one passes the 30-minute rule');
await db.exec(`delete from public.volna_log; delete from qin; delete from telegram_outbox; insert into public.volna_log (symbol, d, at) select 'FULL', (now() at time zone 'America/New_York')::date, now() - interval '3 hours' - g * interval '1 hour' from generate_series(1, 3) g; insert into qin values ('FULL', 'PRE', 3.08, 112, 4811)`);
ok((await q(`select public.check_spike_alerts() n`))[0].n === 0, 'fast-scan already used the 3 for the day: the spike alert is refused too (one shared limit)');

// ---- the patch refuses to run if the function has changed
await db.exec(`create or replace function public.check_spike_alerts() returns integer language sql as $f$ select 1 $f$`);
const bad = await db.exec(migration).then(() => null, e => e);
ok(bad instanceof Error && /has changed/.test(bad.message), 'if check_spike_alerts looks different, the migration stops with an error and changes nothing');
for (const role of ['anon', 'authenticated']) {
  await db.exec(`grant usage on schema public to ${role}; set role ${role}`);
  const e1 = await db.query(`select * from public.volna_log`).catch(e => e), e2 = await db.query(`select public.volna_claim('X')`).catch(e => e);
  await db.exec('reset role');
  ok(e1 instanceof Error && e2 instanceof Error, `${role}: cannot read the log or use the limit`);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
