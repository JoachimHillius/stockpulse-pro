// MAG 7+ Open / Close score: migration 20261256 (NOT applied to the real database), in an in-memory Postgres (PGlite). Every price is made up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261256_mag_open_close_score.sql', import.meta.url), 'utf8');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_|net\.http/i.test(migration), 'the migration has no address, key, secret or outside call');
ok(['mag_score_stats', 'mag_snap'].every(t => new RegExp('alter table public\\.' + t + ' enable row level security').test(migration) && new RegExp('revoke all on public\\.' + t + ' from public, anon, authenticated').test(migration))
  && /grant select on public\.mag_score_stats to authenticated/.test(migration) && !/grant (insert|update|delete)[^;]*(mag_score_stats|mag_snap)[^;]*authenticated/i.test(migration), 'both tables: row security on, nothing for anon, read-only for signed-in users on the stats, nothing on the snapshots');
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
await db.exec(migration);
await db.exec(migration);   // safe to run again
const q = async sql => (await db.query(sql)).rows;
ok((await q(`select count(*)::int n from cron.job where jobname like 'mag-s%'`))[0].n === 4, 'run twice: exactly four cron jobs');
const jobs = Object.fromEntries((await q(`select jobname, schedule from cron.job where jobname like 'mag-s%'`)).map(r => [r.jobname, r.schedule]));
ok(jobs['mag-score-build-pm'] === '30 0,1 * * 2-6' && jobs['mag-score-build-am'] === '30 10,11 * * 1-5' && jobs['mag-snap-pre'] === '29 13,14 * * 1-5' && jobs['mag-snap-hr'] === '45 18,19 * * 1-5', 'cron: 8:30 PM and 6:30 AM New York (both clock changes), the 9:29 AM and 2:45 PM snapshots');

// ---- made-up bars. Times are written in NEW YORK time; Postgres turns them into UTC, so summer and standard time both come out right.
const SYMS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'];
await db.exec(`insert into public.sp_compare (symbol, list) values ${SYMS.map(s => `('${s}', 'mag7')`).join(',')}, ('NOTMAG', 'other')`);
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
// one day of one stock as 15-minute bars. s1..s3: closes of the three morning slots; the day: open, hi (11:00 bar), lo (11:15 bar), o1445, c345 (15:30 bar close), cfin (15:45 bar close), pm (last pre-market close).
function day(sym, date, x) {
  const o = x.open ?? 100, mid = x.mid ?? o, rows = [];
  const add = (t, bo, bh, bl, bc, v = 1000) => rows.push(`('${sym}', ('${date} ${hhmm(t)}')::timestamp at time zone 'America/New_York', ${bo}, ${bh}, ${bl}, ${bc}, ${v})`);
  if (x.pm != null) { add(240, x.pm, x.pm, x.pm, x.pm, 0); add(555, x.pm, x.pm, x.pm, x.pm, 0); }
  const s1 = x.s1 ?? o, s2 = x.s2 ?? s1, s3 = x.s3 ?? s2;
  for (let t = 570; t <= 945; t += 15) {
    if (x.skip && x.skip.includes(t)) continue;
    let bo = mid, bh = mid, bl = mid, bc = mid, v = 1000;
    if (t === 570) { bo = o; bc = s1; }
    else if (t === 585) { bo = s1; bc = s2; }
    else if (t === 600) { bo = s2; bc = s2; }
    else if (t === 615) { bo = s2; bc = s3; }
    else if (t === 660 && x.hi != null) bh = x.hi;
    else if (t === 675 && x.lo != null) bl = x.lo;
    else if (t === 885) { bo = x.o1445 ?? mid; bc = bo; }
    else if (t === 900 || t === 915) { bo = x.o1445 ?? mid; bc = bo; }
    else if (t === 930) { bo = x.o1445 ?? mid; bc = x.c345 ?? mid; }
    else if (t === 945) { bo = x.c345 ?? mid; bc = x.cfin ?? bo; v = x.lastVol ?? 1000; }
    bh = Math.max(bh, bo, bc); bl = Math.min(bl, bo, bc);
    add(t, bo, bh, bl, bc, v);
  }
  return rows;
}
const put = async rows => { for (let i = 0; i < rows.length; i += 400) await db.exec(`insert into public.bars_15m values ${rows.slice(i, i + 400).join(',')}`); };

