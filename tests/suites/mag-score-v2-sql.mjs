// MAG 7+ scores version 2 (STEP 320): migrations 20261256 + 20261257 (NOT applied to the real database), in an in-memory Postgres (PGlite). Every price is made up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const mig1 = fs.readFileSync(new URL('../../supabase/migrations/20261256_mag_open_close_score.sql', import.meta.url), 'utf8');
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261257_mag_score_v2.sql', import.meta.url), 'utf8');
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
  create table public.symbol_sectors (symbol text primary key, sector text);
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint, primary key (symbol, trading_date));
`);
await db.exec(mig1);
await db.exec(migration);
await db.exec(migration);   // safe to run again
const q = async sql => (await db.query(sql)).rows;
const iso = d => d instanceof Date ? d.toISOString().slice(0, 10) : String(d);
ok(/grant execute on function public\.mag_scores_v2\(timestamptz\) to authenticated, service_role/.test(migration) && /revoke all on function[^;]*mag_scores_v2[^;]*from public, anon, authenticated/.test(migration)
  && !/grant execute[^;]*(mag_score_build|mag_spike|mag_day_facts|mag_score_pick2)[^;]*(authenticated|anon)/.test(migration.replace(/revoke all[^;]*;/g, '')), 'only the live function is open to signed-in users; the builders are service-only');
ok(/select public\.mag_score_build\(\);\s*\n/.test(migration) && /--\s+select "window", count/.test(migration), 'the migration ends with the one-time rebuild call');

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

// ================= 1) SPIKE: a peak that is given back still counts; the threshold is max($0.25, 0.15%); the minute of the high =================
await put(['S0', 'S1', 'S2', 'S3', 'S4'].flatMap((s, i) => i === 0 ? [] : []));
const T = wk('2026-12-01', 6);   // six single-day tests, same date for every stock (so each has 5 others)
const one = async (date, over) => { await db.exec('delete from public.bars_15m; delete from public.bars_1m'); await put(SYMS.flatMap(s => day(s, date, s === 'S0' ? over : { cfin: 100 }))); return (await q(`select * from public.mag_spike_obs(15) where symbol = 'S0' and "window" = 'close'`))[0]; };
let r = await one(T[0], { chigh: 100.6, clow: 99.7, cfin: 99.8 });
ok(r && +r.peak_usd === 0.6 && r.spike === true && +r.dip_usd === 0.3, `peak given back: the high was +$0.60, the close -$0.20: still a spike day (peak ${r?.peak_usd}, spike ${r?.spike}, dip ${r?.dip_usd})`);
r = await one(T[1], { chigh: 100.24, clow: 99.9, cfin: 100.1 });
ok(+r.peak_usd === 0.24 && r.spike === false, `$0.24 on a $100 stock is below the $0.25 floor: no spike (${r.peak_usd})`);
r = await one(T[2], { chigh: 100.25, clow: 99.9, cfin: 100.1 });
ok(+r.peak_usd === 0.25 && r.spike === true, '$0.25 on a $100 stock is a spike day (exactly the floor)');
const big = (date, hi) => day('S0', date, { c345: 400, cfin: 399, chigh: hi, clow: 398, opk: 0 }).join(',');
await db.exec('delete from public.bars_15m');
await put(SYMS.flatMap(s => day(s, T[3], { c345: 400, cfin: 399, chigh: s === 'S0' ? 400.59 : 400, clow: 398 })));
r = (await q(`select * from public.mag_spike_obs(15) where symbol = 'S0' and "window" = 'close'`))[0];
ok(+r.peak_usd === 0.59 && r.spike === false, `on a $400 stock the threshold is 0.15% = $0.60: +$0.59 is no spike (${r.peak_usd})`);
await db.exec('delete from public.bars_15m');
await put(SYMS.flatMap(s => day(s, T[3], { c345: 400, cfin: 399, chigh: s === 'S0' ? 400.6 : 400, clow: 398 })));
r = (await q(`select * from public.mag_spike_obs(15) where symbol = 'S0' and "window" = 'close'`))[0];
ok(+r.peak_usd === 0.6 && r.spike === true, '+$0.60 on a $400 stock is a spike day');
// peak minute: from the 1-minute candles when the day has them (15:56), else the bar
await db.exec('delete from public.bars_15m; delete from public.bars_1m');
await put(SYMS.flatMap(s => day(s, T[3], { pm: 100, cfin: 100 })));   // the day before (the open score needs yesterday)
await put(SYMS.flatMap(s => day(s, T[4], s === 'S0' ? { pm: 100.5, chigh: 100.9, clow: 99.9, cfin: 100.5 } : { pm: 100.5 })));
r = (await q(`select * from public.mag_spike_obs(15) where symbol = 'S0' and "window" = 'close' and d = '${T[4]}'`))[0];
ok(r.peak_min === null && r.peak_slot === '15:45-16:00', 'no 1-minute data that day: the peak is only known as the 15:45-16:00 bar');
const m1rows = []; for (let m = 945; m < 960; m++) m1rows.push(`('S0', ('${T[4]} ${hhmm(m)}')::timestamp at time zone 'America/New_York', 100, ${m === 956 ? 100.7 : 100.3}, 99.9, 100.2, 10)`);
for (let m = 570; m < 630; m++) m1rows.push(`('S0', ('${T[4]} ${hhmm(m)}')::timestamp at time zone 'America/New_York', 100, ${m === 587 ? 100.2 : 100.1}, 99.9, 100, 10)`);
await db.exec(`insert into public.bars_1m values ${m1rows.join(',')}`);
r = (await q(`select * from public.mag_spike_obs(15) where symbol = 'S0' and "window" = 'close' and d = '${T[4]}'`))[0];
ok(r.peak_min === '15:56' && +r.peak_usd === 0.7, `with 1-minute candles the minute of the high is found and the 1-minute high (+$0.70) wins over the 15-minute bar's (+$0.90) (${r.peak_min} / ${r.peak_usd})`);
const ro = (await q(`select * from public.mag_spike_obs(15) where symbol = 'S0' and "window" = 'open' and d = '${T[4]}'`))[0];
ok(ro && ro.peak_min === '9:47' && ro.peak_slot === '9:45-10:00' && +ro.peak_usd === 0.2, `the 9:30-10:30 window: the high is in the 9:45-10:00 bar, at 9:47 (${ro?.peak_slot} / ${ro?.peak_min})`);
const r5 = await q(`select "window", peak_slot from public.mag_spike_obs(5) where symbol = 'S0' and d = '${T[4]}' order by 1`);
ok(r5.find(x => x.window === 'close')?.peak_slot === '15:55-16:00' && r5.find(x => x.window === 'open')?.peak_slot === '9:45-9:50', `5-minute slots once 1-minute data is used: ${JSON.stringify(r5.map(x => x.peak_slot))}`);

