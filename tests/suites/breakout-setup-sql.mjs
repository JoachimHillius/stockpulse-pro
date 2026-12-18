// Breakout setup: migration 20261246 (NOT applied to the real database), in an in-memory Postgres (PGlite).
// CNEY on 2026-12-16 is the spec's own example (close 2.80, top 3.45, base 2.47). Everything else is made up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261246_breakout_setup.sql', import.meta.url), 'utf8');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
ok(!/https?:\/\/|api_key|secret|apikey|Bearer|eyJ|sb_/i.test(migration), 'the migration has no address, key or secret');
ok(/alter table public\.breakout_setups enable row level security/.test(migration) && /alter table public\.breakout_sent enable row level security/.test(migration)
  && /revoke all on public\.breakout_setups from public, anon, authenticated/.test(migration) && /revoke all on public\.breakout_sent from public, anon, authenticated/.test(migration) && !/create policy/i.test(migration), 'both tables: row level security on, nothing for anon or signed-in users');
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema cron; create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ select 1::bigint $f$;
  create table price_history (symbol text not null, trading_date date not null, open numeric, high numeric, low numeric, close numeric, volume bigint, primary key (symbol, trading_date));
  create table tg_mute (symbol text primary key);
  create table telegram_outbox (id bigint generated always as identity primary key, text text, parse_mode text, sent_at timestamptz, status text);
  create table fast_watch (symbol text primary key, reason text, last_move_at timestamptz default now());
  create table alarm_rules (type int, symbols text[], active boolean, to_telegram boolean, to_computer boolean, to_phone boolean);
  create table sp_compare (list text, symbol text);
  create table flush_log (at timestamptz default now());
  create function sp_tg_flush() returns void language sql as $f$ insert into flush_log default values $f$;
  create function public.alarm_pin_sync() returns void language plpgsql as $f$ begin
    insert into public.fast_watch(symbol, reason) select n, 'alarm' from public.alarm_needed_symbols() n on conflict (symbol) do update set reason = 'alarm', last_move_at = now();
    delete from public.fast_watch w where w.reason = 'alarm' and w.symbol not in (select public.alarm_needed_symbols()); end $f$;