// ---- scenario 1: 36 weekdays from 2026-10-12 to 2026-11-27 (the clocks change on 11-01), six stocks, one repeating pattern of four days
const days = []; for (let d = new Date(Date.UTC(2026, 9, 12)); days.length < 36; d = new Date(d.getTime() + 864e5)) if (d.getUTCDay() >= 1 && d.getUTCDay() <= 5) days.push(d.toISOString().slice(0, 10));
const GAP = [1.5, 0.8, -0.8, -1.5];
const spec = (sym, k, prevFin) => {
  const own = sym === 'S0', m = k % 4;
  const c345 = own ? (k % 2 === 0 ? 101 : 99) : [101, 99, 100.2, 99.9][m];
  const cfin = own ? [101.5, 98.5, 100.5, 99.5][m] : c345 + 0.5;
  const pm = prevFin == null ? 100 : +(prevFin * (1 + GAP[m] / 100)).toFixed(4);
  return { open: 100, mid: 100, hi: 103, lo: 97, o1445: 100, c345, cfin, pm, s1: 100.5, s2: 101, s3: 101.5 };
};
const fin = {}; let rows = [];
days.forEach((d, k) => { for (const s of SYMS) { const x = spec(s, k, fin[s]); rows = rows.concat(day(s, d, x)); fin[s] = x.cfin; } });
await put(rows);
ok((await q(`select count(*)::int n from public.bars_15m where symbol = 'S0' and ts = '2026-10-14T13:30:00Z'`))[0].n === 1 && (await q(`select count(*)::int n from public.bars_15m where symbol = 'S0' and ts = '2026-11-10T14:30:00Z'`))[0].n === 1,
  'the 9:30 AM bar is 13:30 UTC in summer time (10-14) and 14:30 UTC in standard time (11-10)');
// a half day: the last quarter hour is after-hours (almost no volume) and it ends hugely up. And a Saturday. Neither may count.
const half = '2026-12-01';
await put(SYMS.flatMap(s => day(s, half, { open: 100, mid: 100, hi: 103, lo: 97, o1445: 100, c345: 101, cfin: 150, pm: 100, lastVol: 10 })));
await put(SYMS.flatMap(s => day(s, '2026-12-05', { open: 100, c345: 101, cfin: 160, pm: 100 })));   // a Saturday

const obs = await q(`select * from public.mag_score_obs(15) order by symbol, d, "window", slot`);
const o1 = (sym, d, w, slot) => obs.find(r => r.symbol === sym && String(r.d.toISOString?.().slice(0, 10) ?? r.d) === d && r.window === w && (!slot || r.slot === slot));
const d0 = days[8], d1 = days[29];   // k = 8 (k%4 = 0, summer time) and k = 29 (k%4 = 1, standard time)
ok(days[8] < '2026-11-01' && days[29] > '2026-11-01', `the two test days are on both sides of the clock change (${d0} and ${d1})`);
const c8 = o1('S0', d0, 'close'), c29 = o1('S0', d1, 'close');
ok(c8.l0 === 'mid|day-up|hr-up|grp-strong' && c8.l1 === 'mid|day-up|hr-up' && c8.l2 === 'mid|day-up', `3:45 state, summer day: ${c8.l0}`);
ok(c29.l0 === 'mid|day-dn|hr-dn|grp-weak' && c29.l2 === 'mid|day-dn', `3:45 state, standard-time day: ${c29.l0}`);
ok(c8.slot === '15:45-16:00' && c8.up === true && +c8.usd === 0.5 && c29.up === false && +c29.usd === -0.5, 'the outcome is the 15:45 bar: close vs open (+0.50 up, -0.50 down)');
const op8 = o1('S0', d0, 'open', '9:30-9:45');
ok(op8.l0 === 'gapup|prev-dn|grp-strong' && op8.l1 === 'gapup|prev-dn' && op8.l2 === 'gapup', `9:30 state, summer day: ${op8.l0} (gap up +1.5%, yesterday down, group strong)`);
const op29 = o1('S0', d1, 'open', '9:30-9:45');
ok(op29.l0 === 'up|prev-up|grp-strong' && op29.l2 === 'up', `9:30 state, standard-time day: ${op29.l0}`);
ok(['9:30-9:45', '9:45-10:00', '10:00-10:30'].every(sl => o1('S0', d0, 'open', sl)) && o1('S0', d0, 'open', '9:30-9:45').up === true && +o1('S0', d0, 'open', '9:30-9:45').usd === 0.5 && +o1('S0', d0, 'open', '10:00-10:30').usd === 0.5, 'three open slots: 9:30-9:45, 9:45-10:00 and 10:00-10:30 (two bars), each close vs open');
ok(!obs.some(r => String(r.d.toISOString?.().slice(0, 10) ?? r.d) === half || String(r.d.toISOString?.().slice(0, 10) ?? r.d) === '2026-12-05'), 'the half day (last quarter hour after-hours) and the Saturday give no observation');
ok(!obs.some(r => r.symbol === 'S0' && r.d.toISOString().slice(0, 10) === days[0] && r.window === 'open') && obs.some(r => r.symbol === 'S0' && r.d.toISOString().slice(0, 10) === days[0] && r.window === 'close'), 'the first day has no yesterday: no gap, so no morning observation, but its closing observation is there');