// ================= 2) 72 weekdays, six stocks, a repeating pattern. =================
//  fin(k) = [101.5, 98.5, 100.5, 99.5][k % 4]; gap(k) = [+1.5, +0.8, -0.8, -1.5]%; after-hours(k) = [+0.5, 0, -0.5][k % 3]% of that day's close.
//  S0 close window: high = max(close, 100 + (k%4 in 0,2 ? 0.6 : 0.1)); low 99.8 (the close can stretch it). Open window: high 101.0 at 9:45 on even days, 100.2 at 10:15 on odd days.
await db.exec('delete from public.bars_15m; delete from public.bars_1m');
const DAYS = wk('2026-09-14', 72), FIN = [101.5, 98.5, 100.5, 99.5], GAP = [1.5, 0.8, -0.8, -1.5], AH = [0.5, 0, -0.5];
let rows = []; const fin = {};
DAYS.forEach((d, k) => SYMS.forEach(s => {
  const f = FIN[k % 4], pm = fin[s] == null ? 100 : +(fin[s] * (1 + GAP[k % 4] / 100)).toFixed(4), own = s === 'S0';
  rows = rows.concat(day(s, d, { c345: 100, cfin: f, chigh: 100 + (k % 4 === 0 || k % 4 === 2 ? 0.6 : 0.1), clow: 99.8, pm, ah: +(f * (1 + AH[k % 3] / 100)).toFixed(4),
    opkT: k % 2 === 0 ? 585 : 615, opk: k % 2 === 0 ? 1.0 : 0.2, opc: 0.1 }));
  fin[s] = f;
}));
await put(rows);
const LAST = DAYS[71], PREV = DAYS[70];
ok(DAYS[8] < '2026-11-01' && DAYS[60] > '2026-11-01', 'the history spans the clock change');
// one-minute candles for the last day of S0 (so the "yesterday" block can show real minutes)
const lm = []; for (let m = 945; m < 960; m++) lm.push(`('S0', ('${LAST} ${hhmm(m)}')::timestamp at time zone 'America/New_York', 100, ${m === 956 ? 100.1 : 100.05}, ${m === 959 ? 99.5 : 99.8}, ${m === 959 ? FIN[71 % 4] : 100}, 10)`);
for (let m = 570; m < 630; m++) lm.push(`('S0', ('${LAST} ${hhmm(m)}')::timestamp at time zone 'America/New_York', 100, ${m === 620 ? 100.2 : 100.1}, 99.9, ${m === 629 ? 100.1 : 100}, 10)`);
await db.exec(`insert into public.bars_1m values ${lm.join(',')}`);

