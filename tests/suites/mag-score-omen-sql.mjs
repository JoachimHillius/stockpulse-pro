// MAG 7+ TODAY score with the Omen flow (STEP 321): migrations 20261256 + 20261257 + 20261258 (NOT applied to the real database), in an in-memory Postgres (PGlite). Every price is made up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const mig1 = fs.readFileSync(new URL('../../supabase/migrations/20261256_mag_open_close_score.sql', import.meta.url), 'utf8');
const mig2 = fs.readFileSync(new URL('../../supabase/migrations/20261257_mag_score_v2.sql', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261258_mag_score_omen.sql', import.meta.url), 'utf8');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_|net\.http/i.test(migration), 'the migration has no address, key, secret or outside call');
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role; grant usage on schema public to anon, authenticated;
  create schema cron; create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text);
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ insert into cron.job (jobname, schedule, command) values (a, b, c) returning jobid $f$;
  create function cron.unschedule(j bigint) returns boolean language sql as $f$ delete from cron.job where jobid = j returning true $f$;
  create table public.sp_compare (symbol text, list text, added_at timestamptz default now());
  create table public.bars_15m (symbol text not null, ts timestamptz not null, o real not null, h real not null, l real not null, c real not null, v bigint, primary key (symbol, ts));
  create table public.bars_1m (symbol text not null, ts timestamptz not null, o numeric not null, h numeric not null, l numeric not null, c numeric not null, v bigint not null default 0, primary key (symbol, ts));
  create table public.price_live (symbol text primary key, price numeric, prev_close numeric, market_state text, ext_price numeric, ext_change_pct numeric, updated_at timestamptz, day_open numeric, day_high numeric, day_low numeric, quote_date date);
  create table public.market_live (symbol text primary key, price numeric, change_pct numeric);
  create table public.omen_daily_summary (id bigserial primary key, trading_date date not null, symbol text not null, call_premium numeric, put_premium numeric);
  create function public.sp_is_admin() returns boolean language sql stable as $f$ select coalesce(current_setting('test.admin', true), 'on') = 'on' $f$;
  create table public.symbol_sectors (symbol text primary key, sector text);
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint, primary key (symbol, trading_date));
`);
await db.exec(mig1);
await db.exec(mig2);
await db.exec(migration);
await db.exec(migration);   // safe to run again
const q = async sql => (await db.query(sql)).rows;
const iso = d => d instanceof Date ? d.toISOString().slice(0, 10) : String(d);
ok(/grant execute on function public\.mag_scores_v2\(timestamptz\) to authenticated, service_role/.test(migration) && /revoke all on function[^;]*mag_scores_v2[^;]*from public, anon, authenticated/.test(migration)
  && !/grant execute[^;]*(mag_score_build|mag_spike|mag_day_facts|mag_score_pick2)[^;]*(authenticated|anon)/.test(migration.replace(/revoke all[^;]*;/g, '')), 'only the live function is open to signed-in users; the builders are service-only');
ok(/select public\.mag_score_build\(\);\s*\n/.test(migration) && !/select public\.mag_score_build\(\);[\s\S]*select public\.mag_score_build\(\);/.test(migration), 'the migration ends with the one-time rebuild call');

const SYMS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'];
await db.exec(`insert into public.sp_compare (symbol, list) values ${SYMS.map(s => `('${s}', 'mag7')`).join(',')}, ('NOTMAG', 'other')`);
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
// One day of one stock as 15-minute bars (New York time; Postgres turns it into UTC, so summer time and standard time both come out right).
// Regular day: 100 all day, high 103 at 11:00, low 97 at 11:15. The 15:45 bar opens at c345 and closes at cfin; its high / low are chigh / clow (the close may stretch them).
// The 9:30-10:30 window opens at 100; the bar at opkT holds its high (100 + opk); the 10:15 bar closes at 100 + opc. pm = last pre-market price; ah = after-hours last price.
function day(sym, date, x = {}) {
  const rows = [], c345 = x.c345 ?? 100, cfin = x.cfin ?? c345, opkT = x.opkT ?? 585, opk = x.opk ?? 0.2, opc = x.opc ?? 0.1;
  const add = (t, bo, bh, bl, bc, v = 1000) => rows.push(`('${sym}', ('${date} ${hhmm(t)}')::timestamp at time zone 'America/New_York', ${bo}, ${Math.max(bh, bo, bc)}, ${Math.min(bl, bo, bc)}, ${bc}, ${v})`);
  if (x.pm != null) { add(240, x.pm, x.pm, x.pm, x.pm, 0); add(555, x.pm, x.pm, x.pm, x.pm, 0); }
  for (let t = 570; t <= 945; t += 15) {
    if (t === 945) add(t, c345, x.chigh ?? c345, x.clow ?? c345, cfin, x.lastVol ?? 1000);
    else if (t === 930) add(t, 100, 100, 100, c345);
    else if (t >= 570 && t <= 615) add(t, 100, t === opkT ? 100 + opk : 100, 100, t === 615 ? 100 + opc : 100);
    else if (t === 660) add(t, 100, 103, 100, 100);
    else if (t === 675) add(t, 100, 100, 97, 100);
    else add(t, 100, 100, 100, 100);
  }
  if (x.ah != null) { add(960, x.ah, x.ah, x.ah, x.ah, 0); add(1185, x.ah, x.ah, x.ah, x.ah, 0); }
  return rows;
}
const put = async rows => { for (let i = 0; i < rows.length; i += 400) await db.exec(`insert into public.bars_15m values ${rows.slice(i, i + 400).join(',')}`); };
const wk = (start, n) => { const out = []; for (let d = new Date(start + 'T00:00:00Z'); out.length < n; d = new Date(d.getTime() + 864e5)) if (d.getUTCDay() >= 1 && d.getUTCDay() <= 5) out.push(d.toISOString().slice(0, 10)); return out; };


// ================= 1) the flow label at the 2x boundaries, and the trading-day count =================
const lab = async (c, p) => (await q(`select public.mag_omen_label(${c}, ${p}) l`))[0].l;
ok(await lab(200, 100) === 'calls' && await lab(199.99, 100) === 'mixed', 'calls = call premium at least 2x the puts: exactly 2x is calls, just under is mixed');
ok(await lab(100, 200) === 'puts' && await lab(100, 199.99) === 'mixed' && await lab(100, 100) === 'mixed', 'puts = put premium at least 2x the calls: exactly 2x is puts, just under is mixed; equal is mixed');
ok(await lab(5, 0) === 'calls' && await lab(0, 5) === 'puts' && await lab(0, 0) === null && await lab('null', 'null') === null && await lab(7, 'null') === 'calls', 'one side only counts; no premium at all, or nothing, is no label');
const wd = async (a, b) => (await q(`select public.mag_wd_between('${a}', '${b}') n`))[0].n;
ok(await wd('2026-12-04', '2026-12-07') === 1 && await wd('2026-12-07', '2026-12-10') === 3 && await wd('2026-12-07', '2026-12-11') === 4 && await wd('2026-12-07', '2026-12-07') === 0, 'trading days between: Friday -> Monday = 1, Monday -> Thursday = 3, Monday -> Friday = 4 (weekends do not count)');

// ================= 2) 72 weekdays, six stocks (the pattern of the STEP 320 test) + one Omen upload per stock and day =================
const DAYS = wk('2026-09-14', 72), FIN = [101.5, 98.5, 100.5, 99.5], GAP = [1.5, 0.8, -0.8, -1.5], AH = [0.5, 0, -0.5];
let rows = []; const fin = {};
DAYS.forEach((d, k) => SYMS.forEach(s => {
  const f = FIN[k % 4], pm = fin[s] == null ? 100 : +(fin[s] * (1 + GAP[k % 4] / 100)).toFixed(4);
  rows = rows.concat(day(s, d, { c345: 100, cfin: f, chigh: 100 + (k % 4 === 0 || k % 4 === 2 ? 0.6 : 0.1), clow: 99.8, pm, ah: +(f * (1 + AH[k % 3] / 100)).toFixed(4) }));
  fin[s] = f;
}));
await put(rows);
const LAST = DAYS[71], KIND = ['calls', 'puts', 'mixed'], PREM = { calls: [300, 100], puts: [100, 300], mixed: [150, 100] };   // the flow of day k = KIND[k % 3]
const upload = async (k, syms = SYMS) => db.exec(`insert into public.omen_daily_summary (trading_date, symbol, call_premium, put_premium) values ${syms.map(s => `('${DAYS[k]}', '${s}', ${PREM[KIND[k % 3]][0]}, ${PREM[KIND[k % 3]][1]})`).join(',')}`);
for (let k = 0; k < 72; k++) await upload(k);
const tobs = async () => (await q(`select * from public.mag_spike_obs(15) where "window" = 'today' order by symbol, d`));
let obs = await tobs();
const ot = (sym, k) => obs.find(x => x.symbol === sym && iso(x.d) === DAYS[k]);
let t = ot('S0', 13);
ok(t.l0 === 'y-up|ysh-high|ah-up|up|grp-strong|calls' && t.l1 === 'y-up|ysh-high|ah-up|up|grp-strong' && t.l2 === 'y-up|ysh-high|ah-up|up' && t.l3 === 'ah-up|up' && t.l4 === 'up', `the flow is the finest factor and the old buckets follow (k=13): ${t.l0} / ${t.l1} / ${t.l2} / ${t.l3} / ${t.l4}`);
ok(KIND[13 % 3] !== KIND[12 % 3] && t.l0.endsWith('|' + KIND[12 % 3]), `day 13 uses the upload of day 12 (${KIND[12 % 3]}), not its own (${KIND[13 % 3]})`);
// no look-ahead: changing the day's OWN upload (and later ones) changes nothing for that day
await db.exec(`update public.omen_daily_summary set call_premium = 1, put_premium = 900 where trading_date >= '${DAYS[13]}'`);
obs = await tobs();
ok(ot('S0', 13).l0 === t.l0 && ot('S0', 14).l0 !== null && ot('S0', 14).l0.endsWith('|puts') && ot('S0', 13).l0.endsWith('|calls'), 'changing the day\'s own upload does not change that day (day 14 sees day 13\'s new upload: puts)');
await db.exec('delete from public.omen_daily_summary'); for (let k = 0; k < 72; k++) await upload(k);
// a Monday uses Friday's upload
const mon = DAYS.findIndex((d, k) => k > 3 && new Date(d + 'T00:00:00Z').getUTCDay() === 1);
obs = await tobs();
ok(ot('S0', mon).l0.endsWith('|' + KIND[(mon - 1) % 3]) && new Date(DAYS[mon - 1] + 'T00:00:00Z').getUTCDay() === 5, `a Monday uses Friday's upload (${DAYS[mon]}: ${ot('S0', mon).l0.split('|').pop()})`);
// stale: no uploads for days 20-24. Day 22 is 3 trading days after the last upload (day 19): still used. Day 23 is 4: not used.
await db.exec(`delete from public.omen_daily_summary where trading_date in (${[20, 21, 22, 23, 24].map(k => `'${DAYS[k]}'`).join(',')})`);
obs = await tobs();
ok(ot('S0', 22).l0 && ot('S0', 22).l0.endsWith('|' + KIND[19 % 3]), `3 trading days after the last upload it still counts (${ot('S0', 22).l0})`);
ok(ot('S0', 23).l0 === null && ot('S0', 23).l1 && ot('S0', 23).l1.split('|').length === 5, `4 trading days after: the flow is not a factor (finest bucket = the 5 older factors: ${ot('S0', 23).l1})`);
await upload(20); await upload(21); await upload(22); await upload(23); await upload(24);
// a stock with no row in the latest upload has no flow that day; the others keep theirs
await db.exec(`delete from public.omen_daily_summary where symbol = 'S1' and trading_date = '${DAYS[30]}'`);
obs = await tobs();
ok(ot('S1', 31).l0 === null && ot('S1', 31).l1 && ot('S0', 31).l0 !== null, 'no upload row for a stock the day before: no flow for that stock only');
await upload(30, ['S1']);

