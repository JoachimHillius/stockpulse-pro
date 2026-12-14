// Migration 20261231 (not applied to the real database), run in an in-memory Postgres (PGlite) against made-up stand-ins. Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const file = n => fs.readFileSync(new URL('../../supabase/migrations/' + n, import.meta.url), 'utf8');
const migration = file('20261231_alarm_center.sql');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
const tierSql = (() => { const s = file('20261214_next_day_outlook.sql'); const a = s.indexOf('create or replace function public.tg_tier'), b = s.indexOf('revoke all on function public.tg_tier'); return s.slice(a, b); })();
const U1 = '00000000-0000-0000-0000-000000000001', U2 = '00000000-0000-0000-0000-000000000002';
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth; create table auth.users (id uuid primary key);
  insert into auth.users values ('${U1}'), ('${U2}');
  create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
  create schema cron; create table cron.job (jobid serial, jobname text, schedule text, command text);
  insert into cron.job (jobname, schedule, command) values ('wl-alarm-a', '3-59/5 8-23 * * 1-5', 'select public.alarm_check()'), ('wl-alarm-b', '3-59/5 0 * * 2-6', 'select public.alarm_check()'), ('pos-alarm-a', '3-59/5 8-23 * * 1-5', 'select public.pos_alarm_check()');
  create function cron.unschedule(id bigint) returns boolean language sql as $$ delete from cron.job where jobid = id; select true $$;
  -- made-up stand-ins for what the migration reads
  create function public.sp_owner() returns uuid language sql stable as $$ select '${U1}'::uuid $$;
  create function public.sp_px(v numeric) returns text language sql immutable as $$ select case when v is null then '—' else '$' || round(v, case when v < 1 then 4 else 2 end)::text end $$;
  create table public.fast_watch (symbol text primary key, added_at timestamptz default now(), last_move_at timestamptz default now(), reason text);
  create table public.fast_ticks (symbol text, at timestamptz, px numeric, pct numeric, primary key (symbol, at));
  create table public.fast_prev5 (symbol text primary key, px numeric, at timestamptz);
  create table public.bars_15m (symbol text, ts timestamptz, o real, h real, l real, c real, v bigint, primary key (symbol, ts));
  create table public.sp_compare (symbol text, list text default 'mag7', added_at timestamptz default now());
  create table public.price_live (symbol text, price numeric, ext_price numeric, volume numeric, market_state text, updated_at timestamptz);
  create table public.market_live (symbol text, price numeric, ext_price numeric, volume numeric, market_state text, updated_at timestamptz);
  create table public.price_history (symbol text, trading_date date, close numeric);
  create table public.telegram_outbox (id bigserial primary key, text text, parse_mode text, sent_at timestamptz, status text);
  create table public.alarms (id bigserial primary key, symbol text, level numeric, direction text check (direction in ('above','below')), note text, channel text default 'badge',
    status text default 'armed' check (status in ('armed','triggered','dismissed')), created_at timestamptz default now(), triggered_at timestamptz);
  insert into public.alarms (symbol, level, direction, note, status) values ('QCOM', 209.29, 'above', 'old note', 'armed'), ('RIVN', 15, 'below', null, 'triggered');
  insert into public.sp_compare (symbol) values ('AAPL'),('MSFT'),('GOOGL'),('AMZN'),('NVDA'),('META'),('TSLA'),('SPCX'),('AMD'),('MU'),('SNDK'),('AVGO'),('TSM'),('ANT');
  grant usage on schema public to anon, authenticated, service_role; grant usage on schema auth to authenticated, anon;`);
await db.exec(tierSql);
await db.exec(migration);

const NOW = '2026-12-09T15:00:00Z';   // Wed 10:00 AM ET (winter time)
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const secs = (base, s) => new Date(Date.parse(base) + s * 1000).toISOString();
const tick = (sym, at, px, pct = null, vol = null) => q(`insert into fast_ticks (symbol, at, px, pct, vol) values ($1, $2, $3, $4, $5) on conflict (symbol, at) do update set px = excluded.px, pct = excluded.pct, vol = excluded.vol`, [sym, at, px, pct, vol]);
const rule = async (type, symbols, params, o = {}) => (await q(`insert into alarm_rules (user_id, type, symbols, params, to_telegram, to_computer, repeat, active, note) values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9) returning id`,
  [o.user || U1, type, symbols, JSON.stringify(params), o.tg ?? true, o.pc ?? true, o.repeat ?? false, o.active ?? true, o.note ?? null]))[0].id;
const reset = async () => { await db.exec(`delete from alarm_events; delete from alarm_rules; delete from fast_ticks; delete from telegram_outbox; delete from fast_watch; delete from bars_15m;`); };
const evalAt = async (at = NOW) => (await q(`select alarm_eval($1::timestamptz) n`, [at]))[0].n;
const events = async () => q(`select rule_id, symbol, text, px, horn, to_computer from alarm_events order by id`);
const outbox = async () => q(`select text, parse_mode from telegram_outbox order by id`);

// ── the old armed alarm moved, the old jobs gone (checked first: the migration has just run) ──
{
  const rules = await q(`select user_id, type, symbols, params, to_telegram, to_computer, repeat, active, note from alarm_rules`);
  ok(rules.length === 1 && rules[0].type === 1 && rules[0].symbols[0] === 'QCOM' && Number(rules[0].params.level) === 209.29 && rules[0].params.direction === 'above'
     && rules[0].to_telegram && rules[0].to_computer && !rules[0].repeat && rules[0].active && rules[0].note === 'old note' && rules[0].user_id === U1, 'old armed alarm (QCOM above 209.29) became a type-1 rule: Telegram + computer, no repeat, owned by the owner');
  const old = Object.fromEntries((await q(`select symbol, status from alarms`)).map(r => [r.symbol, r.status]));
  ok(old.QCOM === 'moved' && old.RIVN === 'triggered', 'the old row is marked moved; a triggered one is left alone; the old table is still there');
  ok(JSON.stringify((await q(`select jobname from cron.job order by 1`)).map(r => r.jobname)) === '["pos-alarm-a"]', 'wl-alarm-a / wl-alarm-b are unscheduled; the position alarm job is untouched');
  ok((await q(`select reason from fast_watch where symbol = 'QCOM'`))[0]?.reason === 'alarm', 'the moved alarm\'s stock is pinned on fast_watch (reason alarm)');
  await db.exec(migration);   // running it twice moves nothing twice
  ok((await q(`select count(*)::int c from alarm_rules`))[0].c === 1, 'running the migration again does not duplicate the moved alarm');
}
await reset();

// ── type 1: price level ──
await rule(1, ['XYZ'], { level: 12.30, direction: 'above' });
await rule(1, ['XYZ'], { level: 12.30, direction: 'below' });
await tick('XYZ', secs(NOW, -20), 12.30, 2.14);
let n = await evalAt();
let ev = await events();
ok(n === 2 && ev.length === 2, `type 1: a price equal to the level fires both "above" and "below" (${ev.length} events)`);
ok(ev[0].text === '🔔 <b>ALARM XYZ $12.30</b> · ⬆️ crossed above $12.30 · +2.1% today' && ev[1].text === '🔔 <b>ALARM XYZ $12.30</b> · ⬇️ crossed below $12.30 · +2.1% today', `type 1 text exactly (${ev[0].text})`);
ok((await outbox()).length === 2 && (await outbox()).every(r => r.parse_mode === 'HTML'), 'type 1: queued for Telegram as HTML');
ok((await q(`select count(*)::int c from alarm_rules where active`))[0].c === 0, 'type 1: both rules switched themselves off (no repeat)');
ok(await evalAt() === 0 && (await events()).length === 2, 'type 1: a second run fires nothing more');
await reset();
await rule(1, ['XYZ'], { level: 12.30, direction: 'above' }); await rule(1, ['ABC'], { level: 0.5, direction: 'below' });
await tick('XYZ', secs(NOW, -20), 12.29, 1); await tick('ABC', secs(NOW, -20), 0.5001, 1);
ok(await evalAt() === 0, 'type 1: 12.29 is not above 12.30, 0.5001 is not below 0.5');
await tick('ABC', secs(NOW, -10), 0.4999, -1);
{ const got = await evalAt(); const e0 = (await events())[0]; ok(got === 1 && !!e0 && e0.text.startsWith('🔔 <b>ALARM ABC $0.4999</b> · ⬇️ crossed below $0.5000 · −1.0% today'), `type 1: the newest tick counts; fall shows − (${got} ${e0?.text})`); }
await reset();
await rule(1, ['XYZ'], { level: 10, direction: 'above' }); await tick('XYZ', secs(NOW, -200), 11, 1);
ok(await evalAt() === 0, 'a tick older than 3 minutes is stale: nothing fires');

// ── type 2: % move ──
await reset();
await rule(2, ['XYZ'], { pct: 3, window: 1, dir: 'up' });
await tick('XYZ', secs(NOW, -60), 11.96); await tick('XYZ', NOW, 12.34, 5);
ok(await evalAt() === 1 && (await events())[0].text === '🔔 <b>XYZ +3.2% in 1 min</b> · $12.34 (from $11.96)', 'type 2: +3.2% in 1 min, text exactly');
const t2 = async (pxFrom, pxTo, params, refOffset = -60) => { await reset(); await rule(2, ['XYZ'], params); await tick('XYZ', secs(NOW, refOffset), pxFrom); await tick('XYZ', NOW, pxTo); return (await evalAt()) === 1; };
ok(await t2(100, 101, { pct: 1, window: 1, dir: 'up' }), 'type 2: exactly +1.00% fires (equal counts)');
ok(!(await t2(100, 100.99, { pct: 1, window: 1, dir: 'up' })), 'type 2: +0.99% does not');
ok(await t2(100, 99, { pct: 1, window: 1, dir: 'down' }) && !(await t2(100, 101, { pct: 1, window: 1, dir: 'down' })), 'type 2: down fires on a fall of 1.00%, not on a rise');
ok(await t2(100, 99, { pct: 1, window: 1, dir: 'either' }) && await t2(100, 101, { pct: 1, window: 1, dir: 'either' }) && !(await t2(100, 100.5, { pct: 1, window: 1, dir: 'either' })), 'type 2: either fires on both sides, not on a small move');
ok(!(await t2(100, 99, { pct: 1, window: 1, dir: 'up' })), 'type 2: up ignores a fall');
ok(await t2(100, 102, { pct: 2, window: 1, dir: 'up' }, -100) && await t2(100, 102, { pct: 2, window: 1, dir: 'up' }, -20), 'type 2: the reference tick may be 40 seconds either side of 1 minute ago (−100 s and −20 s)');
ok(!(await t2(100, 102, { pct: 2, window: 1, dir: 'up' }, -101)) && !(await t2(100, 102, { pct: 2, window: 1, dir: 'up' }, -19)), 'type 2: 41 seconds off is too far (−101 s and −19 s): no reference tick, no alarm');
ok(await t2(100, 106, { pct: 5, window: 5, dir: 'up' }, -300) && await t2(100, 106, { pct: 5, window: 5, dir: 'up' }, -340), 'type 2: the 5-minute window uses the tick 5 minutes ago (±40 s)');
ok(!(await t2(100, 106, { pct: 5, window: 5, dir: 'up' }, -60)), 'type 2: the 5-minute window does not use the 1-minute tick');
ok(!(await t2(100, 106, { pct: 5, window: 1, dir: 'up' }, -300)), 'type 2: the 1-minute window does not use the 5-minute tick');
await reset(); await rule(2, ['XYZ'], { pct: 2, window: 5, dir: 'down' }); await tick('XYZ', secs(NOW, -300), 20); await tick('XYZ', NOW, 19.5);
await evalAt(); ok((await events())[0].text === '🔔 <b>XYZ −2.5% in 5 min</b> · $19.50 (from $20.00)', 'type 2: a fall reads −2.5% in 5 min');

// ── type 3: volume spike (regular hours only, 20-day same-slot average ÷ 3) ──
const bars = async (sym, slotEt, v, olderV) => {   // 25 weekdays before 2026-12-09: the newest 20 get v, the 5 older ones olderV (they must not count)
  let d = new Date('2026-12-08T12:00:00Z'), k = 0;
  while (k < 25) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) { const ds = d.toISOString().slice(0, 10);
      await q(`insert into bars_15m (symbol, ts, v) values ($1, ($2 || ' ' || $3)::timestamp at time zone 'America/New_York', $4)`, [sym, ds, slotEt, k < 20 ? v : olderV]); k++; }
    d = new Date(d.getTime() - 86400000); }
};
await reset(); await bars('XYZ', '10:00', 300000, 90000000);
const spike = async (vol5, mult, at = NOW, refVol = 700000, ref = secs(at, -300)) => { await db.exec(`delete from fast_ticks; delete from alarm_events; delete from alarm_rules`); await rule(3, ['XYZ'], { mult });
  await tick('XYZ', ref, 12, null, refVol); await tick('XYZ', at, 12.34, null, refVol + vol5); return await evalAt(at); };
ok(await spike(300000, 3) === 1, 'type 3: exactly 3.0× the normal 5 minutes (20-day average 300,000 ÷ 3 = 100,000) fires');
ok((await events())[0].text === '🔔 <b>XYZ VOLUME SPIKE 3.0×</b> normal for this time · $12.34', 'type 3 text exactly');
ok(await spike(299999, 3) === 0, 'type 3: 299,999 is just under 3.0×: no alarm (and the 5 older days with huge volume are not used)');
ok(await spike(410000, 4) === 1 && (await events())[0].text.includes('SPIKE 4.1×'), 'type 3: 4.1× reads SPIKE 4.1×');
// the same-slot bar: at 10:07 the 10:00 bar is still the normal one; at 10:15 the 10:15 bar (no data) means no alarm
const T1007 = '2026-12-09T15:07:00Z', T1015 = '2026-12-09T15:15:00Z';
ok(await spike(300000, 3, T1007) === 1, 'type 3: 10:07 uses the 10:00 bar');
ok(await spike(300000, 3, T1015) === 0, 'type 3: 10:15 uses the 10:15 bar, which has no history here: no alarm');
// regular hours only
await bars('XYZ', '09:30', 300000, 300000); await bars('XYZ', '16:00', 300000, 300000); await bars('XYZ', '09:35', 300000, 300000);
ok(await spike(300000, 3, '2026-12-09T14:29:00Z', 700000) === 0, 'type 3: 9:29 AM ET: before the open, no alarm');
ok(await spike(300000, 3, '2026-12-09T14:34:50Z', 700000, '2026-12-09T14:29:50Z') === 0, 'type 3: 9:34:50 with the reference tick at 9:29:50 (before the open, yesterday\'s volume): no alarm');
ok(await spike(300000, 3, '2026-12-09T14:35:00Z', 700000, '2026-12-09T14:30:00Z') === 1, 'type 3: 9:35 with the reference tick at 9:30:00: allowed');
ok(await spike(300000, 3, '2026-12-09T21:00:00Z') === 0 && await spike(300000, 3, '2026-12-09T21:05:00Z') === 0, 'type 3: 4:00 PM and after: no alarm');
await db.exec(`delete from fast_ticks; delete from alarm_events; delete from alarm_rules`); await rule(3, ['XYZ'], { mult: 3 }); await tick('XYZ', secs(NOW, -300), 12, null, 2000000); await tick('XYZ', NOW, 12, null, 1500000);
ok(await evalAt() === 0, 'type 3: volume that went down (a reset) is not a spike');
await db.exec(`delete from fast_ticks; delete from alarm_events; delete from alarm_rules`); await rule(3, ['NOBARS'], { mult: 1 }); await tick('NOBARS', secs(NOW, -300), 12, null, 100); await tick('NOBARS', NOW, 12, null, 900000);
ok(await evalAt() === 0, 'type 3: a stock with no bars_15m history never fires');

// ── type 4: volume reached ──
await reset();
const reached = async (vol, shares, at = NOW, repeat = false) => { await db.exec(`delete from fast_ticks; delete from alarm_events; delete from alarm_rules`); await rule(4, ['XYZ'], { shares }, { repeat }); await tick('XYZ', secs(at, -10), 12.34, null, vol); return await evalAt(at); };
ok(await reached(10000000, 10000000) === 1 && (await events())[0].text === '🔔 <b>XYZ VOLUME 10M</b> reached 10M · $12.34', 'type 4: exactly 10,000,000 fires; text exactly');
ok(await reached(10200000, 10000000) === 1 && (await events())[0].text === '🔔 <b>XYZ VOLUME 10.2M</b> reached 10M · $12.34', 'type 4: 10.2M reached 10M');
ok(await reached(9999999, 10000000) === 0, 'type 4: 9,999,999 does not');
ok(await reached(900000, 750000) === 1 && (await events())[0].text.includes('VOLUME 900K</b> reached 750K'), 'type 4: thousands read 900K / 750K');
ok(await reached(20000000, 10000000, '2026-12-09T14:00:00Z') === 0, 'type 4: before 9:30 AM ET the day volume is still yesterday\'s: no alarm');
// once: a repeat rule does not fire a second time the same day
await reached(12000000, 10000000, NOW, true);
await tick('XYZ', secs(NOW, 1190), 12.4, null, 13000000);
ok(await evalAt(secs(NOW, 1200)) === 0 && (await events()).length === 1, 'type 4: even with repeat, volume reached fires once a day');

// ── type 5: MAG 7+ horn ──
await reset();
const MAG = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'META', 'TSLA', 'SPCX', 'AMD', 'MU', 'SNDK', 'AVGO', 'TSM', 'ANT'];
const flat = async (move = {}) => { await db.exec(`delete from fast_ticks`); for (const s of [...MAG, 'XYZ']) { await tick(s, secs(NOW, -60), 100); await tick(s, NOW, move[s] ?? 100); } };
await rule(5, null, {});
await flat({ XYZ: 150 }); await tick('NVDA', secs(NOW, -60), 126.64); await tick('NVDA', NOW, 127.40, 1);
ok(await evalAt() === 1, 'type 5: all 14 are watched, only NVDA moved 0.6% (default 0.5%)');
ev = await events();
ok(ev.length === 1 && ev[0].symbol === 'NVDA' && ev[0].horn === true && ev[0].text === '🚨🚨 <b>MAG 7+ FAST MOVE — NVDA +0.6% IN 1 MIN</b> 🚨🚨 · $127.40 (from $126.64)', `type 5: NVDA only, horn flag on, text exactly (${ev[0]?.text})`);
ok((await q(`select count(*)::int c from alarm_events where symbol = 'XYZ'`))[0].c === 0, 'type 5: a stock outside the MAG 7+ list is not watched (even with +50%)');
await reset(); await rule(5, null, { pct: 0.5, dir: 'either' }, { repeat: true });
await flat(Object.fromEntries(MAG.map((s, k) => [s, k % 2 ? 99.4 : 100.6])));
ok(await evalAt() === 14 && (await events()).length === 14, 'type 5: all 14 moving at once: 14 events, 14 messages');
ok((await events()).filter(e => /−0\.6% IN 1 MIN/.test(e.text)).length === 7 && (await events()).filter(e => /\+0\.6% IN 1 MIN/.test(e.text)).length === 7, 'type 5: either: both directions, − and + texts');
await reset(); await rule(5, ['AMD'], { pct: 0.5, dir: 'up' }); await flat({ NVDA: 101, AMD: 100.5 });
ok(await evalAt() === 1 && (await events())[0].symbol === 'AMD', 'type 5: chosen stocks only (AMD +0.5% exactly fires, NVDA +1% is not watched)');
await reset(); await rule(5, null, { pct: 0.5, dir: 'down' }); await flat({ NVDA: 101, AMD: 99.5 });
ok(await evalAt() === 1 && (await events())[0].symbol === 'AMD', 'type 5: down ignores NVDA rising');
await reset(); await rule(5, null, {}); await flat(); await tick('NVDA', secs(NOW, -300), 90);
await db.exec(`delete from fast_ticks where symbol = 'NVDA' and at = '${secs(NOW, -60)}'`);
ok(await evalAt() === 0, 'type 5: the window is 1 minute; a move against a 5-minute-old tick does not count');
await reset(); await rule(5, null, {}); await flat({ NVDA: 101 });
await evalAt(); ok((await q(`select active from alarm_rules`))[0].active === false, 'type 5: a non-repeat horn switches itself off after firing');

const asUserPre = async (who, sql) => { await db.exec(`set request.jwt.claim.sub = '${who === 'u2' ? U2 : U1}'; set role authenticated;`); try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec(`reset role; set request.jwt.claim.sub = '';`); } };

// ── spoken text (STEP 250): the rule's own say text is copied; without one, the alarm is spoken automatically ──
const sayOf = async () => (await q(`select say, text from alarm_events order by id`)).map(r => r.say);
await reset(); await rule(1, ['TSLA'], { level: 420, direction: 'above' }); await tick('TSLA', secs(NOW, -10), 421);
await evalAt(); ok((await sayOf())[0] === 'TSLA crossed above 420 dollars', 'say, type 1: "TSLA crossed above 420 dollars"');
await reset(); await rule(1, ['XYZ'], { level: 12.3, direction: 'below' }); await tick('XYZ', secs(NOW, -10), 12.2);
await evalAt(); ok((await sayOf())[0] === 'XYZ crossed below 12.3 dollars', 'say, type 1: a level with decimals is spoken without a trailing zero (12.3 dollars)');
await reset(); await rule(1, ['XYZ'], { level: 0.5, direction: 'below' }); await tick('XYZ', secs(NOW, -10), 0.4);
await evalAt(); ok((await sayOf())[0] === 'XYZ crossed below 0.5 dollars', 'say, type 1: under $1: 0.5 dollars');
const say2 = async (from, to, params, off = -60) => { await reset(); await rule(2, ['XYZ'], params); await tick('XYZ', secs(NOW, off), from); await tick('XYZ', NOW, to); await evalAt(); return (await sayOf())[0]; };
ok(await say2(11.96, 12.34, { pct: 3, window: 1, dir: 'up' }) === 'XYZ up 3.2 percent in one minute', 'say, type 2: "XYZ up 3.2 percent in one minute"');
ok(await say2(100, 103, { pct: 3, window: 1, dir: 'up' }) === 'XYZ up 3 percent in one minute', 'say, type 2: a whole number is spoken as 3, not 3.0');
ok(await say2(20, 19.5, { pct: 2, window: 5, dir: 'down' }, -300) === 'XYZ down 2.5 percent in five minutes', 'say, type 2: "XYZ down 2.5 percent in five minutes"');
await reset(); await bars('XYZ', '10:00', 300000, 300000);
const say3 = async vol5 => { await db.exec(`delete from fast_ticks; delete from alarm_events; delete from alarm_rules`); await rule(3, ['XYZ'], { mult: 3 }); await tick('XYZ', secs(NOW, -300), 12, null, 700000); await tick('XYZ', NOW, 12.34, null, 700000 + vol5); await evalAt(); return (await sayOf())[0]; };
ok(await say3(410000) === 'XYZ volume spike, 4.1 times normal' && await say3(300000) === 'XYZ volume spike, 3 times normal', 'say, type 3: "XYZ volume spike, 4.1 times normal" / "3 times normal"');
const say4 = async shares => { await db.exec(`delete from fast_ticks; delete from alarm_events; delete from alarm_rules`); await rule(4, ['XYZ'], { shares }); await tick('XYZ', secs(NOW, -10), 12.34, null, 2000000000); await evalAt(); return (await sayOf())[0]; };
ok(await say4(10000000) === 'XYZ volume reached 10 million' && await say4(2500000) === 'XYZ volume reached 2.5 million' && await say4(750000) === 'XYZ volume reached 750 thousand' && await say4(1200000000) === 'XYZ volume reached 1.2 billion', 'say, type 4: 10 million / 2.5 million / 750 thousand / 1.2 billion');
await reset(); await rule(5, null, {}); await flat({ NVDA: 100.6 });
await evalAt(); ok((await sayOf())[0] === 'MAG 7 fast move. NVDA up 0.6 percent in one minute', 'say, type 5: "MAG 7 fast move. NVDA up 0.6 percent in one minute"');
await reset(); await rule(5, null, {}); await flat({ AMD: 99.4 });
await evalAt(); ok((await sayOf())[0] === 'MAG 7 fast move. AMD down 0.6 percent in one minute', 'say, type 5: a fall is spoken as down');
// an own say text: stored, copied to the event, spoken text replaces the automatic one, and only then a 🗣 line goes to Telegram
await reset(); await q(`insert into alarm_rules (user_id, type, symbols, params, say) values ($1, 1, '{XYZ}', '{"level":42,"direction":"above"}', $2)`, [U1, 'XYZ is moving to the 42 level']);
await tick('XYZ', secs(NOW, -10), 43); await evalAt();
ok((await q(`select say from alarm_rules`))[0].say === 'XYZ is moving to the 42 level' && (await sayOf())[0] === 'XYZ is moving to the 42 level', 'own say text: stored on the rule and copied to the event (replaces the automatic text)');
ok((await outbox())[0].text.endsWith('\n🗣 XYZ is moving to the 42 level') && !(await events())[0].text.includes('🗣'), 'own say text: Telegram gets a "🗣 ..." line; the banner text (event text) does not');
await reset(); await q(`insert into alarm_rules (user_id, type, symbols, params, say, note) values ($1, 1, '{XYZ}', '{"level":42,"direction":"above"}', $2, 'n')`, [U1, '<b>x</b> & y']);
await tick('XYZ', secs(NOW, -10), 43); await evalAt();
ok((await outbox())[0].text.endsWith('\n📝 n\n🗣 &lt;b&gt;x&lt;/b&gt; &amp; y'), 'own say text: HTML-escaped in Telegram, after the note');
await reset(); await rule(1, ['XYZ'], { level: 42, direction: 'above' }); await tick('XYZ', secs(NOW, -10), 43); await evalAt();
ok(!(await outbox())[0].text.includes('🗣') && (await sayOf())[0] === 'XYZ crossed above 42 dollars', 'no own say text: no 🗣 line in Telegram, the automatic text is still stored for the page');
await reset(); await q(`insert into alarm_rules (user_id, type, symbols, params, say) values ($1, 1, '{XYZ}', '{"level":42,"direction":"above"}', '   ')`, [U1]);
await tick('XYZ', secs(NOW, -10), 43); await evalAt();
ok(!(await outbox())[0].text.includes('🗣') && (await sayOf())[0] === 'XYZ crossed above 42 dollars', 'a blank say text counts as none');
let tooLong = false; try { await q(`insert into alarm_rules (user_id, type, symbols, params, say) values ($1, 1, '{TSLA}', '{"level":1,"direction":"above"}', $2)`, [U1, 'x'.repeat(121)]); } catch (_) { tooLong = true; }
let fits = true; try { await q(`insert into alarm_rules (user_id, type, symbols, params, say) values ($1, 1, '{TSLA}', '{"level":1,"direction":"above"}', $2)`, [U1, 'x'.repeat(120)]); } catch (_) { fits = false; }
ok(tooLong && fits, 'say text: 120 characters fit, 121 are refused');
ok((await asUserPre('u2', `select say from alarm_events`)).rows.length === 0, 'say text: another user sees none of it (RLS)');

// ── delivery switches, repeat, note ──
await reset(); await rule(2, ['XYZ'], { pct: 1, window: 1, dir: 'up' }, { tg: false, pc: true });
await tick('XYZ', secs(NOW, -60), 100); await tick('XYZ', NOW, 102);
ok(await evalAt() === 0 && (await outbox()).length === 0 && (await events()).length === 1 && (await events())[0].to_computer === true, 'Computer only: an event for the page, nothing in the Telegram outbox');
await reset(); await rule(2, ['XYZ'], { pct: 1, window: 1, dir: 'up' }, { tg: true, pc: false });
await tick('XYZ', secs(NOW, -60), 100); await tick('XYZ', NOW, 102);
ok(await evalAt() === 1 && (await outbox()).length === 1 && (await events()).length === 1 && (await events())[0].to_computer === false, 'Telegram only: queued for Telegram; the event is marked not for the computer');
await reset(); await rule(2, ['XYZ'], { pct: 1, window: 1, dir: 'up' }, { tg: false, pc: false });
await tick('XYZ', secs(NOW, -60), 100); await tick('XYZ', NOW, 102);
ok(await evalAt() === 0 && (await events()).length === 0 && (await outbox()).length === 0 && (await q(`select active from alarm_rules`))[0].active === true, 'both switches off: nothing happens and the rule is left alone');
await reset(); await rule(2, ['XYZ'], { pct: 1, window: 1, dir: 'up' }, { active: false });
await tick('XYZ', secs(NOW, -60), 100); await tick('XYZ', NOW, 102);
ok(await evalAt() === 0, 'an alarm that is switched Off never fires');
// repeat: at most once per 15 minutes
await reset(); const rid = await rule(2, ['XYZ'], { pct: 1, window: 1, dir: 'up' }, { repeat: true });
const up = async at => { await tick('XYZ', secs(at, -60), 100); await tick('XYZ', at, 102); return await evalAt(at); };
ok(await up(NOW) === 1, 'repeat: fires the first time');
ok(await up(secs(NOW, 60)) === 0 && await up(secs(NOW, 14 * 60 + 59)) === 0, 'repeat: not again within 15 minutes (1:00 and 14:59 later)');
ok(await up(secs(NOW, 15 * 60)) === 1, 'repeat: again exactly 15:00 later');
ok((await q(`select active, last_fired_at from alarm_rules where id = $1`, [rid]))[0].active === true, 'repeat: the rule stays on');
// note, HTML-escaped
await reset(); await rule(1, ['XYZ'], { level: 10, direction: 'above' }, { note: '<b>x</b> & y' }); await tick('XYZ', secs(NOW, -10), 11);
await evalAt(); ok((await events())[0].text.endsWith('\n📝 &lt;b&gt;x&lt;/b&gt; &amp; y') && (await outbox())[0].text.endsWith('\n📝 &lt;b&gt;x&lt;/b&gt; &amp; y'), 'the note is added as 📝 and HTML-escaped (event and Telegram)');
// tier squares as usual: a line that starts with the ticker gets its square from the existing outbox trigger
await reset(); await rule(2, ['NVDA'], { pct: 1, window: 1, dir: 'up' }); await tick('NVDA', secs(NOW, -60), 100); await tick('NVDA', NOW, 102);
await evalAt(); ok((await outbox())[0].text.includes('🟦') && (await events())[0].text.indexOf('🟦') === -1, 'tier squares: the Telegram text of a MAG 7+ stock gets its 🟦 from the existing trigger');

// ── fast_watch pins ──
await reset();
const pins = async () => Object.fromEntries((await q(`select symbol, reason from fast_watch`)).map(r => [r.symbol, r.reason]));
const r1 = await rule(1, ['XYZ'], { level: 10, direction: 'above' });
ok((await pins()).XYZ === 'alarm', 'pin: an active alarm\'s stock goes on fast_watch with reason alarm');
await q(`update alarm_rules set active = false where id = $1`, [r1]);
ok(!('XYZ' in await pins()), 'pin: switched off, the stock leaves fast_watch');
await q(`update alarm_rules set active = true, to_telegram = false, to_computer = false where id = $1`, [r1]);
ok(!('XYZ' in await pins()), 'pin: both switches off, not pinned');
await q(`delete from alarm_rules`);
await rule(5, null, {});
ok(Object.entries(await pins()).every(([s, r]) => MAG.includes(s) && r === 'alarm') && Object.keys(await pins()).length === 14, 'pin: exactly the 14 MAG 7+ stocks, all reason alarm');
await q(`delete from alarm_rules`);
ok(Object.keys(await pins()).length === 0, 'pin: the horn deleted, all 14 are unpinned');
// fast_promote: pinned rows are never dropped for being quiet and keep their reason; unneeded alarm rows go; others behave as before
await rule(1, ['PIN'], { level: 10, direction: 'above' });
await q(`update fast_watch set last_move_at = now() - interval '3 hours' where symbol = 'PIN'`);
await q(`insert into fast_watch (symbol, reason, last_move_at) values ('OLD', 'moved 0.10 in 5 min', now() - interval '3 hours'), ('NEW', 'moved 0.10 in 5 min', now()), ('GHOST', 'alarm', now())`);
await q(`insert into fast_prev5 values ('PIN', 20, now() - interval '5 minutes')`);
await q(`insert into price_live values ('PIN', 21, null, 1000000, 'REGULAR', now())`);
const pr = (await q(`select fast_promote() r`))[0].r;
const after = await pins();
ok(after.PIN === 'alarm' && !('OLD' in after) && after.NEW && !('GHOST' in after), `fast_promote: PIN (a quiet 3 hours, but pinned) stays with reason alarm even though it moved 5%; OLD is dropped as before; GHOST (alarm row nobody needs) is removed (${JSON.stringify(after)})`);
ok(pr.on_list === 2 && pr.moved === 1, 'fast_promote still reports its counts');

// ── rule check, RLS, grants ──
const asUser = async (who, sql, p = []) => { await db.exec(`set request.jwt.claim.sub = '${who === 'u1' ? U1 : who === 'u2' ? U2 : ''}'; set role ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'};`);
  try { return { rows: (await db.query(sql, p)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec(`reset role; set request.jwt.claim.sub = '';`); } };
await reset();
const bad = [[6, ['XYZ'], { level: 1, direction: 'above' }], [1, ['XYZ'], { direction: 'above' }], [1, ['XYZ'], { level: 1, direction: 'sideways' }], [1, ['xyz'], { level: 1, direction: 'above' }], [1, null, { level: 1, direction: 'above' }],
  [1, [], { level: 1, direction: 'above' }], [1, ['XYZ'], { level: -5, direction: 'above' }], [2, ['XYZ'], { pct: 1, window: 3, dir: 'up' }], [2, ['XYZ'], { pct: 0, window: 1, dir: 'up' }], [2, ['XYZ'], { pct: 1, window: 1, dir: 'sideways' }],
  [3, ['XYZ'], {}], [3, ['XYZ'], { mult: 'big' }], [4, ['XYZ'], { shares: 0 }], [5, ['AMD'], { pct: -1 }], [5, ['AMD'], { dir: 'x' }], [3, null, { mult: 2 }], [1, ["X'; drop table alarm_rules;--"], { level: 1, direction: 'above' }]];
let rejected = 0; for (const [t, s, p] of bad) { try { await rule(t, s, p); } catch (_) { rejected++; } }
{ const acc = []; for (const [i, [t, sy, p]] of bad.entries()) { try { await rule(t, sy, p); acc.push(i); } catch (_) {} } if (acc.length) console.error('accepted bad rules:', acc.join()); await db.exec('delete from alarm_rules'); }
ok(rejected === bad.length, `rule check: all ${bad.length} bad rules are rejected (wrong type / missing or bad numbers / lower-case or injected symbols / all-stocks on a non-horn)`);
const good = [[1, ['XYZ'], { level: 1.5, direction: 'below' }], [2, ['XYZ', 'ABC'], { pct: 0.5, window: 5, dir: 'either' }], [3, ['XYZ'], { mult: 2.5 }], [4, ['BRK.B'], { shares: 1000000 }], [5, null, {}], [5, ['NVDA'], { pct: 0.3, dir: 'up' }]];
let accepted = 0; for (const [t, s, p] of good) { try { await rule(t, s, p); accepted++; } catch (e) { console.error(e.message); } }
ok(accepted === good.length, 'rule check: valid rules of every type are accepted (BRK.B too)');
await reset();
await rule(1, ['XYZ'], { level: 10, direction: 'above' }, { user: U1 }); await rule(1, ['ABC'], { level: 10, direction: 'above' }, { user: U2 });
await q(`insert into alarm_events (rule_id, user_id, symbol, text) select id, user_id, symbols[1], 'hello' from alarm_rules`);
ok((await asUser('u1', `select symbols[1] as symbol from alarm_rules`)).rows.map(r => r.symbol).join() === 'XYZ' && (await asUser('u2', `select symbols[1] as symbol from alarm_rules`)).rows.map(r => r.symbol).join() === 'ABC', 'RLS: each user sees only their own rules');
ok((await asUser('u1', `select symbol from alarm_events`)).rows.map(r => r.symbol).join() === 'XYZ', 'RLS: each user sees only their own events');
ok((await asUser('anon', `select 1 from alarm_rules`)).error && (await asUser('anon', `select 1 from alarm_events`)).error, 'RLS: anon sees nothing (no access at all)');
ok((await asUser('u2', `insert into alarm_rules (user_id, type, symbols, params) values ('${U1}', 1, '{ZZZ}', '{"level":1,"direction":"above"}')`)).error, 'RLS: a user cannot create a rule for someone else');
ok(!(await asUser('u2', `insert into alarm_rules (type, symbols, params) values (1, '{ZZZ}', '{"level":1,"direction":"above"}')`)).error && (await q(`select user_id from alarm_rules where symbols = '{ZZZ}'`))[0].user_id === U2, 'RLS: a user creates their own rule (user_id filled in automatically)');
await asUser('u2', `update alarm_rules set active = false where symbols = '{XYZ}'`); await asUser('u2', `delete from alarm_rules where symbols = '{XYZ}'`);
ok((await q(`select active from alarm_rules where symbols = '{XYZ}'`))[0].active === true, 'RLS: a user can neither change nor delete another user\'s rule');
ok(!(await asUser('u1', `update alarm_rules set repeat = true, active = false where symbols = '{XYZ}'`)).error && (await q(`select repeat from alarm_rules where symbols = '{XYZ}'`))[0].repeat === true, 'a user can edit their own rule');
ok(!(await asUser('u1', `update alarm_events set seen_at = now() where symbol = 'XYZ'`)).error && (await q(`select seen_at from alarm_events where symbol = 'XYZ'`))[0].seen_at !== null, 'the page can set seen_at on its own events');
await asUser('u1', `update alarm_events set seen_at = now() where symbol = 'ABC'`);
ok((await q(`select seen_at from alarm_events where symbol = 'ABC'`))[0].seen_at === null, 'RLS: another user\'s event cannot be marked seen');
ok((await asUser('u1', `update alarm_events set text = 'changed' where symbol = 'XYZ'`)).error && (await asUser('u1', `update alarm_events set px = 1 where symbol = 'XYZ'`)).error, 'the page may only update seen_at (any other column: permission denied)');
ok((await asUser('u1', `insert into alarm_events (user_id, symbol, text) values ('${U1}', 'X', 'fake')`)).error && (await asUser('u1', `delete from alarm_events`)).error, 'the page cannot insert or delete events');
for (const fn of ['alarm_eval(timestamptz)', 'alarm_pin_sync()', 'alarm_needed_symbols()']) {
  ok((await asUser('anon', `select 1 from (select public.${fn.replace(/\(.*$/, '')}(${fn.includes('numeric') ? '1' : fn.includes('timestamptz') ? 'now()' : ''})) x`)).error && (await asUser('u1', `select public.${fn.replace(/\(.*$/, '')}(${fn.includes('numeric') ? '1' : fn.includes('timestamptz') ? 'now()' : ''})`)).error, `grants: ${fn} cannot be run by anon / signed-in users`);
}
ok(!(await asUser('service', `select public.alarm_eval(now())`)).error, 'grants: the service role (fast-scan) can run alarm_eval');
const pol = await q(`select tablename, count(*)::int c from pg_policies where tablename in ('alarm_rules', 'alarm_events') group by 1 order by 1`);
ok((await q(`select relrowsecurity v from pg_class where relname = 'alarm_rules'`))[0].v && (await q(`select relrowsecurity v from pg_class where relname = 'alarm_events'`))[0].v && pol.length === 2, 'RLS is on for both tables');
ok((await q(`select count(*)::int c from information_schema.columns where table_name = 'fast_ticks' and column_name = 'vol'`))[0].c === 1, 'fast_ticks has the new vol column');

console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