// the statistics
const rowsStat = await q(`select * from public.mag_score_rows(15)`);
const st = (w, sym, b, slot) => rowsStat.find(r => r.window === w && r.symbol === sym && r.bucket === b && (!slot || r.slot === slot));
const s0c = st('close', 'S0', 'mid|day-up|hr-up');
ok(s0c.n === 18 && +s0c.up_pct === 50 && +s0c.avg_up_usd === 0.5 && +s0c.avg_dn_usd === -0.5 && s0c.best_slot === '15:45-16:00', `S0 close bucket "mid|day-up|hr-up": ${s0c.n} days, ${s0c.up_pct}% up, avg +$0.50 / -$0.50 (18, 50%)`);
ok(st('close', 'S0', 'mid|day-up|hr-up|grp-strong').n === 9, 'the deepest S0 bucket has 9 days (the group factor splits it: fewer days than the coarser one)');
const pooled = st('close', '*', 'mid|day-up|hr-up');
ok(pooled && pooled.n === 6 * 18 && +pooled.up_pct > 50, `the pooled bucket counts every stock (${pooled?.n} days = 6 stocks x 18)`);
ok(!rowsStat.some(r => r.symbol === 'S0' && r.window === 'close' && r.bucket.startsWith('high')), 'no bucket for a position nobody was in');
ok(!rowsStat.some(r => r.symbol === 'NOTMAG'), 'only the MAG 7+ list is used');

// ---- group strength never includes the stock itself; the half day stays out (scenario 2: one day, S0 +5%, the others -1%)
await db.exec('delete from public.bars_15m');
await put(SYMS.flatMap(s => day(s, '2026-12-15', { open: 100, mid: 100, hi: 106, lo: 94, o1445: 100, c345: s === 'S0' ? 105 : 99, cfin: 100, pm: 100 })));
const g1 = await q(`select symbol, l0, l2 from public.mag_score_obs(15) where "window" = 'close' order by symbol`);
ok(g1.find(r => r.symbol === 'S0').l0 === 'high|day-up|hr-up|grp-weak', `S0 is +5% while the other five are -1%: its group is weak (${g1.find(r => r.symbol === 'S0').l0}), not pulled up by itself`);
ok(g1.find(r => r.symbol === 'S1').l0 === 'mid|day-dn|hr-dn|grp-flat', `S1: the group = S0 +5% and four others -1% = +0.2% = flat, without S1 itself (${g1.find(r => r.symbol === 'S1').l0})`);
await db.exec('delete from public.bars_15m');
await put(['S0', 'S1'].flatMap(s => day(s, '2026-12-15', { open: 100, c345: 101, cfin: 102, pm: 100 })));
ok((await q(`select count(*)::int n from public.mag_score_obs(15) where "window" = 'close'`))[0].n === 2 && (await q(`select l0 from public.mag_score_obs(15) where "window" = 'close' limit 1`))[0].l0 === null, 'with fewer than 3 other stocks the group is unknown: no deepest bucket, only the coarser ones');