// ================= 3) the build =================
const built = (await q(`select public.mag_score_build() n`))[0].n;
ok(built > 0, `the build wrote ${built} rows`);
const perFlow = await q(`select split_part(bucket, '|', 6) flow, sum(n)::int n, round(sum(n * up_pct) / sum(n), 1) up from public.mag_score_stats where "window" = 'today' and symbol = '*' and array_length(string_to_array(bucket, '|'), 1) = 6 group by 1 order by 1`);
obs = await tobs();
const total = obs.filter(x => x.l0 !== null).length;
ok(perFlow.map(x => x.flow).join() === 'calls,mixed,puts' && perFlow.reduce((a, x) => a + x.n, 0) === total, `pooled TODAY stats per flow label: ${perFlow.map(x => `${x.flow} ${x.up}% (n ${x.n})`).join(', ')}`);
ok((await q(`select count(*)::int n from public.mag_score_stats where "window" in ('open', 'close') and bucket like '%calls%'`))[0].n === 0, 'OPEN and CLOSE do not use the flow');
ok((await q(`select count(*)::int n from public.mag_score_stats where "window" = 'today' and array_length(string_to_array(bucket, '|'), 1) = 1`))[0].n > 0, 'the coarsest TODAY bucket (pre-market only) is still there');

// ================= 4) the fallback ladder (hand-made rows) =================
await db.exec('delete from public.mag_score_stats');
const ins = (sym, b, n, up) => db.exec(`insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, updated_at) values ('today', '${sym}', '${b}', 'day', ${n}, ${up}, now())`);
const pick = async (...l) => (await q(`select * from public.mag_score_pick3('today', 'S0', ${[0, 1, 2, 3, 4].map(i => l[i] == null ? 'null' : `'${l[i]}'`).join(', ')})`))[0];
const L = ['A|B|C|D|E|F', 'A|B|C|D|E', 'A|B|C|D', 'C|D', 'D'];
await ins('S0', L[0], 15, 61); await ins('S0', L[1], 40, 55); await ins('S0', L[2], 50, 53); await ins('S0', L[3], 60, 52); await ins('S0', L[4], 70, 51); await ins('*', L[0], 99, 70); await ins('*', L[4], 300, 48);
let pk = await pick(...L);
ok(pk.level_used === 'stock' && pk.bucket === L[0] && pk.n === 15, 'the finest bucket (with the flow) is used when it has 15 days');
await db.exec(`update public.mag_score_stats set n = 14 where symbol = 'S0' and bucket = '${L[0]}'`);
pk = await pick(...L);
ok(pk.level_used === 'stock-coarse' && pk.bucket === L[1], `14 days: the flow is dropped first (${pk.bucket})`);
await db.exec(`update public.mag_score_stats set n = 9 where symbol = 'S0' and bucket in ('${L[1]}', '${L[2]}')`);
pk = await pick(...L);
ok(pk.level_used === 'stock-coarse' && pk.bucket === L[3], `then the next ones in order (${pk.bucket})`);
await db.exec(`update public.mag_score_stats set n = 3 where symbol = 'S0' and bucket in ('${L[3]}', '${L[4]}')`);
pk = await pick(...L);
ok(pk.level_used === 'all MAG 7+' && pk.bucket === L[0] && pk.n === 99, `then all MAG 7+ with the finest bucket that has enough days (${pk.bucket})`);
await db.exec(`update public.mag_score_stats set n = 14 where symbol = 'S0' and bucket = '${L[0]}'`);
await db.exec(`update public.mag_score_stats set n = 15 where symbol = 'S0' and bucket = '${L[1]}'`);
pk = await pick(null, ...L.slice(1));
ok(pk.level_used === 'stock' && pk.bucket === L[1], 'with no flow the finest bucket that exists IS the stock level (a missing flow is not "looser")');
ok(!(await pick(null, null, null, null, null)), 'no state: no score');