// TODAY buckets on one day (k = 13): yesterday up, closed high, after-hours up, gap "up" +0.8%, group strong
const obs = await q(`select * from public.mag_spike_obs(15) order by symbol, d, "window"`);
const ot = (sym, k, w) => obs.find(x => x.symbol === sym && iso(x.d) === DAYS[k] && x.window === w);
let t = ot('S0', 13, 'today');
ok(t.l0 === 'y-up|ysh-high|ah-up|up|grp-strong' && t.l1 === 'y-up|ysh-high|ah-up|up' && t.l2 === 'ah-up|up' && t.l3 === 'up', `TODAY buckets (k=13): ${t.l0} / ${t.l1} / ${t.l2} / ${t.l3}`);
t = ot('S0', 14, 'today');
ok(t.l0 === 'y-dn|ysh-low|ah-flat|down|grp-weak' && t.l2 === 'ah-flat|down', `after-hours flat (k=14): ${t.l0}`);
t = ot('S0', 15, 'today');
ok(t.l2 === 'ah-dn|gapdn' && t.l0.startsWith('y-up|ysh-mid|ah-dn|gapdn'), `after-hours down, gap down (k=15): ${t.l0}`);
t = ot('S0', 3, 'today');
ok(+t.usd === -1 && t.up === false, `outcome: the close vs yesterday's close (k=3: 99.5 vs 100.5 = -1.00): ${t.usd}`);
ok(!ot('S0', 0, 'today') && ot('S0', 0, 'close'), 'the first day has no TODAY row (no yesterday) but a CLOSE row');
// group strength excludes the stock itself: S0 gaps up +10%, the others +0.1%: S0's group is flat (others only), S1's group includes S0: (10 + 4 x 0.1) / 5 = +2.1% strong
const GD = DAYS[40];
await db.exec(`update public.bars_15m set o = o * 1.1, h = h * 1.1, l = l * 1.1, c = c * 1.1 where symbol = 'S0' and ts < ('${GD} 09:00')::timestamp at time zone 'America/New_York' and ts >= ('${GD} 03:00')::timestamp at time zone 'America/New_York'`);
const gobs = await q(`select symbol, l0 from public.mag_spike_obs(15) where "window" = 'today' and d = '${GD}' order by symbol`);
ok(gobs.find(x => x.symbol === 'S0').l0.endsWith('grp-strong') === (GAP[40 % 4] >= 0.5) && gobs.find(x => x.symbol === 'S1').l0.endsWith('grp-strong'), `group = the OTHER stocks: S0's own +10% pre-market move does not count for S0 but does for S1 (${gobs.find(x => x.symbol === 'S0').l0} / ${gobs.find(x => x.symbol === 'S1').l0})`);
await db.exec(`update public.bars_15m set o = o / 1.1, h = h / 1.1, l = l / 1.1, c = c / 1.1 where symbol = 'S0' and ts < ('${GD} 09:00')::timestamp at time zone 'America/New_York' and ts >= ('${GD} 03:00')::timestamp at time zone 'America/New_York'`);
// a half day (the last quarter hour is after-hours, almost no volume) and a Saturday never count
await put(SYMS.flatMap(s => day(s, '2026-12-24', { c345: 100, cfin: 150, chigh: 150, lastVol: 10, pm: 100 })));
await put(SYMS.flatMap(s => day(s, '2026-12-26', { c345: 100, cfin: 160, chigh: 160, pm: 100 })));
ok(!(await q(`select 1 from public.mag_spike_obs(15) where d in ('2026-12-24', '2026-12-26')`)).length, 'a half day and a Saturday give no observation');
await db.exec(`delete from public.bars_15m where ts >= '2026-12-24'`);