// ---- best slot: 24 days, one state for everybody. 9:30-9:45 up 16 of 23 (70%), 10:00-10:30 up 8 of 23 (35%), 9:45-10:00 up 13 of 13 (100%) but for S0 only 13 days (its 9:45 bar is missing later)
await db.exec('delete from public.bars_15m');
const d24 = days.slice(0, 24); let r2 = [];
d24.forEach((d, k) => { for (const s of SYMS) {
  const s1 = k <= 16 ? 101 : 99, s2 = s1 + 1, s3 = s2 + (k < 9 ? 1 : -1);
  r2 = r2.concat(day(s, d, { open: 100, mid: 100, hi: 103, lo: 97, o1445: 100, c345: 101, cfin: 101, pm: 101.2, s1, s2, s3, skip: s === 'S0' && k >= 14 ? [585] : [] }));
} });
await put(r2);
const sl = await q(`select * from public.mag_score_rows(15) where "window" = 'open' and symbol = 'S0' and bucket = 'up' order by slot`);
const sl1 = sl.find(r => r.slot === '9:30-9:45'), sl2 = sl.find(r => r.slot === '9:45-10:00'), sl3 = sl.find(r => r.slot === '10:00-10:30');
ok(sl1 && sl1.n === 23 && +sl1.up_pct === 69.6 && sl2.n === 13 && +sl2.up_pct === 100 && sl3.n === 23 && +sl3.up_pct === 34.8, `slots: 9:30-9:45 ${sl1?.up_pct}% of ${sl1?.n}, 9:45-10:00 ${sl2?.up_pct}% of ${sl2?.n}, 10:00-10:30 ${sl3?.up_pct}% of ${sl3?.n}`);
ok(sl.every(r => r.best_slot === '9:30-9:45'), `best slot = the biggest distance from 50% among slots with 15+ days: 9:30-9:45 (the 13-day slot at 100% is ignored): ${[...new Set(sl.map(r => r.best_slot))]}`);
const slAll = await q(`select * from public.mag_score_rows(15) where "window" = 'open' and symbol = 'S1' and bucket = 'up'`);
ok(slAll.length === 3 && slAll.every(r => r.n === 23), 'a stock with all its bars has 23 days in every slot');

