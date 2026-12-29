// MAG 7+ 1-minute candles: migration 20261255 (NOT applied to the real database), in an in-memory Postgres (PGlite). Every candle is made up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261255_mag_1m_candles.sql', import.meta.url), 'utf8');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_/i.test(migration), 'the migration has no address, key or secret');
ok(/alter table public\.bars_1m enable row level security/.test(migration) && /revoke all on public\.bars_1m from public, anon, authenticated/.test(migration)
  && /grant select on public\.bars_1m to authenticated/.test(migration) && !/grant (insert|update|delete)[^;]*bars_1m[^;]*authenticated/i.test(migration), 'bars_1m: row security on, read for signed-in users, writes for the server only');
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
// the key and address are built here, not written out, so this file holds nothing that looks like a secret
const FAKE_KEY = 'k'.repeat(24), FAKE_URL = 'https://' + 'a'.repeat(12) + '.supabase.co';
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema cron; create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text);
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ insert into cron.job (jobname, schedule, command) values (a, b, c) returning jobid $f$;
  create function cron.unschedule(j bigint) returns boolean language sql as $f$ delete from cron.job where jobid = j returning true $f$;
  create schema net; create table net.log (url text, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) returns bigint language sql as $f$ insert into net.log values (url, body) returning 1::bigint $f$;
  create function public.cron_headers() returns jsonb language sql as $f$ select '{}'::jsonb $f$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $f$ begin perform net.http_post(url := '${FAKE_URL}/functions/v1/x', headers := jsonb_build_object('Authorization', 'Bearer ${FAKE_KEY}'), body := '{}'::jsonb, timeout_milliseconds := 1); end $f$;
  grant usage on schema public to anon, authenticated;