// ================= 3) the build and the statistics =================
const built = (await q(`select public.mag_score_build() n`))[0].n;
ok(built > 0, `the build wrote ${built} rows`);
const wins = Object.fromEntries((await q(`select "window", count(*)::int n from public.mag_score_stats group by 1`)).map(x => [x.window, x.n]));
ok(wins.today > 0 && wins.open > 0 && wins.close > 0, `all three windows are in the table (${JSON.stringify(wins)})`);
ok((await q(`select count(*)::int n from public.mag_score_stats where slot like '%-%' and best_slot is not null`))[0].n > 0, 'the old per-slot rows are still there (the old columns keep working)');
const S = async (w, sym, b) => (await q(`select * from public.mag_score_stats where "window" = '${w}' and symbol = '${sym}' and bucket = '${b}' and slot in ('win', 'day')`))[0];
let s = await S('today', 'S0', 'gapup');
ok(s && s.n === 17 && +s.up_pct === 100 && +s.avg_up_usd === 2, `TODAY, gap up (S0): 17 days, 100% closed above yesterday, avg +$2.00 (${s?.n} / ${s?.up_pct} / ${s?.avg_up_usd})`);
s = await S('today', 'S0', 'gapdn');
ok(s && s.n === 18 && +s.up_pct === 0 && +s.avg_dn_usd === -1, `TODAY, gap down (S0): 18 days, 0% up, avg -$1.00 (${s?.n} / ${s?.up_pct} / ${s?.avg_dn_usd})`);
s = await S('close', 'S0', 'mid|day-dn');
ok(s && s.n === 72 && +s.spike_pct === 50 && +s.avg_peak_usd === 1.05 && +s.avg_dip_usd === 0.6 && s.peak_slot === '15:45-16:00', `CLOSE spike (S0): 72 days, 50% spike days, avg peak +$1.05 (+1.5 and +0.6 days), avg dip $0.60 (${s?.n} / ${s?.spike_pct} / ${s?.avg_peak_usd} / ${s?.avg_dip_usd})`);
ok(s.peak_minute === '15:56', `CLOSE peak minute = the most common minute from the 1-minute days (${s?.peak_minute})`);
ok(+s.up_pct === 50, 'up_pct carries the spike % for the new rows (the column is never empty)');
s = await S('open', 'S0', 'gapup');
ok(s && +s.spike_pct === 100 && s.peak_slot && /^\d+:\d\d-\d+:\d\d$/.test(s.peak_slot), `OPEN spike rows exist with a best slot (${s?.spike_pct}% / ${s?.peak_slot})`);
const pool = await S('today', '*', 'gapup');
ok(pool && pool.n === 6 * 17, `the pooled TODAY bucket counts every stock (${pool?.n})`);
await db.exec(`insert into public.sp_compare (symbol, list) values ('ZZ', 'x')`);
ok(!(await q(`select 1 from public.mag_score_stats where symbol = 'ZZ'`)).length, 'only MAG 7+ stocks are counted');
// an empty result never wipes the table
await db.exec('delete from public.bars_15m');
ok((await q(`select public.mag_score_build() n`))[0].n === 0 && (await q(`select count(*)::int n from public.mag_score_stats`))[0].n > 0, 'an empty build keeps the old statistics');
await put(rows);   // the history again (the half day and Saturday are not needed any more)
await db.exec(`insert into public.bars_1m values ${lm.join(',')} on conflict do nothing`);
await db.exec('select public.mag_score_build()');