// ---- the stats table by hand, for the fallback order
await db.exec(`delete from public.mag_score_stats`);
const L0 = 'mid|day-up|hr-up|grp-strong', L1 = 'mid|day-up|hr-up', L2 = 'mid|day-up', SL = '15:45-16:00';
const ins = (sym, b, n, up, w = 'close', slot = SL, best = slot) => db.exec(`insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, avg_up_usd, avg_dn_usd, best_slot) values ('${w}', '${sym}', '${b}', '${slot}', ${n}, ${up}, 3.8, -2.1, '${best}')`);
await ins('S0', L0, 20, 62); await ins('S0', L1, 30, 55);
await ins('S1', L0, 10, 90); await ins('S1', L1, 20, 45);
await ins('S2', L0, 14, 70); await ins('S2', L1, 9, 70); await ins('S2', L2, 16, 41);
await ins('*', L1, 80, 53); await ins('*', L2, 120, 54);
const pick = async (sym, l0 = L0, l1 = L1, l2 = L2) => (await q(`select * from public.mag_score_pick('close', '${sym}', ${l0 ? `'${l0}'` : 'null'}, ${l1 ? `'${l1}'` : 'null'}, ${l2 ? `'${l2}'` : 'null'})`))[0];
let p = await pick('S0'); ok(p.level_used === 'stock' && p.bucket === L0 && p.n === 20 && +p.up_pct === 62, 'fallback: the stock\'s own deepest bucket with 15+ days is used first (level "stock")');
p = await pick('S1'); ok(p.level_used === 'stock-coarse' && p.bucket === L1 && p.n === 20, 'fallback: deepest bucket has 10 days (<15) → the next coarser one without the group (level "stock-coarse")');
p = await pick('S2'); ok(p.level_used === 'stock-coarse' && p.bucket === L2 && p.n === 16, 'fallback: 14 and 9 days → the coarsest stock bucket with 16 days');
p = await pick('S3'); ok(p.level_used === 'all MAG 7+' && p.bucket === L1 && p.n === 80, 'fallback: nothing for the stock → all MAG 7+ pooled (its deepest bucket with 15+ days: here the one without the group)');
p = await pick('S3', null, null, L2); ok(p.level_used === 'all MAG 7+' && p.bucket === L2 && p.n === 120, 'fallback: only the first factor known → the pooled bucket for that');
p = await pick('S5', 'high|day-dn|hr-dn|grp-weak', 'high|day-dn|hr-dn', 'high|day-dn'); ok(p === undefined, 'no bucket anywhere with 15+ days (not even pooled): no score, nothing is made up');
await ins('S5', L0, 15, 80); p = await pick('S5'); ok(p && p.n === 15, 'exactly 15 days is enough');
await db.exec(`insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, best_slot) values ('open', 'S0', 'x', '9:30-9:45', 20, 99, '9:45-10:00'), ('open', 'S0', 'x', '9:45-10:00', 20, 61, '9:45-10:00')`);
p = (await q(`select * from public.mag_score_pick('open', 'S0', 'x', null, null)`))[0]; ok(+p.up_pct === 61 && p.slot === '9:45-10:00', 'the open score is the row of the best slot, not another slot of the same bucket');
await db.exec(`delete from public.mag_score_stats where bucket = 'x'`);

