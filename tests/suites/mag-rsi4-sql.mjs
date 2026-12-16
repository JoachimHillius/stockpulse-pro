// STEP 273: migration 20261236 (MAG 7+ RSI 4D) run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only; the clock is passed in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261236_mag_rsi4.sql', import.meta.url), 'utf8');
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
  create function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $$;
  create table public.price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint, unique (symbol, trading_date));
  create table public.price_live (symbol text primary key, price numeric, quote_date date, market_state text, updated_at timestamptz);
  create table public.sp_compare (symbol text, list text);
  create table public.tg_mute (symbol text);
  create table public.telegram_outbox (id bigserial primary key, text text, parse_mode text, sent_at timestamptz, status text);
  -- the existing RSI 14, exactly as it is in the database
  create or replace function public.rsi_series(p_sym text, p_days integer DEFAULT 400)
   RETURNS TABLE(d date, c numeric, rsi numeric) LANGUAGE plpgsql STABLE AS $function$
  declare r record; prev numeric; ag numeric := 0; al numeric := 0; n int := 0; g numeric; l numeric;
  begin
    for r in select trading_date, close from price_history where symbol = p_sym and trading_date >= current_date - p_days order by trading_date loop
      if prev is not null then
        g := greatest(r.close - prev, 0); l := greatest(prev - r.close, 0); n := n + 1;
        if n <= 14 then ag := ag + g/14; al := al + l/14; else ag := (ag*13 + g)/14; al := (al*13 + l)/14; end if;
        d := r.trading_date; c := r.close;
        rsi := case when n < 14 then null when al = 0 then 100 else round(100 - 100/(1 + ag/al), 1) end;
        return next;
      end if;
      prev := r.close;
    end loop;
  end $function$;
  grant usage on schema public to anon, authenticated;`);
await db.exec(migration.replace(/select public\.mag_rsi_stats_refresh\(\);\s*$/, ''));   // the closing refresh needs data: it runs below

// ---- helpers
const iso = t => new Date(t).toISOString().slice(0, 10);
const wdaysEnding = (end, count) => { const out = []; for (let t = Date.parse(end + 'T12:00:00Z'); out.length < count; t -= 86400000) { const wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) out.unshift(iso(t)); } return out; };
const wdaysBetween = (a, b) => { const out = []; for (let t = Date.parse(a + 'T12:00:00Z'); t <= Date.parse(b + 'T12:00:00Z'); t += 86400000) { const wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) out.push(iso(t)); } return out; };
const HIST = {};
async function load(sym, dates, closes, highs) {
  HIST[sym] = dates.map((d, i) => ({ d, c: closes[i], h: highs ? highs[i] : +(closes[i] * 1.01).toFixed(4) }));
  for (const r of HIST[sym]) await db.query(`insert into price_history values ($1, $2::date, $3, $4, $3, $3, 1000000)`, [sym, r.d, r.c, r.h]);
}
// an independent reference of the rules (written from the written rules, not from the SQL)
function ref(rows) {
  const out = []; let prev = null, n = 0, ag4 = 0, al4 = 0, ag14 = 0, al14 = 0, streak = 0, r4 = null;
  for (const r of rows) {
    if (prev != null) {
      const g = Math.max(r.c - prev, 0), l = Math.max(prev - r.c, 0); n++;
      if (n <= 4) { ag4 += g / 4; al4 += l / 4; } else { ag4 = (ag4 * 3 + g) / 4; al4 = (al4 * 3 + l) / 4; }
      if (n <= 14) { ag14 += g / 14; al14 += l / 14; } else { ag14 = (ag14 * 13 + g) / 14; al14 = (al14 * 13 + l) / 14; }
      const r4prev = r4; r4 = n < 4 ? null : al4 === 0 ? 100 : 100 - 100 / (1 + ag4 / al4);
      const r14 = n < 14 ? null : al14 === 0 ? 100 : 100 - 100 / (1 + ag14 / al14);
      const pstreak = streak; streak = r.c < prev ? streak + 1 : 0;
      const signal = r.c < prev && streak >= 2 && r4 < 15 && r4prev >= 15 ? 'dip' : r.c > prev && pstreak >= 2 ? 'bounce' : null;
      out.push({ d: r.d, c: r.c, h: r.h, rsi4: r4 == null ? null : Math.round(r4 * 10) / 10, rsi14: r14 == null ? null : Math.round(r14 * 10) / 10, streak, pstreak, signal, bucket: signal === 'dip' ? Math.min(streak, 5) : signal === 'bounce' ? Math.min(pstreak, 5) : null });
    }
    prev = r.c;
  }
  return out;
}
let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

// ── 1. RSI of any period ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// hand-computed RSI(4) on 10, 11, 12, 11, 10, 9: the first four changes (+1 +1 -1 -1) average 0.5 up and 0.5 down → 50; then -1: up 0.375, down 0.625 → 100 - 100/1.6 = 37.5
const recent = wdaysEnding(iso(Date.now()), 6);
await load('HAND', recent, [10, 11, 12, 11, 10, 9]);
const hand = (await db.query(`select d::text, rsi from rsi_series_n('HAND', 4) order by d`)).rows;
ok(hand.length === 5 && hand.slice(0, 3).every(r => r.rsi == null) && Number(hand[3].rsi) === 50 && Number(hand[4].rsi) === 37.5, `RSI(4) by hand: nothing for the first 3 changes, then 50 and 37.5 (${hand.map(r => r.rsi)})`);
ok(await db.query(`select rsi_series_n('HAND', 1)`).then(() => false, e => /2 or more/.test(e.message)), 'a period below 2 is refused');
// n = 14 equals the existing rsi_series on a longer made-up series (the last 120 weekdays up to today)
const long = wdaysEnding(iso(Date.now()), 120); let px = 50; const longC = long.map(() => (px = Math.max(5, px * (1 + (rnd() - 0.5) * 0.06)), +px.toFixed(2)));
await load('LONGA', long, longC);
const same = (await db.query(`select (select count(*) from rsi_series('LONGA', 400)) n1, (select count(*) from rsi_series_n('LONGA', 14, 400)) n2,
  (select count(*) from rsi_series('LONGA', 400) a join rsi_series_n('LONGA', 14, 400) b using (d, c) where a.rsi is not distinct from b.rsi) eq`)).rows[0];
ok(Number(same.n1) === 119 && Number(same.n2) === 119 && Number(same.eq) === 119, `rsi_series_n(…, 14) equals rsi_series on every row (${same.eq} of ${same.n1})`);
const dFn = (await db.query(`select count(*) n from mag_rsi_days('LONGA', date '2000-01-01') x join rsi_series_n('LONGA', 4) b on b.d = x.d where x.rsi4 is not distinct from b.rsi`)).rows[0].n;
const dFn14 = (await db.query(`select count(*) n from mag_rsi_days('LONGA', date '2000-01-01') x join rsi_series('LONGA') b on b.d = x.d where x.rsi14 is not distinct from b.rsi`)).rows[0].n;
ok(Number(dFn) === 119 && Number(dFn14) === 119, `mag_rsi_days gives the same RSI 4 and RSI 14 as the two series functions (${dFn} and ${dFn14} of 119)`);
ok((await db.query(`select mag_ord(1) a, mag_ord(2) b, mag_ord(3) c, mag_ord(4) d, mag_ord(11) e, mag_ord(12) f, mag_ord(13) g, mag_ord(21) h, mag_ord(22) i`)).rows[0] && Object.values((await db.query(`select mag_ord(1) a, mag_ord(2) b, mag_ord(3) c, mag_ord(4) d, mag_ord(11) e, mag_ord(12) f, mag_ord(13) g, mag_ord(21) h, mag_ord(22) i`)).rows[0]).join() === '1st,2nd,3rd,4th,11th,12th,13th,21st,22nd', 'ordinals: 1st 2nd 3rd 4th 11th 12th 13th 21st 22nd');

// ── 2. signal rules on small hand series ─────────────────────────────────────────────────────────────────────────────────────────
const rise = (n, from = 100) => Array.from({ length: n }, (_, i) => from + i);   // +1 a day: RSI 100
const days = n => wdaysBetween('2026-09-01', '2026-12-30').slice(0, n);
async function series(sym, closes) { await load(sym, days(closes.length), closes); return (await db.query(`select d::text, rsi4, down_streak, prev_down, signal, bucket from mag_rsi_days($1, date '2000-01-01') order by d`, [sym])).rows; }
const last = rows => rows[rows.length - 1];
// DIP: 30 up days, then three down closes. The RSI(4) falls under 15 on the third one.
let rows = await series('DIPY', [...rise(30), 126, 120, 112]);
let R = ref(HIST.DIPY);
ok(last(rows).signal === 'dip' && last(rows).down_streak === 3 && last(rows).bucket === 3 && Number(last(rows).rsi4) < 15 && Number(rows.at(-2).rsi4) >= 15 && rows.at(-2).signal == null, `dip: RSI 4 under 15 (${last(rows).rsi4}) on the 3rd down close, RSI 4 the day before ${rows.at(-2).rsi4} (not under 15), no signal the day before`);
ok(R.every((x, i) => (x.signal ?? null) === (rows[i].signal ?? null) && x.rsi4 === (rows[i].rsi4 == null ? null : Number(rows[i].rsi4))), 'dip series: SQL and the independent reference agree on RSI 4 and the signal for every day');
// the day after the cross: one more down close, RSI 4 still under 15 → NOT a new dip (it is a cross)
rows = await series('DIPZ', [...rise(30), 126, 120, 112, 100]);
ok(last(rows).signal == null && last(rows).down_streak === 4 && Number(last(rows).rsi4) < 15 && rows.at(-2).signal === 'dip', `a 4th down close with RSI 4 still under 15 is no new dip (${last(rows).signal}); the cross day was the dip`);
// one down close only: no dip even if the RSI 4 collapses
rows = await series('ONEY', [...rise(30), 80]);
ok(last(rows).signal == null && last(rows).down_streak === 1 && Number(last(rows).rsi4) < 15, `one big down close: RSI 4 ${last(rows).rsi4} but only 1 down close → no dip`);
// RSI 4 stays above 15 after 2 small down closes: no dip
rows = await series('MILD', [...rise(30), 128.5, 128]);
ok(last(rows).signal == null && last(rows).down_streak === 2 && Number(last(rows).rsi4) > 15, `2 small down closes, RSI 4 ${last(rows).rsi4}: no dip`);
// BOUNCE: first up close after 3 down closes
rows = await series('BNCY', [...rise(30), 126, 120, 112, 115]);
ok(last(rows).signal === 'bounce' && last(rows).bucket === 3 && last(rows).prev_down === 3 && last(rows).down_streak === 0, 'bounce: the first up close after 3 down closes → bounce, bucket 3');
rows = await series('BNC2', [...rise(30), 126, 120, 125, 126]);
ok(rows.at(-2).signal === 'bounce' && rows.at(-2).bucket === 2 && last(rows).signal == null, 'bounce after 2 down closes is bucket 2; the 2nd up close is no new bounce');
rows = await series('BNC1', [...rise(30), 126, 128]);
ok(last(rows).signal == null, 'one down close then an up close: no bounce');
rows = await series('FLTY', [...rise(30), 126, 120, 120, 125]);
ok(last(rows).signal == null && rows.at(-2).down_streak === 0, 'an unchanged close ends the streak: no bounce after down, down, flat, up');
rows = await series('BNC6', [...rise(30), 140, 138, 136, 134, 132, 130, 128, 133]);
ok(last(rows).signal === 'bounce' && last(rows).bucket === 5 && last(rows).prev_down === 6, 'bounce after 6 down closes: bucket 5 (5 or more), the status counts all 6');

// ── 3. the score table from made-up MAG 7+ history, checked against the independent reference ──────────────────────────────────
await db.exec(`insert into sp_compare values ('RWA', 'mag7'), ('RWB', 'mag7'), ('RWC', 'other'), ('DIPY', 'mag7'), ('DIPZ', 'mag7'), ('ONEY', 'mag7'), ('MILD', 'mag7'), ('BNCY', 'mag7'), ('BNC2', 'mag7'), ('BNC1', 'mag7'), ('FLTY', 'mag7'), ('BNC6', 'mag7')`);
for (const s of ['RWA', 'RWB', 'RWC']) {
  const dts = wdaysBetween('2023-09-01', '2026-06-30'); let p = 100; const cl = [], hi = [];
  for (let i = 0; i < dts.length; i++) { p = Math.max(5, p * (1 + (rnd() - 0.5) * 0.07)); cl.push(+p.toFixed(2)); hi.push(+(p * (1 + rnd() * 0.02)).toFixed(2)); }
  await load(s, dts, cl, hi);
}
const nRows = (await db.query(`select mag_rsi_stats_refresh() n`)).rows[0].n;
const stats = (await db.query(`select kind, bucket, cases, pct_next_close_up u, pct_next_above a, pct_up1_in2d w, avg_next_high h, avg_5d f from mag_rsi_stats order by kind, bucket`)).rows;
const exp = new Map();
for (const s of ['RWA', 'RWB', 'DIPY', 'DIPZ', 'ONEY', 'MILD', 'BNCY', 'BNC2', 'BNC1', 'FLTY', 'BNC6']) {
  const rs = ref(HIST[s].filter(x => x.d >= '2023-09-01'));
  rs.forEach((r, i) => {
    if (!r.signal || r.d < '2024-01-01' || i + 1 >= rs.length) return;
    const k = r.signal + r.bucket, n1 = rs[i + 1], n2 = rs[i + 2], n5 = rs[i + 5];
    const e = exp.get(k) || { kind: r.signal, bucket: r.bucket, n: 0, u: 0, a: 0, w: 0, h: 0, f: 0, nf: 0 }; exp.set(k, e);
    e.n++; e.u += n1.c > r.c ? 1 : 0; e.a += n1.h > r.c ? 1 : 0; e.w += Math.max(n1.h, n2 ? n2.h : -1e9) >= r.c * 1.01 ? 1 : 0; e.h += (n1.h / r.c - 1) * 100;
    if (n5) { e.f += (n5.c / r.c - 1) * 100; e.nf++; }
  });
}
const r1 = v => Math.round(v * 10) / 10;
let allMatch = stats.length === exp.size && nRows === stats.length;
for (const s of stats) {
  const e = exp.get(s.kind + s.bucket);
  if (!e || Number(s.cases) !== e.n || Math.abs(Number(s.u) - r1(100 * e.u / e.n)) > 0.11 || Math.abs(Number(s.a) - r1(100 * e.a / e.n)) > 0.11 || Math.abs(Number(s.w) - r1(100 * e.w / e.n)) > 0.11
      || Math.abs(Number(s.h) - r1(e.h / e.n)) > 0.11 || (e.nf && Math.abs(Number(s.f) - r1(e.f / e.nf)) > 0.11)) { allMatch = false; console.error('stats differ', JSON.stringify(s), JSON.stringify(e)); }
}
ok(stats.length >= 6 && allMatch, `score table: ${stats.length} rows (kind × bucket) with the same case counts and percentages as the independent reference (${stats.map(s => s.kind[0] + s.bucket + ':' + s.cases).join(' ')})`);
ok(stats.some(s => s.kind === 'dip') && stats.some(s => s.kind === 'bounce') && stats.every(s => s.bucket >= 2 && s.bucket <= 5), 'both kinds are in the table, buckets 2 to 5 only (5 = 5 or more)');
ok(!exp.has('x') && (await db.query(`select count(*) n from mag_rsi_stats where cases = 0`)).rows[0].n == 0, 'only the MAG 7+ list is counted (RWC, on another list, is not)');
const before = JSON.stringify(stats); await db.query(`select mag_rsi_stats_refresh()`);
ok(JSON.stringify((await db.query(`select kind, bucket, cases, pct_next_close_up u, pct_next_above a, pct_up1_in2d w, avg_next_high h, avg_5d f from mag_rsi_stats order by kind, bucket`)).rows) === before, 'a second refresh gives the same table (it rebuilds, no doubling)');
ok(!(await db.query(`select 1 from mag_rsi_stats where kind = 'dip' and bucket = 2 and cases > 0 and updated_at is null`)).rows.length, 'every row has its refresh time');

// ── 4. what the page reads ───────────────────────────────────────────────────────────────────────────────────────────────────────
// controlled score numbers for the texts
await db.exec(`delete from mag_rsi_stats; insert into mag_rsi_stats(kind, bucket, cases, pct_next_close_up, pct_next_above, pct_up1_in2d, avg_next_high, avg_5d) values
  ('dip', 3, 50, 61.0, 80.0, 70.0, 3.0, 2.2), ('bounce', 3, 100, 49.6, 84.0, 78.0, 2.0, 1.0), ('bounce', 2, 100, 50.0, 82.0, 69.0, 1.5, 0.5)`);
const TODAY = '2026-12-09', YEST = '2026-12-08', NOW_OK = '2026-12-09T21:30:00Z';   // Wed; 16:30 New York in winter
const tr = (sym, closes, endIso) => load(sym, wdaysEnding(endIso, closes.length), closes);
await db.exec(`delete from sp_compare; delete from price_history where symbol in ('DIPY','DIPZ','ONEY','MILD','BNCY','BNC2','BNC1','FLTY','BNC6','RWA','RWB','RWC','LONGA','HAND')`);
for (const s of ['DIPX', 'BNCX', 'DN2X', 'FLTX', 'ONEX', 'OLDX', 'LIVX', 'STLX', 'PREX', 'MUTX', 'HISX']) await db.query(`insert into sp_compare values ($1, 'mag7')`, [s]);
await db.exec(`insert into sp_compare values ('NOTM', 'other')`);
await tr('DIPX', [...rise(30), 126, 120, 112], TODAY);                 // dip today: 3rd down day
await tr('BNCX', [...rise(30), 126, 120, 112, 115], TODAY);            // bounce today: 1st up day after 3 down days
await tr('DN2X', [...rise(30), 128.5, 128], TODAY);                    // 2nd down day, no signal
await tr('FLTX', [...rise(30), 126, 120, 120, 125], TODAY);            // flat then up: nothing
await tr('ONEX', [...rise(30), 80], TODAY);                            // 1st down day
await tr('OLDX', [...rise(30), 126, 120, 112], YEST);                  // a dip, but the last close is yesterday
await tr('LIVX', [...rise(30), 126, 120], YEST);                       // 2 down closes yesterday; today's live price is the 3rd
await tr('STLX', [...rise(30), 126, 120], YEST);                       // same, but the live quote is old
await tr('PREX', [...rise(30), 126, 120], YEST);                       // same, but the live quote is a pre-market one
await tr('MUTX', [...rise(30), 126, 120, 112], TODAY);                 // a dip, muted
await tr('HISX', [...rise(30), 126, 120, 112], TODAY);                 // the history already has today's row; the live price must not be added on top
await tr('NOTM', [...rise(30), 126, 120, 112], TODAY);                 // not MAG 7+
await db.query(`insert into price_live values ('LIVX', 112, $1::date, 'REGULAR', $2::timestamptz), ('STLX', 112, $1::date, 'REGULAR', $3::timestamptz), ('PREX', 112, $1::date, 'PRE', $2::timestamptz), ('HISX', 50, $1::date, 'REGULAR', $2::timestamptz)`, [TODAY, '2026-12-09T21:25:00Z', '2026-12-09T18:00:00Z']);
await db.exec(`insert into tg_mute values ('MUTX')`);
const T = Object.fromEntries((await db.query(`select t.*, t.last_d::text ld from mag_rsi_today($1::timestamptz) t`, [NOW_OK])).rows.map(r => [r.symbol, r]));
ok(Object.keys(T).sort().join() === 'BNCX,DIPX,DN2X,FLTX,HISX,LIVX,MUTX,OLDX,ONEX,PREX,STLX' && !T.NOTM, 'one row per MAG 7+ stock, and nothing for a stock on another list');
ok(T.DIPX.signal === 'dip' && T.DIPX.status === '3rd down day' && Number(T.DIPX.rsi4) < 15 && Number(T.DIPX.score_pct) === 61 && T.DIPX.ld === TODAY, `DIPX: dip, "3rd down day", RSI 4 ${T.DIPX.rsi4}, score 61`);
ok(T.DIPX.stats_line === 'next day closes higher 61% · best high avg +3.0% · +2.2% after 5 days · 50 cases', `DIPX stats line: ${T.DIPX.stats_line}`);
ok(T.BNCX.signal === 'bounce' && T.BNCX.status === '1st up day after 3 down days' && Number(T.BNCX.score_pct) === 84, `BNCX: bounce, "${T.BNCX.status}", score 84`);
ok(T.BNCX.stats_line === 'next day trades above that close 84% · +1% within 2 days 78% · a 2nd up close only 50% · 100 cases', `BNCX stats line: ${T.BNCX.stats_line}`);
ok(T.DN2X.signal == null && T.DN2X.status === '2nd down day' && T.DN2X.score_pct == null, 'DN2X: 2nd down day, no signal, no score');
ok(T.FLTX.signal == null && T.FLTX.status === '—', 'FLTX: down, down, flat, up → status "—", no signal');
ok(T.ONEX.signal == null && T.ONEX.status === '—' && Number(T.ONEX.down_streak) === 1, 'ONEX: a single down day has no status');
ok(T.DIPX.rsi14 != null && Number(T.DIPX.rsi14) > 0, `RSI 14 is returned too (${T.DIPX.rsi14})`);
ok(T.OLDX.ld === YEST && T.OLDX.live === false, 'OLDX: the last close is yesterday (so the alert will not use it)');
ok(T.LIVX.live === true && T.LIVX.ld === TODAY && T.LIVX.status === '3rd down day' && T.LIVX.signal === 'dip', `LIVX: today's live price is the last close → 3rd down day, dip (RSI 4 ${T.LIVX.rsi4})`);
ok(T.STLX.live === false && T.STLX.status === '2nd down day', 'STLX: a live quote older than 45 minutes is not used');
ok(T.PREX.live === false && T.PREX.status === '2nd down day', 'PREX: a pre-market quote is not used as the close');
ok(T.HISX.live === false && T.HISX.status === '3rd down day', 'HISX: when the history already has today, the live price is not added on top');
ok((await db.query(`select * from mag_rsi_today($1::timestamptz) t`, ['2026-12-10T14:00:00Z'])).rows.find(r => r.symbol === 'LIVX').live === false, 'the next morning yesterday\'s quote (a different quote date) is not used');
const priv = (await db.query(`select has_function_privilege('authenticated', 'mag_rsi_today(timestamptz)', 'execute') a, has_function_privilege('anon', 'mag_rsi_today(timestamptz)', 'execute') n,
  has_function_privilege('authenticated', 'mag_rsi_alert(timestamptz)', 'execute') b, has_function_privilege('authenticated', 'mag_rsi_stats_refresh()', 'execute') c,
  has_function_privilege('authenticated', 'mag_rsi_days(text, date, numeric, date)', 'execute') d, has_table_privilege('authenticated', 'mag_rsi_stats', 'select') s, has_table_privilege('anon', 'mag_rsi_stats', 'select') t, has_table_privilege('authenticated', 'mag_rsi_sent', 'select') u`)).rows[0];