// ================= 5) the live function: the flow, admin only =================
await db.exec('delete from public.mag_score_stats');
await db.exec('select public.mag_score_build()');
const TODAY = wk(LAST, 2)[1], lastFin = FIN[71 % 4];
await db.exec(`insert into public.symbol_sectors values ('S0', 'Technology'); insert into public.market_live values ('S0', 101, 1);
  insert into public.price_live (symbol, price, prev_close, market_state, ext_price, ext_change_pct, updated_at, day_open, day_high, day_low, quote_date)
    select s, ${lastFin}, ${lastFin}, 'PRE', ${lastFin * 1.012}, 1.2, now(), null, null, null, '${LAST}' from unnest(array['S0','S1','S2','S3','S4','S5']) s`);
const live = async () => (await q(`select * from public.mag_scores_v2('${TODAY}T13:00:00Z')`)).find(x => x.symbol === 'S0');
const asAdmin = on => db.exec(`select set_config('test.admin', '${on ? 'on' : 'off'}', false)`);
await asAdmin(true);
let a = await live();
ok(a.omen_note === 'ok' && iso(a.omen_date) === LAST && +a.omen_calls_usd === PREM[KIND[71 % 3]][0] && +a.omen_puts_usd === PREM[KIND[71 % 3]][1] && a.omen_label === KIND[71 % 3], `admin: yesterday's upload is returned (${iso(a.omen_date)}: calls ${a.omen_calls_usd}, puts ${a.omen_puts_usd} -> ${a.omen_label})`);
const BUCKET = 'y-dn|ysh-mid|ah-dn|gapup|grp-strong|' + KIND[71 % 3];
await db.exec(`insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, updated_at) values ('today', 'S0', '${BUCKET}', 'day', 20, 77.7, now()) on conflict ("window", symbol, bucket, slot) do update set n = 20, up_pct = 77.7`);
a = await live();
ok(+a.today_pct === 77.7 && a.today_level === 'stock' && a.today_n === 20, `the live state reaches the flow bucket "${BUCKET}" (${a.today_pct}%, ${a.today_level})`);
await asAdmin(false);
const na = await live();
ok(na.omen_note === null && na.omen_date === null && na.omen_calls_usd === null && na.omen_puts_usd === null && na.omen_label === null, 'a signed-in user who is not the admin gets no Omen numbers at all');
ok(+na.today_pct !== 77.7 && na.today_pct != null, `and the flow is not a factor in their TODAY score (${na.today_pct}%)`);
await asAdmin(true);
// the same state with no uploads at all gives the non-admin score, and says so
const keep = await q('select trading_date, symbol, call_premium, put_premium from public.omen_daily_summary');
await db.exec('delete from public.omen_daily_summary');
a = await live();
ok(a.omen_note === 'none' && a.omen_label === null && +a.today_pct === +na.today_pct, `admin with no upload: note "none", same score as everybody else (${a.today_pct}%)`);
// stale: the latest upload is day 66 (6 trading days before today)
await db.exec(`insert into public.omen_daily_summary (trading_date, symbol, call_premium, put_premium) values ${SYMS.map(s => `('${DAYS[66]}', '${s}', 300, 100)`).join(',')}`);
a = await live();
ok(a.omen_note === 'stale' && iso(a.omen_date) === DAYS[66] && a.omen_calls_usd === null && a.omen_label === null && +a.today_pct === +na.today_pct, `an upload older than 3 trading days is shown as stale and not used (${a.omen_note}, last upload ${iso(a.omen_date)})`);
// a stock missing from the latest upload
await db.exec('delete from public.omen_daily_summary');
await db.exec(`insert into public.omen_daily_summary (trading_date, symbol, call_premium, put_premium) values ${SYMS.filter(s => s !== 'S0').map(s => `('${LAST}', '${s}', 300, 100)`).join(',')}`);
a = await live();
ok(a.omen_note === 'none' && a.omen_date === null, 'a stock that is not in the latest upload: "none"');
// permissions
await db.exec('set role authenticated');
const okLive = await db.query(`select count(*)::int n from public.mag_scores_v2()`).then(x => x.rows[0].n, () => -1);
const denyOmen = await db.query(`select 1 from public.mag_omen_label(1, 2)`).then(() => false, () => true);
const denyPick = await db.query(`select * from public.mag_score_pick3('today', 'S0', 'x', null, null)`).then(() => false, () => true);
await db.exec('reset role'); await db.exec('set role anon');
const denyAnon = await db.query(`select * from public.mag_scores_v2()`).then(() => false, () => true);
await db.exec('reset role');
ok(okLive === 6 && denyOmen && denyPick && denyAnon, 'signed-in users can call only the live function; the helpers and the picker are service-only; anon is refused');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