// ---- the live function
const D = '2026-12-16';
await db.exec(`
  insert into public.price_live (symbol, price, prev_close, market_state, ext_price, ext_change_pct, updated_at, day_open, day_high, day_low, quote_date)
    select s, 101, 100, 'REGULAR', null, null, now(), 100, 103, 97, '${D}' from unnest(array['S0','S1','S2','S3','S4','S5']) s;
  insert into public.mag_snap (symbol, d, slot, px) select s, '${D}', 'h1445', 100 from unnest(array['S0','S1','S2','S3','S4','S5']) s;
  insert into public.symbol_sectors values ('S0', 'Technology'), ('S1', 'Technology'), ('S2', 'Technology'), ('S3', 'Technology'), ('S4', 'Energy'), ('S5', 'Energy');
  insert into public.market_live values ('S0', 101, 1), ('S1', 101, 1), ('S2', 101, 2), ('S3', 101, 3), ('S4', 101, 5), ('S5', 101, 6);
  insert into public.price_history values ('S0', '2026-12-15', 100, 102, 99, 101, 1), ('S1', '2026-12-15', 100, 102, 99, 101, 1), ('S2', '2026-12-15', 100, 102, 99, 101, 1), ('S3', '2026-12-15', 100, 102, 99, 101, 1), ('S4', '2026-12-15', 100, 102, 99, 101, 1), ('S5', '2026-12-15', 100, 102, 99, 101, 1);
`);
const live = async (iso) => Object.fromEntries((await q(`select * from public.mag_open_close_score('${iso}')`)).map(r => [r.symbol, r]));
let sc = await live('2026-12-16T20:40:00Z');   // 15:40 New York
ok(Object.keys(sc).length === 6 && Object.values(sc).every(r => r.window === 'close'), '15:40 New York: the close score, one row for each of the six stocks');
ok(sc.S0.level_used === 'stock' && +sc.S0.up_pct === 62 && sc.S0.n_days === 20 && sc.S0.bucket_used === L0, 'S0: own deepest bucket');
ok(sc.S1.level_used === 'stock-coarse' && sc.S1.n_days === 20 && sc.S2.level_used === 'stock-coarse' && sc.S2.n_days === 16 && sc.S3.level_used === 'all MAG 7+' && sc.S3.n_days === 80, 'the other stocks fall back as the table says, and the level used is reported with its days');
ok(sc.S0.state_words === 'middle of range · day ↑ · last hr ↑ · group strong' && +sc.S0.avg_up_usd === 3.8 && +sc.S0.avg_dn_usd === -2.1 && sc.S0.best_slot === null, `state words: "${sc.S0.state_words}"; average +$3.80 / -$2.10; best slot only for the morning`);
ok(sc.S0.sector === 'Technology' && +sc.S0.sector_pct === 2 && sc.S4.sector === 'Energy' && sc.S4.sector_pct === null, 'sector move (display only): the other 3 Technology stocks average +2.00%; Energy has fewer than 3 others → none');
ok(sc.S4.level_used === 'all MAG 7+' && sc.S3.level_used === 'all MAG 7+', 'stocks with no history of their own use the pooled MAG 7+ bucket');
await db.exec(`delete from public.mag_snap where symbol = 'S0' and slot = 'h1445'`);
sc = await live('2026-12-16T20:40:00Z');
ok(sc.S0.state_words === 'middle of range · day ↑ · group strong' && sc.S0.bucket_used === L2 && sc.S0.level_used === 'all MAG 7+', 'no 2:45 snapshot: the last-hour factor is left out of the words and only the first-factor bucket is looked up');
await db.exec(`insert into public.mag_snap (symbol, d, slot, px) values ('S0', '${D}', 'h1445', 100)`);
// windows, standard time (December) and summer time (July)
const win = async iso => (await live(iso)).S0.window;
const table = [['2026-12-16T13:59:00Z', 'close'], ['2026-12-16T14:00:00Z', 'open'], ['2026-12-16T14:35:00Z', 'open'], ['2026-12-16T15:30:00Z', 'open'], ['2026-12-16T16:00:00Z', 'open'], ['2026-12-16T20:29:00Z', 'open'], ['2026-12-16T20:30:00Z', 'close'], ['2026-12-16T21:00:00Z', 'close'], ['2026-12-16T21:01:00Z', 'close'],
  ['2026-07-15T12:59:00Z', 'close'], ['2026-07-15T13:00:00Z', 'open'], ['2026-07-15T13:35:00Z', 'open'], ['2026-07-15T14:30:00Z', 'open'], ['2026-07-15T19:29:00Z', 'open'], ['2026-07-15T19:30:00Z', 'close'], ['2026-07-15T20:00:00Z', 'close'], ['2026-07-15T20:01:00Z', 'close']];
const got = []; for (const [iso, want] of table) got.push([iso, await win(iso), want]);
ok(got.every(([, a, b]) => a === b), `window by New York time, both clock settings: ${got.filter(([, a, b]) => a !== b).map(g => g.join(' ')).join('; ') || 'all 17 times right (open 9:00-10:30 and until 15:30, close 15:30-16:00 and overnight)'}`);

// the morning: pre-market state from price_live (PRE), yesterday from price_history
await db.exec(`update public.price_live set market_state = 'PRE', ext_price = 101.4, ext_change_pct = 1.4, price = 100, day_open = null, day_high = null, day_low = null`);
await db.exec(`delete from public.mag_score_stats; delete from public.mag_snap`);
const OB = 'gapup|prev-up|grp-strong';
for (const [slot, up] of [['9:30-9:45', 50], ['9:45-10:00', 62], ['10:00-10:30', 40]]) await db.exec(`insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct, avg_up_usd, avg_dn_usd, best_slot) values ('open', 'S0', '${OB}', '${slot}', 21, ${up}, 3.8, -2.1, '9:45-10:00')`);
sc = await live('2026-12-16T14:20:00Z');   // 9:20 New York
ok(sc.S0.window === 'open' && +sc.S0.up_pct === 62 && sc.S0.best_slot === '9:45-10:00' && sc.S0.n_days === 21 && sc.S0.level_used === 'stock', 'morning: the best slot\'s row of the bucket (62% for 9:45-10:00, 21 days)');
ok(sc.S0.state_words === 'gap up +1.4% · prev day ↑ · group strong', `morning state words: "${sc.S0.state_words}"`);
await db.exec(`update public.price_live set market_state = 'REGULAR', ext_price = null, ext_change_pct = null, price = 101, day_open = 100`);
sc = await live('2026-12-16T14:40:00Z');
ok(sc.S0.up_pct === null && sc.S0.state_words === null, 'after the open without a 9:29 snapshot the pre-market state is unknown: no score, no made-up words');
await db.exec(`insert into public.mag_snap (symbol, d, slot, px) select s, '${D}', 'pre', 101.4 from unnest(array['S0','S1','S2','S3','S4','S5']) s`);
sc = await live('2026-12-16T14:40:00Z');
ok(+sc.S0.up_pct === 62 && sc.S0.state_words === 'gap up +1.4% · prev day ↑ · group strong', 'with the 9:29 snapshot the morning score stays all through the open');