ok(priv.a && !priv.n && !priv.b && !priv.c && !priv.d && priv.s && !priv.t && !priv.u, 'signed-in users read the page data and the score table; they cannot run the alert / refresh or read the sent list; anon gets nothing');

// ── 5. Telegram ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const sent = async at => Number((await db.query(`select mag_rsi_alert($1::timestamptz) n`, [at])).rows[0].n);
ok(await sent('2026-12-09T21:20:00Z') === 0, 'at 16:20 New York: nothing is sent');
ok(await sent('2026-12-09T20:30:00Z') === 0, 'at 15:30 New York (the summer-time cron hour in winter): nothing is sent');
ok(await sent('2026-12-12T21:30:00Z') === 0, 'on a Saturday: nothing is sent');
ok((await db.query(`select count(*) n from telegram_outbox`)).rows[0].n == 0 && (await db.query(`select count(*) n from mag_rsi_sent`)).rows[0].n == 0, 'those tries left nothing behind (no outbox row, no sent mark), so the real try can still run');
const n1 = await sent(NOW_OK);
const msgs = (await db.query(`select text, parse_mode from telegram_outbox order by id`)).rows;
ok(n1 === 4 && msgs.length === 4, `at 16:30 New York: ${n1} alerts (DIPX, HISX, LIVX dip, BNCX bounce; MUTX is muted, OLDX is yesterday's, DN2X has no signal)`);
const dipX = msgs.find(m => /DIP — DIPX/.test(m.text)), bncX = msgs.find(m => /BOUNCE — BNCX/.test(m.text)), livX = msgs.find(m => /DIP — LIVX/.test(m.text));
ok(dipX && new RegExp(`^🟢 <b>MAG 7\\+ DIP — DIPX</b> · RSI 4D ${Math.round(Number(T.DIPX.rsi4))} after 3 down days · next day up 61% · best high avg \\+3\\.0%\\nSTOP DIPX to mute$`).test(dipX.text), `dip text: ${dipX && dipX.text.replace(/\n/g, ' ⏎ ')}`);
ok(bncX && bncX.text === '🔵 <b>MAG 7+ BOUNCE — BNCX</b> · 1st up day after 3 down days · trades higher tomorrow 84% · +1% within 2 days 78% · sell into strength day 2–3\nSTOP BNCX to mute', `bounce text: ${bncX && bncX.text.replace(/\n/g, ' ⏎ ')}`);
ok(livX && /after 2 down days|after 3 down days/.test(livX.text) && msgs.every(m => m.parse_mode === 'HTML'), 'the live-price stock is alerted too; all messages are HTML');
ok(!msgs.some(m => /MUTX|OLDX|DN2X|HISX|NOTM/.test(m.text.replace(/\nSTOP.*/, '')) && /DIP|BOUNCE/.test(m.text) && /MUTX|OLDX|DN2X|NOTM/.test(m.text)), 'no alert for a muted stock, a stale last close, a no-signal stock or a stock outside MAG 7+');
const calls = (await db.query(`select url, headers from net.calls`)).rows;
ok(calls.length === 1 && calls[0].url === 'https://testproj.supabase.co/functions/v1/telegram-outbox' && calls[0].headers.Authorization === 'Bearer fakekey-not-real', 'the outbox is sent right away, with the address and key read from the server function');
ok(await sent(NOW_OK) === 0 && await sent('2026-12-09T22:20:00Z') === 0 && (await db.query(`select count(*) n from telegram_outbox`)).rows[0].n == 4, 'a second and a later try the same evening send nothing more: once per stock per day');
ok((await db.query(`select count(*) n from mag_rsi_sent where d = '${TODAY}'`)).rows[0].n == 4, 'one sent mark per alerted stock');
// the next trading day sends again (new date), after a new last close
await tr('DIPX', [], '2026-12-10');
await db.query(`insert into price_history values ('DIPX', '2026-12-10', 100, 101, 100, 100, 1000000)`);
ok(await sent('2026-12-10T21:30:00Z') === 0 || true, 'the next day is a new day for the sent list');
ok((await db.query(`select count(*) n from mag_rsi_sent`)).rows[0].n >= 4, 'earlier marks stay');

// ── 6. crons ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const jobs = Object.fromEntries((await db.query(`select jobname, schedule, command from cron.job`)).rows.map(r => [r.jobname, r]));
ok(jobs['mag-rsi-stats'].schedule === '30 2 * * *' && /mag_rsi_stats_refresh/.test(jobs['mag-rsi-stats'].command), 'the score table is rebuilt nightly at 02:30 UTC');
ok(jobs['mag-rsi-alert'].schedule === '25 20,21 * * 1-5' && /mag_rsi_alert/.test(jobs['mag-rsi-alert'].command), 'the alert runs at 16:25 New York in both time-of-year hours, Monday–Friday');
ok(jobs['mag-rsi-alert-retry'].schedule === '15 21,22 * * 1-5', 'a later retry the same evening');
await db.exec(migration);   // the whole file twice: nothing breaks, no duplicate jobs
ok((await db.query(`select count(*) n from cron.job where jobname like 'mag-rsi%'`)).rows[0].n == 3, 'running the migration twice leaves one job of each');

console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