`);
await db.exec(migration);

// ---- CNEY, the real daily bars from 2026-11-05 to 2026-12-17
const cney = `2026-11-05 0.503 0.503 0.46 0.475 56900|2026-11-06 0.499 0.55 0.49 0.51 68200|2026-11-09 0.522 0.547 0.481 0.52 84500|2026-11-10 0.518 0.535 0.482 0.519 76000|2026-11-11 0.5 0.55 0.48 0.549 103800|2026-11-12 0.555 0.555 0.481 0.496 149700|2026-11-13 0.503 0.555 0.44 0.467 196600|2026-11-16 0.462 0.48 0.44 0.48 13600|2026-11-17 0.471 0.51 0.412 0.432 53300|2026-11-18 0.407 0.432 0.407 0.417 19200|2026-11-19 0.425 0.45 0.35 0.361 80600|2026-11-20 0.365 0.432 0.36 0.365 48900|2026-11-23 0.414 0.414 0.375 0.393 31400|2026-11-24 0.38 0.408 0.365 0.381 25400|2026-11-25 0.395 0.42 0.371 0.415 41200|2026-11-27 0.42 0.49 0.4 0.478 103800|2026-11-30 0.49 0.5 0.465 0.497 10600|2026-12-01 0.423 0.519 0.423 0.51 32800|2026-12-02 0.49 0.51 0.421 0.49 50800|2026-12-03 0.471 0.486 0.393 0.435 48600|2026-12-04 0.432 0.49 0.41 0.411 69200|2026-12-07 0.41 0.46 0.38 0.431 56600|2026-12-08 0.399 0.473 0.34 0.384 146000|2026-12-09 0.383 0.396 0.25 0.312 201000|2026-12-10 0.818 2.5 0.762 2.17 357510100|2026-12-11 1.99 2.62 1.61 2.23 18568300|2026-12-14 2.36 3.33 2.36 2.73 11465500|2026-12-15 3.45 3.45 2.47 2.73 7436300|2026-12-16 2.73 3.12 2.6 2.8 1957000|2026-12-17 2.69 2.94 2.46 2.78 21873131`;
for (const r of cney.split('|')) { const [d, o, h, l, c, v] = r.split(' '); await db.exec(`insert into price_history values ('CNEY', '${d}', ${o}, ${h}, ${l}, ${c}, ${v})`); }
// 520 other stocks traded on 12/16 (the job only runs when most of the market's bars are in)
await db.exec(`insert into price_history select 'F' || lpad(g::text, 4, '0'), '2026-12-16', 1, 1.1, 0.9, 1, 1000 from generate_series(1, 520) g`);

const q = async (sql) => (await db.query(sql)).rows;
const detect = async (d) => q(`select * from public.breakout_detect('${d}')`);
let r = await detect('2026-12-16');
const c = r.find(x => x.symbol === 'CNEY');
ok(!!c && +c.close_px === 2.8 && +c.top === 3.45 && c.top_day.toISOString().slice(0, 10) === '2026-12-15' && +c.base_low === 2.47 && c.run_day.toISOString().slice(0, 10) === '2026-12-10' && Math.round(c.run_pct) === 596 && c.days_since === 4, 'CNEY 2026-12-16: close 2.80, top 3.45 (12/15), base low 2.47, ran +596% on 12/10, day 4');
ok(Math.round(Number(c.vol_today) / Number(c.vol_top) * 100) === 26 && Math.round((c.top / c.close_px - 1) * 100) === 23, 'volume 26% of the top day, needs +23%');
ok((await detect('2026-12-15')).every(x => x.symbol !== 'CNEY'), '12/15 is not a setup (today\'s high is the top)');
ok((await detect('2026-12-17')).every(x => x.symbol !== 'CNEY'), '12/17 is not a new setup (volume 21.9M is far above 40% of the top day)');
ok((await detect('2026-12-14')).every(x => x.symbol !== 'CNEY') && (await detect('2026-12-11')).every(x => x.symbol !== 'CNEY'), 'day 1 and day 2 after the run day are too early (days 3 to 10 only)');

// ---- a made-up stock for each rule. The last row is "today" (day 4 after the run day) unless said otherwise.
const days = []; for (let d = new Date('2026-10-01T00:00:00Z'); days.length < 60; d = new Date(d.getTime() + 864e5)) if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10));
const endIdx = days.indexOf('2026-12-16');
let n = 0;
async function stock(sym, o = {}) {
  const k = { runClose: 2.0, runVol: 3000000, topHigh: 2.6, topVol: 800000, mid: 2, todayHigh: 2.3, todayLow: 2.15, todayClose: 2.2, todayVol: 250000, quiet: 0, base: 1.0, ...o };
  const total = 21 + 1 + 3 + k.quiet + 1;   // 21 quiet days, run day, 3 days, extra quiet days, today
  const start = endIdx - total + 1; let i = start; const ins = [];
  const put = (hi, lo, cl, vol) => ins.push(`('${sym}', '${days[i++]}', ${cl}, ${hi}, ${lo}, ${cl}, ${vol})`);
  for (let j = 0; j < 21; j++) put(k.base * 1.05, k.base * 0.95, k.base, 100000);
  put(k.runClose * 1.1, k.base * 1.1, k.runClose, k.runVol);                         // run day
  put(k.topHigh, 2.0, 2.3, k.topVol); put(2.4, 2.1, 2.2, 400000); put(2.3, 2.1, 2.2, 200000);   // the top day and two more
  for (let j = 0; j < k.quiet; j++) put(2.3, 2.15, 2.2, 150000);
  put(k.todayHigh, k.todayLow, k.todayClose, k.todayVol);
  await db.exec(`insert into price_history values ${ins.join(',')}`);
}
const onlyHas = async (sym, d = '2026-12-16') => (await detect(d)).some(x => x.symbol === sym);
await stock('SYNA');
ok(await onlyHas('SYNA'), 'a made-up stock that follows every rule is found');
const variants = {
  'today\'s high above the top': { todayHigh: 2.7 },
  'close below 70% of the top': { todayClose: 1.8, todayLow: 1.75 },
  'close below the run day\'s close': { todayClose: 1.95, todayHigh: 2.1, todayLow: 1.9 },
  'the base fell below 65% of the top': { todayLow: 1.6, todayHigh: 2.3 },
  'volume above 40% of the top day': { todayVol: 350000 },
  'volume above 10% of the run day': { todayVol: 310000, topVol: 900000 },
  'a wide day (range above 75% of the average)': { todayHigh: 2.59, todayLow: 1.9 },
  'run day volume below 5x': { runVol: 400000 },
  'run day under $5M traded': { runVol: 2400000 },
  'run day under +40%': { runClose: 1.35, todayClose: 1.5, todayHigh: 1.9, todayLow: 1.4, topHigh: 2.0 },
  'day 11 after the run day': { quiet: 7 },
};
for (const [name, o] of Object.entries(variants)) { const s = 'V' + String(++n).padStart(3, '0'); await stock(s, o); ok(!(await onlyHas(s)), `not a setup: ${name}`); }
await stock('SYN10', { quiet: 6 }); ok(await onlyHas('SYN10'), 'day 10 after the run day is still a setup');
await stock('SYN11', { quiet: 7 }); ok(!(await onlyHas('SYN11')), 'day 11 is too late');
// a new run day starts the count again: day 3 of the NEW run day is not reached yet
await stock('SYNR');
await db.exec(`update price_history set close = 3.3, high = 3.4, low = 2.3, volume = 6000000 where symbol = 'SYNR' and trading_date = (select trading_date from price_history where symbol = 'SYNR' order by trading_date desc offset 2 limit 1)`);
ok(!(await onlyHas('SYNR')), 'a new run day (+43% on 6M shares) in the middle: the count starts again, the old setup is gone');
await db.exec(`delete from price_history where symbol in ('SYNR') or symbol like 'V%' or symbol in ('SYN10', 'SYN11')`);
await stock('SYNB', { todayClose: 2.45, todayHigh: 2.5, todayLow: 2.4 });

// ---- message A
const a1 = await q(`select public.breakout_queue_a('2026-12-17T01:04:00Z') n`);
ok(+a1[0].n === 0 && (await q(`select count(*) c from telegram_outbox`))[0].c === 0, '8:04 PM New York time: nothing yet');
const a2 = await q(`select public.breakout_queue_a('2026-12-17T01:05:00Z') n`);
const outbox = await q(`select text from telegram_outbox order by id`);
const cneyMsg = outbox.find(x => x.text.includes('SETUP CNEY'));
ok(+a2[0].n === 3 && outbox.length === 3, `8:05 PM: three setups tonight, CNEY, SYNA and SYNB (${a2[0].n})`);
ok(cneyMsg && cneyMsg.text === '⭐⭐⭐ SETUP CNEY · $2.80 · breakout above $3.45\nRan +596% on 12/10, now quiet: volume 26% of the top day\nBase $2.47-$3.45 · needs +23% to break out\nHistory: 26% broke out within 3 days, 59% fell 10%+\nSTOP CNEY to mute', 'message A for CNEY, character for character');
const synb = outbox.find(x => x.text.includes('SETUP SYNB')), syna = outbox.find(x => x.text.includes('SETUP SYNA'));
ok(synb && synb.text.includes('History: 60% broke out within 3 days, 33% fell 10%+') && synb.text.includes('needs +6% to break out'), 'a close within 12% of the top reads 60% / 33% (SYNB: 2.45 against 2.60)');
ok(syna && syna.text.includes('History: 26% broke out within 3 days, 59% fell 10%+') && syna.text.includes('needs +18% to break out'), 'a close further than 12% below the top reads 26% / 59% (SYNA: 2.20 against 2.60)');
const a3 = await q(`select public.breakout_queue_a('2026-12-17T01:05:00Z') n`);
ok(+a3[0].n === 0 && (await q(`select count(*) c from telegram_outbox`))[0].c === 3, 'the job runs twice: no second message');
ok((await q(`select count(*) c from flush_log`))[0].c === 1, 'the outbox is flushed once, after the messages are queued');
ok((await q(`select count(*) c from public.breakout_sent where kind = 'A'`))[0].c === 3, 'one claim per setup');
const wl = await q(`select symbol, reason from fast_watch where symbol in ('CNEY', 'SYNA')`);
ok(wl.length === 2 && wl.every(x => x.reason === 'alarm'), 'active setups are on fast_watch (so fast-scan prices them every minute)');
// weekend / holiday / early / data not in
ok(+(await q(`select public.breakout_queue_a('2026-12-19T01:30:00Z') n`))[0].n === 0, 'Friday evening 8:30 PM has no bars for that day: nothing (holiday or data not in)');
// muted tickers get nothing
await db.exec(`delete from public.breakout_sent; delete from public.breakout_setups; delete from telegram_outbox; insert into tg_mute values ('SYNA')`);
const a4 = await q(`select public.breakout_queue_a('2026-12-17T01:05:00Z') n`);
ok(+a4[0].n === 2 && (await q(`select text from telegram_outbox`)).every(x => !x.text.includes('SYNA')), 'a muted ticker gets no message A');
await db.exec(`delete from tg_mute`);

// ---- live helpers
await db.exec(`update public.breakout_setups set detected_d = detected_d - 30`);   // the database clock is not the test clock: pretend the evening was a month ago
let live = await q(`select * from public.breakout_live()`);
ok(live.some(x => x.symbol === 'CNEY'), 'breakout_live lists the active setups');
await db.exec(`insert into tg_mute values ('CNEY')`);
ok(!(await q(`select * from public.breakout_live()`)).some(x => x.symbol === 'CNEY'), 'a muted ticker is not in the live list');
await db.exec(`delete from tg_mute`);
const id = (await q(`select id from public.breakout_setups where symbol = 'CNEY'`))[0].id;
ok((await q(`select public.breakout_claim(${id}, 'C', 3.1) g`))[0].g === true && (await q(`select public.breakout_claim(${id}, 'C', 3.2) g`))[0].g === false, 'C is claimed once per setup');
ok((await q(`select public.breakout_claim(${id}, 'D', 3.5) g`))[0].g === true && (await q(`select public.breakout_claim(${id}, 'D', 3.6) g`))[0].g === false, 'D is claimed once per setup');
ok((await q(`select public.breakout_claim(${id}, 'B', 2.8) g`))[0].g === true && (await q(`select public.breakout_claim(${id}, 'B', 2.9) g`))[0].g === false, 'B is claimed once per day');
await db.exec(`update public.breakout_sent set d = d - 1 where setup_id = ${id} and kind = 'B'`);
ok((await q(`select public.breakout_claim(${id}, 'B', 2.9) g`))[0].g === true, '... and again the next day');
ok((await q(`select public.breakout_claim(${id}, 'A', 2.9) g`))[0].g === false, 'A cannot be claimed from outside');
live = await q(`select * from public.breakout_live() where symbol = 'CNEY'`);
ok(live[0].c_done === true && live[0].d_done === true && live[0].b_today === true, 'the live list says which messages are already out');

await db.exec(`update public.breakout_setups set detected_d = detected_d + 30`);
// ---- how long a setup lives
await db.exec(`update fast_watch set reason = 'alarm'`);
ok((await q(`select public.breakout_scan('2026-12-17') j`))[0].j.ended === 0 && (await q(`select status from public.breakout_setups where symbol = 'CNEY'`))[0].status === 'active', 'CNEY dipped to 2.46 on 12/17, just under the base low 2.47: still active');
await db.exec(`insert into price_history values ('CNEY', '2026-12-18', 2.7, 2.8, 2.2, 2.3, 1000000)`);
await q(`select public.breakout_scan('2026-12-18')`);
ok((await q(`select status, ended_why from public.breakout_setups where symbol = 'CNEY'`))[0].status === 'ended', 'a low of 2.20 (below 65% of 3.45 = 2.2425) ends it');
ok(!(await q(`select * from fast_watch`)).some(x => x.symbol === 'CNEY'), 'and it leaves fast_watch');
await db.exec(`update public.breakout_setups set status = 'active', ended_at = null, ended_why = null where symbol = 'CNEY'; delete from price_history where symbol = 'CNEY' and trading_date = '2026-12-18'`);
for (const d of ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']) await db.exec(`insert into price_history values ('CNEY', '${d}', 2.7, 2.8, 2.6, 2.7, 1000000)`);
await q(`select public.breakout_scan('2026-12-22')`);
ok((await q(`select status from public.breakout_setups where symbol = 'CNEY'`))[0].status === 'active', 'four trading days after the evening (12/17, 12/18, 12/21, 12/22): still active');
await q(`select public.breakout_scan('2026-12-23')`);
ok((await q(`select status, ended_why from public.breakout_setups where symbol = 'CNEY'`))[0].status === 'expired', 'five trading days after: expired');
ok((await q(`select public.breakout_scan('2026-12-23') j`))[0].j.new === 0, 'a setup that has ended is not created again');

// ---- nobody but the server
for (const role of ['anon', 'authenticated']) {
  await db.exec(`grant usage on schema public to ${role}; set role ${role}`);
  const e1 = await db.query(`select * from public.breakout_setups`).catch(e => e); const e2 = await db.query(`select public.breakout_queue_a()`).catch(e => e); const e3 = await db.query(`select * from public.breakout_live()`).catch(e => e);
  await db.exec('reset role');
  ok(e1 instanceof Error && e2 instanceof Error && e3 instanceof Error, `${role}: cannot read the tables or run the functions`);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