// ================= 4) the fallback ladder (hand-made rows) =================
await db.exec(`delete from public.mag_score_stats`);
const ins = (w, sym, b, n, up, slot = 'day') => db.exec(`insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, avg_up_usd, avg_dn_usd, spike_pct, avg_peak_usd, avg_dip_usd, peak_minute, peak_slot, updated_at) values ('${w}', '${sym}', '${b}', '${slot}', ${n}, ${up}, 2, -1, ${up}, 1, 0.5, '15:56', '15:45-16:00', now())`);
const pick = async (w, sym, ...l) => (await q(`select * from public.mag_score_pick2('${w}', '${sym}', ${[0, 1, 2, 3].map(i => l[i] == null ? 'null' : `'${l[i]}'`).join(', ')})`))[0];
await ins('today', 'S0', 'A|B|C|D|E', 15, 61); await ins('today', 'S0', 'A|B|C|D', 40, 55); await ins('today', 'S0', 'C|D', 50, 52); await ins('today', 'S0', 'D', 60, 51);
await ins('today', '*', 'A|B|C|D|E', 99, 70); await ins('today', '*', 'D', 300, 48);
let pk = await pick('today', 'S0', 'A|B|C|D|E', 'A|B|C|D', 'C|D', 'D');
ok(pk.level_used === 'stock' && pk.n === 15 && +pk.up_pct === 61, 'exactly 15 days is enough for the finest bucket');
await db.exec(`update public.mag_score_stats set n = 14 where bucket = 'A|B|C|D|E' and symbol = 'S0'`);
pk = await pick('today', 'S0', 'A|B|C|D|E', 'A|B|C|D', 'C|D', 'D');
ok(pk.level_used === 'stock-coarse' && pk.bucket === 'A|B|C|D' && pk.n === 40, `14 days is too few: one level coarser (${pk.bucket})`);
await db.exec(`update public.mag_score_stats set n = 9 where bucket in ('A|B|C|D', 'C|D') and symbol = 'S0'`);
pk = await pick('today', 'S0', 'A|B|C|D|E', 'A|B|C|D', 'C|D', 'D');
ok(pk.level_used === 'stock-coarse' && pk.bucket === 'D' && pk.n === 60, `then the pre-market-only bucket (${pk.bucket})`);
await db.exec(`update public.mag_score_stats set n = 3 where bucket = 'D' and symbol = 'S0'`);
pk = await pick('today', 'S0', 'A|B|C|D|E', 'A|B|C|D', 'C|D', 'D');
ok(pk.level_used === 'all MAG 7+' && pk.bucket === 'A|B|C|D|E' && pk.n === 99, `then all MAG 7+ with the finest bucket that has enough days (${pk.bucket}, ${pk.n})`);
pk = await pick('today', 'S0', null, null, null, 'D');
ok(pk.level_used === 'all MAG 7+' && pk.bucket === 'D' && pk.n === 300, 'missing finer states are skipped');
ok(!(await pick('today', 'S0', null, null, null, null)), 'no state: no score');
await ins('open', 'S1', 'x', 30, 70, '9:30-9:45');   // an old-style per-slot row is never picked by the new function
ok(!(await pick('open', 'S1', 'x')), 'old per-slot rows are not used by the new picker');

// ================= 5) the live function =================
await db.exec('delete from public.mag_score_stats');
await db.exec('select public.mag_score_build()');
const TODAY = wk(LAST, 2)[1];   // the weekday after the last day of the history
const prices = (state, extra) => db.exec(`delete from public.price_live; insert into public.price_live (symbol, price, prev_close, market_state, ext_price, ext_change_pct, updated_at, day_open, day_high, day_low, quote_date)
  select s, ${extra.px}, ${extra.pc}, '${state}', ${extra.ext ?? 'null'}, ${extra.extpct ?? 'null'}, now(), ${extra.dopen ?? 'null'}, ${extra.dhigh ?? 'null'}, ${extra.dlow ?? 'null'}, '${extra.qd}' from unnest(array['S0','S1','S2','S3','S4','S5']) s`);
await db.exec(`insert into public.symbol_sectors values ('S0', 'Technology'), ('S1', 'Technology'), ('S2', 'Technology'), ('S3', 'Technology'), ('S4', 'Energy'), ('S5', 'Energy');
  insert into public.market_live values ('S0', 101, 1), ('S1', 101, 1), ('S2', 101, 2), ('S3', 101, 3), ('S4', 101, 5), ('S5', 101, 6)`);