// ---- snapshots
await db.exec(`delete from public.mag_snap; update public.price_live set market_state = 'PRE', ext_price = 101.4, price = 100, updated_at = '2026-12-16T14:28:00Z'`);
const take = async iso => (await q(`select public.mag_snap_take('${iso}') n`))[0].n;
ok(await take('2026-12-16T14:29:00Z') === 6, '9:29 New York (14:29 UTC in winter): the pre-market price of all six is saved');
ok(await take('2026-12-16T14:30:00Z') === 0 && (await q(`select count(*)::int n from public.mag_snap`))[0].n === 6, 'a second call the same morning saves nothing more');
ok((await q(`select px from public.mag_snap where symbol = 'S0' and slot = 'pre'`))[0].px == 101.4, 'the pre-market price saved is the extended-hours price');
ok(await take('2026-12-16T13:29:00Z') === 0 && await take('2026-12-16T15:29:00Z') === 0, 'the 8:29 and 10:29 firings of the other clock setting do nothing');
await db.exec(`update public.price_live set market_state = 'REGULAR', price = 100.5, updated_at = '2026-12-16T19:44:00Z'`);
ok(await take('2026-12-16T19:45:00Z') === 6 && (await q(`select px from public.mag_snap where symbol = 'S0' and slot = 'h1445'`))[0].px == 100.5, '2:45 PM New York (19:45 UTC): the price of all six is saved');
await db.exec(`update public.price_live set market_state = 'PRE', ext_price = 99, updated_at = '2026-07-15T13:28:00Z'`);
ok(await take('2026-07-15T13:29:00Z') === 6, 'summer time: 9:29 New York is 13:29 UTC');
ok(await take('2026-12-19T14:29:00Z') === 0, 'a Saturday saves nothing');
await db.exec(`update public.price_live set updated_at = '2026-12-01T00:00:00Z', market_state = 'REGULAR'`);
ok(await take('2026-12-17T19:45:00Z') === 0, 'an old quote (not updated in 15 minutes) is never saved');

// ---- the nightly build and its gate
await db.exec('delete from public.bars_15m; delete from public.mag_score_stats');
let r3 = []; const fin2 = {}; days.slice(0, 12).forEach((d, k) => { for (const s of SYMS) { const x = spec(s, k, fin2[s]); r3 = r3.concat(day(s, d, x)); fin2[s] = x.cfin; } }); await put(r3);
const built = (await q(`select public.mag_score_build() n`))[0].n;
const cnt = (await q(`select count(*)::int n, count(distinct "window")::int w from public.mag_score_stats`))[0];
ok(built > 0 && cnt.n === built && cnt.w === 2, `mag_score_build() fills the table (${built} rows, both windows)`);
const before = cnt.n; await db.exec('delete from public.bars_15m');
ok((await q(`select public.mag_score_build() n`))[0].n === 0 && (await q(`select count(*)::int n from public.mag_score_stats`))[0].n === before, 'an empty result never wipes the old statistics');
await put(r3);
const gate = async iso => (await q(`select public.mag_score_build_gate('${iso}') n`))[0].n;
ok(await gate('2026-12-16T01:30:00Z') > 0 && await gate('2026-12-16T11:30:00Z') > 0, 'winter: 8:30 PM (01:30 UTC) and 6:30 AM (11:30 UTC) New York build');
ok(await gate('2026-12-16T00:30:00Z') === 0 && await gate('2026-12-16T10:30:00Z') === 0, 'winter: the 7:30 PM and 5:30 AM firings of the other clock setting do nothing');
ok(await gate('2026-07-15T00:30:00Z') > 0 && await gate('2026-07-15T10:30:00Z') > 0 && await gate('2026-07-15T01:30:00Z') === 0, 'summer: 00:30 UTC (8:30 PM) and 10:30 UTC (6:30 AM) build; 01:30 UTC (9:30 PM) does not');
ok(await gate('2026-12-20T01:30:00Z') === 0 && await gate('2026-12-19T11:30:00Z') === 0 && await gate('2026-12-19T01:30:00Z') > 0, 'Friday 8:30 PM (Saturday 01:30 UTC) builds; Saturday 8:30 PM and 6:30 AM do not');