`);
await db.exec(migration);
await db.exec(migration);   // safe to run again
ok((await db.query(`select count(*)::int n from cron.job where jobname like 'mag-1m%'`)).rows[0].n === 3, 'run twice: still exactly three cron jobs');
const jobs = Object.fromEntries((await db.query(`select jobname, schedule, command from cron.job where jobname like 'mag-1m%'`)).rows.map(r => [r.jobname, r]));
ok(jobs['mag-1m-4pm']?.schedule === '10 20,21 * * 1-5' && jobs['mag-1m-8pm']?.schedule === '10 0,1 * * 2-6' && jobs['mag-1m-trim']?.schedule === '25 7 * * *'
  && jobs['mag-1m-4pm'].command === 'select public.mag_1m_kick()', 'cron: 4:10 PM (20:10 and 21:10 UTC, Mon-Fri), 8:10 PM (00:10 and 01:10 UTC, Tue-Sat), trim at 07:25 UTC');

// ---- candles. A full regular day: 09:30-15:59 New York, o=h=l=c=px, volume 1000 a minute. The minute is written in New York time and Postgres turns it into UTC.
const fullDay = (symbol, date, px, vol = 1000) => db.exec(`
  insert into public.bars_1m select '${symbol}', ((date '${date}' + time '09:30') + g * interval '1 minute') at time zone 'America/New_York', ${px}, ${px}, ${px}, ${px}, ${vol}
  from generate_series(0, 389) g`);
const setMin = async (symbol, date, hhmm, o, h, l, c) => (await db.query(`update public.bars_1m set o = ${o}, h = ${h}, l = ${l}, c = ${c}
  where symbol = '${symbol}' and ts = ((date '${date}' + time '${hhmm}') at time zone 'America/New_York')`)).affectedRows;
const DAYS = ['2026-12-14', '2026-12-15', '2026-12-16'];   // Mon, Tue, Wed
for (const d of DAYS) { await fullDay('AAA', d, 100); await fullDay('BBB', d, 50); }
const set = [
  ['AAA', '2026-12-14', '15:58', 100, 101.5, 100, 101], ['AAA', '2026-12-15', '15:58', 100, 102.4, 100, 102], ['AAA', '2026-12-16', '15:58', 100, 100.9, 100, 100],
  ['AAA', '2026-12-14', '15:59', 102, 103.2, 100, 100.5], ['AAA', '2026-12-15', '15:59', 100, 100.5, 100, 100.2], ['AAA', '2026-12-16', '15:59', 100, 101, 100, 100.4],
  ['BBB', '2026-12-16', '15:58', 50, 52.2, 50, 52]];
let touched = 0; for (const s of set) touched += await setMin(...s);
ok(touched === set.length, 'the made-up window candles are in place');
// days that must NOT count: a half day (regular until 13:00, then thin after-hours with a huge 15:58), a Saturday, and a holiday with one stray candle
await db.exec(`insert into public.bars_1m select 'AAA', ((date '2026-12-17' + time '09:30') + g * interval '1 minute') at time zone 'America/New_York', 100, 100, 100, 100, case when g < 210 then 1000 else 10 end from generate_series(0, 389) g`);
await setMin('AAA', '2026-12-17', '15:58', 100, 109, 100, 108);
await fullDay('AAA', '2026-12-12', 100); await setMin('AAA', '2026-12-12', '15:58', 100, 107, 100, 105);
await db.exec(`insert into public.bars_1m values ('AAA', ((date '2026-11-26' + time '15:58') at time zone 'America/New_York'), 100, 150, 100, 140, 5000)`);

const q = async sql => (await db.query(sql)).rows;
// ---- the report
const rep = await q(`select * from public.mag_close_spikes() where symbol = 'AAA' and minute in ('15:58', '15:59') order by minute`);
const a58 = rep[0], a59 = rep[1];
ok(a58.days === 3 && a58.n_1 === 2 && a58.n_2 === 1 && a58.n_3 === 0, `AAA 15:58: 3 days, spikes of $1 / $2 / $3 = ${a58.n_1} / ${a58.n_2} / ${a58.n_3} (2 / 1 / 0)`);
ok(+a58.avg_range_usd === 1.6 && +a58.max_range_usd === 2.4 && +a58.avg_move_usd === 1 && +a58.max_move_usd === 2 && a58.up_days === 2 && a58.down_days === 0, `AAA 15:58: average range 1.60, biggest 2.40, average move 1.00, biggest 2.00, up 2 / down 0 (${a58.avg_range_usd}, ${a58.max_range_usd}, ${a58.avg_move_usd}, ${a58.max_move_usd}, ${a58.up_days}/${a58.down_days})`);
ok(a59.n_1 === 2 && a59.n_2 === 1 && a59.n_3 === 1 && +a59.max_range_usd === 3.2 && a59.up_days === 2 && a59.down_days === 1 && Math.abs(+a59.avg_range_usd - 1.5667) < 0.0001 && Math.abs(+a59.avg_move_usd - 0.7) < 0.0001, 'AAA 15:59: a range of exactly $1.00 counts as a $1 spike; $3 spike found; up 2 / down 1');
const b58 = (await q(`select * from public.mag_close_spikes() where symbol = 'BBB' and minute = '15:58'`))[0];
ok(b58.n_1 === 1 && b58.n_2 === 1 && b58.n_3 === 0 && +b58.max_range_usd === 2.2, 'BBB 15:58: one $2 spike');
const win = await q(`select distinct minute from public.mag_close_spikes() order by minute`);
ok(win.length === 15 && win[0].minute === '15:45' && win.at(-1).minute === '15:59', 'the default window is 15:45 to 15:59 (15 minutes; 16:00 is not in it)');
ok((await q(`select count(*)::int n from public.mag_close_spikes(7, time '15:58', time '16:00')`))[0].n === 4, 'p_from / p_to choose the window (15:58-15:59, two stocks, two minutes)');
const two = (await q(`select * from public.mag_close_spikes(2) where symbol = 'AAA' and minute = '15:58'`))[0];
ok(two.days === 2 && two.n_1 === 1 && +two.max_range_usd === 2.4, 'p_days = 2 uses the last two full days only (12-15 and 12-16)');
const all = await q(`select * from public.mag_close_spikes(30)`);
ok(!all.some(r => +r.max_range_usd >= 5) && all.filter(r => r.symbol === 'AAA' && r.minute === '15:58')[0].days === 3, 'the half day, the Saturday and the holiday candle never count (no range of 5+, still 3 days)');
ok((await q(`select count(*)::int n from public.mag_close_rows(30, time '15:58', time '15:59') where d in ('2026-12-17', '2026-12-12', '2026-11-26')`))[0].n === 0, 'no row from those three dates');

// ---- the summary
const sum = await q(`select * from public.mag_close_spikes_summary()`);
const m58 = sum.find(r => r.kind === 'minute' && r.minute === '15:58'), m59 = sum.find(r => r.kind === 'minute' && r.minute === '15:59'), m50 = sum.find(r => r.kind === 'minute' && r.minute === '15:50');
ok(m58.spikes_1 === 3 && m58.spikes_2 === 2 && m58.spikes_3 === 0 && m58.top_symbol === 'AAA' && m58.top_spikes === 2, `minute 15:58: $1+ spikes over all stocks = ${m58.spikes_1} (3), top stock ${m58.top_symbol} with ${m58.top_spikes}`);
ok(m59.spikes_1 === 2 && m59.spikes_3 === 1 && m59.top_symbol === 'AAA', 'minute 15:59: 2 spikes of $1+, one of $3+');
ok(m50.spikes_1 === 0 && m50.top_symbol === null && m50.top_spikes === null, 'a quiet minute: no spikes, no top stock');
const sA = sum.find(r => r.kind === 'stock' && r.symbol === 'AAA'), sB = sum.find(r => r.kind === 'stock' && r.symbol === 'BBB');
ok(sA.spikes_1 === 4 && sA.spikes_2 === 2 && sA.spikes_3 === 1 && +sA.max_range_usd === 3.2 && String(sA.max_range_day.toISOString?.().slice(0, 10) ?? sA.max_range_day).startsWith('2026-12-14') && sA.max_range_minute === '15:59', 'AAA over the window: 4 / 2 / 1 spikes, biggest single minute $3.20 on 12-14 at 15:59');
ok(sB.spikes_1 === 1 && sB.spikes_2 === 1 && sB.spikes_3 === 0 && +sB.max_range_usd === 2.2 && sB.max_range_minute === '15:58', 'BBB over the window: 1 / 1 / 0 spikes, biggest $2.20 at 15:58');
ok(sum.filter(r => r.kind === 'minute').length === 15 && sum.filter(r => r.kind === 'stock').length === 2 && sum[0].kind === 'minute' && sum.at(-1).kind === 'stock', 'the summary: 15 minute rows first, then one row per stock');

// ---- New York minutes in summer and standard time (the UTC times are written out here)
await fullDay('CCC', '2026-07-15', 30); await fullDay('CCC', '2026-12-15', 30);
const sw = await setMin('CCC', '2026-12-15', '15:58', 30, 33, 30, 32) + await setMin('CCC', '2026-07-15', '15:58', 30, 32.5, 30, 31);
ok((await q(`select count(*)::int n from public.bars_1m where symbol = 'CCC' and ts in ('2026-12-15T20:58:00Z', '2026-07-15T19:58:00Z')`))[0].n === 2 && sw === 2,
  'in winter 15:58 New York is 20:58 UTC, in summer 19:58 UTC');
const dst = (await q(`select * from public.mag_close_spikes(100) where symbol = 'CCC' and minute = '15:58'`))[0];
ok(dst && dst.days === 2 && dst.n_2 === 2 && dst.n_3 === 1 && +dst.max_range_usd === 3, `summer and winter candles land in the same New York minute "15:58" (days ${dst?.days}, $3 spikes ${dst?.n_3})`);
ok((await q(`select count(*)::int n from public.mag_close_spikes(100) where symbol = 'CCC' and minute in ('14:58', '16:58', '19:58', '20:58')`))[0].n === 0, 'no candle ends up in a UTC-looking minute');

// ---- a second write of the same minute changes it, never adds
await db.exec(`insert into public.bars_1m values ('ZZZ', '2026-12-15T20:58:00Z', 1, 2, 1, 2, 10) on conflict (symbol, ts) do update set o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, v = excluded.v`);
await db.exec(`insert into public.bars_1m values ('ZZZ', '2026-12-15T20:58:00Z', 1, 3, 1, 3, 20) on conflict (symbol, ts) do update set o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, v = excluded.v`);
const z = await q(`select * from public.bars_1m where symbol = 'ZZZ'`);
ok(z.length === 1 && +z[0].h === 3 && +z[0].v === 20, 'writing the same (symbol, minute) twice keeps one row with the newest values');
ok(await db.query(`insert into public.bars_1m values ('ZZZ', '2026-12-15T20:58:00Z', 1, 3, 1, 3, 20)`).then(() => false, () => true), 'a plain duplicate is refused by the primary key');
await db.exec(`delete from public.bars_1m where symbol = 'ZZZ'`);

// ---- the collector's trigger (time gate, range, nothing stored)
const kicks = async (sql) => { await db.exec('delete from net.log'); await db.exec(sql); return (await q('select * from net.log')); };
const kickAt = async (utc, days = 'null') => kicks(`select public.mag_1m_kick(${days}, '${utc}'::timestamptz)`);
let k = await kickAt('2026-12-16T21:10:00Z');
ok(k.length === 1 && k[0].url === FAKE_URL + '/functions/v1/mag-1m-sync' && k[0].body.range === '1d', 'Wed 4:10 PM New York in standard time (21:10 UTC): one call to mag-1m-sync, range 1d');
ok((await kickAt('2026-12-16T20:10:00Z')).length === 0 && (await kickAt('2026-12-16T22:10:00Z')).length === 0, 'the 15:10 and 17:10 New York firings of the other time zone do nothing');
ok((await kickAt('2026-12-17T01:10:00Z')).length === 1 && (await kickAt('2026-12-17T00:10:00Z')).length === 0, 'Wed 8:10 PM New York (01:10 UTC) calls, 7:10 PM (00:10 UTC) does not');
ok((await kickAt('2026-07-15T20:10:00Z')).length === 1 && (await kickAt('2026-07-15T21:10:00Z')).length === 0 && (await kickAt('2026-07-16T00:10:00Z')).length === 1 && (await kickAt('2026-07-16T01:10:00Z')).length === 0, 'summer time: 20:10 UTC and 00:10 UTC call, 21:10 UTC and 01:10 UTC do not');
ok((await kickAt('2026-12-19T21:10:00Z')).length === 0 && (await kickAt('2026-12-20T01:10:00Z')).length === 0, 'Saturday and Sunday: no call (Friday 8:10 PM is Saturday 01:10 UTC and does call)');
ok((await kickAt('2026-12-19T01:10:00Z')).length === 1, 'Friday 8:10 PM New York (Saturday 01:10 UTC) calls');
k = await kickAt('2026-12-19T12:00:00Z', '7');
ok(k.length === 1 && k[0].body.range === '7d', 'select public.mag_1m_kick(7): a hand-started backfill runs any time, range 7d');

// ---- who can do what
const asRole = async (role, sql) => { await db.exec(`set role ${role}`); try { return await db.query(sql); } catch (e) { return e; } finally { await db.exec('reset role'); } };
ok((await asRole('anon', 'select * from public.bars_1m')) instanceof Error, 'anon cannot read bars_1m');
ok((await asRole('anon', 'select * from public.mag_close_spikes()')) instanceof Error && (await asRole('anon', 'select * from public.mag_close_spikes_summary()')) instanceof Error, 'anon cannot run the reports');
const rd = await asRole('authenticated', 'select count(*)::int n from public.bars_1m');
ok(!(rd instanceof Error) && rd.rows[0].n > 1000, 'a signed-in user can read the candles');
ok(!((await asRole('authenticated', 'select * from public.mag_close_spikes()')) instanceof Error) && !((await asRole('authenticated', 'select * from public.mag_close_spikes_summary()')) instanceof Error), 'a signed-in user can run both reports');
ok((await asRole('authenticated', `insert into public.bars_1m values ('EVIL', now(), 1, 1, 1, 1, 1)`)) instanceof Error, 'a signed-in user cannot add a candle');
const upd = await asRole('authenticated', `update public.bars_1m set c = 1 where symbol = 'AAA'`);
ok((upd instanceof Error || upd.affectedRows === 0) && (await q(`select count(*)::int n from public.bars_1m where c = 1 and symbol = 'AAA'`))[0].n === 0, 'a signed-in user cannot change a candle');
ok((await asRole('authenticated', `delete from public.bars_1m where symbol = 'AAA'`)) instanceof Error || (await q(`select count(*)::int n from public.bars_1m where symbol = 'AAA'`))[0].n > 0, 'a signed-in user cannot delete candles');
ok((await asRole('authenticated', `select public.mag_1m_kick(7)`)) instanceof Error && (await asRole('authenticated', `select public.mag_1m_trim()`)) instanceof Error
  && (await asRole('anon', `select public.mag_1m_kick(7)`)) instanceof Error && (await asRole('anon', `select public.mag_1m_trim()`)) instanceof Error, 'nobody but the server can start the collector or trim');
ok(!((await asRole('service_role', 'select public.mag_1m_trim()')) instanceof Error), 'the server can trim');

// ---- 120 days
await db.exec(`delete from public.bars_1m; insert into public.bars_1m values ('OLD', now() - interval '121 days', 1, 1, 1, 1, 1), ('NEW', now() - interval '119 days', 1, 1, 1, 1, 1), ('TDY', now(), 1, 1, 1, 1, 1)`);
const trimmed = (await q('select public.mag_1m_trim() n'))[0].n;
ok(trimmed === 1 && (await q('select symbol from public.bars_1m order by symbol')).map(r => r.symbol).join() === 'NEW,TDY', 'the nightly trim removes candles older than 120 days and nothing else');
ok((await q('select * from public.mag_close_spikes()')).length === 0 && (await q('select * from public.mag_close_spikes_summary()')).length === 0, 'no useful candles: the reports are empty, not an error');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