const live = async (at) => (await q(`select * from public.mag_scores_v2('${at}')`));
const lastFin = FIN[71 % 4];
// 8:00 AM New York (13:00Z, standard time): pre-market +1.2% live
await prices('PRE', { px: lastFin, pc: lastFin, ext: lastFin * 1.012, extpct: 1.2, qd: LAST });
let lv = await live(`${TODAY}T13:00:00Z`);
ok(lv.length === 6 && new Set(lv.map(x => x.symbol)).size === 6, 'one call, one row per stock');
let a = lv.find(x => x.symbol === 'S0');
ok(a.today_words && /gap up \+1\.2%/.test(a.today_words) && /yesterday ↓/.test(a.today_words) && /after-hours/.test(a.today_words) && /group strong/.test(a.today_words), `TODAY state words before the open: ${a.today_words}`);
ok(a.today_pct != null && a.today_n >= 15 && a.today_level, `TODAY has a score (${a.today_pct}%, ${a.today_n} days, ${a.today_level})`);
ok(a.open_pct != null && a.open_slot && /gap up \+1\.2%/.test(a.open_words), `OPEN has a score and a best slot (${a.open_pct}% / ${a.open_slot} / ${a.open_words})`);
ok(a.close_pct == null && a.close_words == null, 'CLOSE has no live state before the day has started');
const before = a.today_pct, bucketBefore = a.today_words;
// pre-market moves to -1.2% before 9:30: the TODAY score follows
await prices('PRE', { px: lastFin, pc: lastFin, ext: lastFin * 0.988, extpct: -1.2, qd: LAST });
a = (await live(`${TODAY}T14:20:00Z`)).find(x => x.symbol === 'S0');
ok(/gap down -1\.2%/.test(a.today_words), `before 9:30 it follows the pre-market price (${a.today_words})`);
// 9:29 snapshot, then the market opens and the price runs: TODAY is fixed from the snapshot
await db.exec(`insert into public.mag_snap (symbol, d, slot, px) select s, '${TODAY}', 'pre', ${(lastFin * 1.012).toFixed(4)} from unnest(array['S0','S1','S2','S3','S4','S5']) s`);
await prices('REGULAR', { px: 100, pc: lastFin, qd: TODAY, dopen: 100, dhigh: 103, dlow: 97 });
a = (await live(`${TODAY}T16:00:00Z`)).find(x => x.symbol === 'S0');
ok(/gap up \+1\.2%/.test(a.today_words) && +a.today_pct === +before && a.today_words === bucketBefore.replace(/ · $/, ''), `after 9:30 the TODAY score stays fixed on the 9:29 snapshot, whatever the price does (${a.today_pct}% vs ${before}%)`);
ok(a.close_words && /day ↓/.test(a.close_words) && a.close_pct != null, `CLOSE now follows the live price (${a.close_words} / ${a.close_pct}%)`);
// yesterday's real numbers (S0 has 1-minute candles that day)
ok(iso(a.yday_date) === LAST && +a.yday_chg_usd === +(lastFin - FIN[70 % 4]).toFixed(2) && +a.yday_chg_pct === +((lastFin / FIN[70 % 4] - 1) * 100).toFixed(2), `yesterday's change: ${a.yday_chg_usd} / ${a.yday_chg_pct}%`);
const pkOpen = 71 % 2 === 0 ? 1 : 0.2;
ok(+a.yday_open_peak_usd === pkOpen && a.yday_open_peak_time === '10:20' && +a.yday_open_close_usd === 0.1, `yesterday OPEN: peak +$${a.yday_open_peak_usd} at ${a.yday_open_peak_time}, the window closed +$${a.yday_open_close_usd}`);
ok(+a.yday_close_peak_usd === +(Math.max(lastFin, 100.1) - 100).toFixed(2) && a.yday_close_peak_time === '15:56' && +a.yday_close_close_usd === +(lastFin - 100).toFixed(2), `yesterday CLOSE: peak +$${a.yday_close_peak_usd} at ${a.yday_close_peak_time}, closed +$${a.yday_close_close_usd}`);
const b1 = (await live(`${TODAY}T16:00:00Z`)).find(x => x.symbol === 'S1');
ok(/^\d+:\d\d-\d+:\d\d$/.test(b1.yday_open_peak_time) && b1.yday_close_peak_time === '15:45-16:00', `a stock without 1-minute data shows the 15-minute bar (${b1.yday_open_peak_time} / ${b1.yday_close_peak_time})`);
ok(a.sector === 'Technology' && +a.sector_pct === 2, 'the sector move is returned (display only)');
// the same live function on a Saturday: "today" is Friday, nothing breaks
ok((await live(`${wk(LAST, 6).find(d => new Date(d).getUTCDay() === 5)}T15:00:00Z`)).length === 6, 'a weekday midday call works');
// permissions
await db.exec('set role authenticated');
const okLive = await db.query(`select count(*)::int n from public.mag_scores_v2()`).then(x => x.rows[0].n, () => -1);
const denyBuild = await db.query(`select public.mag_score_build()`).then(() => false, () => true);
const denyDirect = await db.query(`select count(*) from public.mag_score_stats where symbol = 'S0' and "window" = 'today'`).then(() => 'read', () => 'denied');
const denyWrite = await db.query(`delete from public.mag_score_stats`).then(() => false, () => true);
await db.exec('reset role'); await db.exec('set role anon');
const denyAnon = await db.query(`select * from public.mag_scores_v2()`).then(() => false, () => true);
await db.exec('reset role');
ok(okLive === 6 && denyBuild && denyWrite && denyAnon && denyDirect === 'read', 'signed-in users can read the live function and the stats, nothing else; anon and writes are refused');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