// ---- from 20 full days of 1-minute candles the slots are 5 minutes long
await db.exec('delete from public.bars_15m; delete from public.mag_score_stats; delete from public.bars_1m');
const d21 = days.slice(0, 21);
for (const s of SYMS.slice(0, 4)) for (const d of d21) await db.exec(`
  insert into public.bars_1m select '${s}', (('${d}'::date + time '09:30') + g * interval '1 minute') at time zone 'America/New_York', 100, 100, 100, 100, 100 from generate_series(0, 389) g;
  insert into public.bars_1m values ('${s}', (('${d}'::date + time '09:29') at time zone 'America/New_York'), 100, 100, 100, 100, 0)`);
const b5 = await q(`select * from public.mag_score_bars(5) where symbol = 'S0' and d = '${d21[0]}' and t in (570, 575) order by t`);
ok(b5.length === 2 && +b5[0].v === 500 && +b5[0].o === 100, 'the 5-minute bars add the five 1-minute volumes (5 x 100)');
const nb = (await q(`select public.mag_score_build() n`))[0].n;
const slots5 = (await q(`select distinct slot from public.mag_score_stats where "window" = 'open' order by slot`)).map(r => r.slot);
ok(nb > 0 && slots5.length === 12 && slots5.includes('9:30-9:35') && slots5.includes('10:25-10:30') && (await q(`select distinct slot from public.mag_score_stats where "window" = 'close' order by slot`)).length === 3,
  `with 20+ full days of 1-minute candles the slots are 5 minutes: ${slots5.length} morning slots and 3 closing slots`);

// ---- who can do what
const asRole = async (role, sql) => { await db.exec(`set role ${role}`); try { return await db.query(sql); } catch (e) { return e; } finally { await db.exec('reset role'); } };
ok(await asRole('anon', 'select * from public.mag_open_close_score()') instanceof Error && await asRole('anon', 'select * from public.mag_score_stats') instanceof Error, 'anon can neither run the live score nor read the statistics');
ok(!(await asRole('authenticated', 'select * from public.mag_open_close_score()') instanceof Error) && !(await asRole('authenticated', 'select * from public.mag_score_stats') instanceof Error), 'a signed-in user can run the live score and read the statistics');
ok(await asRole('authenticated', 'select * from public.mag_snap') instanceof Error, 'a signed-in user cannot read the snapshot table');
ok(await asRole('authenticated', `insert into public.mag_score_stats ("window", symbol, bucket, slot, n, up_pct) values ('open', 'X', 'x', 'x', 99, 99)`) instanceof Error, 'a signed-in user cannot write statistics');
ok((await asRole('authenticated', 'select public.mag_score_build()')) instanceof Error && (await asRole('authenticated', 'select public.mag_snap_take()')) instanceof Error && (await asRole('authenticated', 'select * from public.mag_score_rows(15)')) instanceof Error
  && (await asRole('anon', 'select public.mag_score_build()')) instanceof Error && (await asRole('authenticated', `select * from public.mag_score_pick('open','S0',null,null,null)`)) instanceof Error, 'nobody but the server can rebuild, take snapshots or run the helper functions');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
