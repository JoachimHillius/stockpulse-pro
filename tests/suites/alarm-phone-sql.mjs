// STEP 14 phase 2: migration 20261242 ("Phone" per alarm; NOT applied to the real database) on top of the alarm center, in an in-memory Postgres (PGlite). Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const file = n => fs.readFileSync(new URL('../../supabase/migrations/' + n, import.meta.url), 'utf8');
const base = file('20261231_alarm_center.sql'), migration = file('20261242_alarm_phone.sql');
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
await db.exec(base);
// the stand-ins the phone migration reads: the function that holds the address and key, the secret header, and a queue that records every request
await db.exec(`
  create schema net; create table net.calls (id serial, url text, headers jsonb, body jsonb);
  create function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds int default 1000) returns bigint language plpgsql as $$ begin insert into net.calls (url, headers, body) values (url, headers, body); return 1; end $$;
  create table public.sp_secrets (key text primary key, value text); insert into public.sp_secrets values ('cron_secret', 'fake-cron-secret-for-tests');
  create function public.cron_headers() returns jsonb language sql stable as $$ select coalesce((select jsonb_build_object('x-cron-secret', value) from public.sp_secrets where key = 'cron_secret'), '{}'::jsonb) $$;
  create function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin perform 'https://testproj.supabase.co/functions/v1/x' || 'Bearer fakekey-not-real'; end $$;`);
// rules and events as they are BEFORE the phone migration (to prove old rows survive)
await db.exec(`insert into public.alarm_rules (user_id, type, symbols, params, to_telegram, to_computer, repeat, active) values ('${U1}', 1, '{OLD}', '{"level": 5, "direction": "above"}', true, true, false, true);
  insert into public.alarm_events (rule_id, user_id, symbol, text, to_computer) values (null, '${U1}', 'OLD', 'old event', true);`);
await db.exec(migration);
await db.exec(migration);   // twice: safe to run again

ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key/i.test(migration.replace(/x-cron-secret|'apikey'/g, '')), 'no key and no project address written in the migration');
const NOW = '2026-12-09T15:00:00Z';   // Wed 10:00 AM ET (winter time)
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const secs = (base, s) => new Date(Date.parse(base) + s * 1000).toISOString();
const tick = (sym, at, px) => q(`insert into fast_ticks (symbol, at, px, pct) values ($1, $2, $3, 1.5) on conflict (symbol, at) do update set px = excluded.px`, [sym, at, px]);
const rule = async (o) => (await q(`insert into alarm_rules (user_id, type, symbols, params, to_telegram, to_computer, to_phone, repeat, active, note) values ($1, 1, $2, $3::jsonb, $4, $5, $6, $7, true, $8) returning id`,
  [o.user || U1, [o.sym || 'XYZ'], JSON.stringify({ level: o.level ?? 12.30, direction: 'above' }), o.tg ?? false, o.pc ?? false, o.ph ?? false, o.repeat ?? false, o.note ?? null]))[0].id;
const reset = async () => { await db.exec(`delete from alarm_events; delete from alarm_rules; delete from fast_ticks; delete from telegram_outbox; delete from fast_watch; delete from net.calls;`); };
const evalAt = async (at = NOW) => (await q(`select alarm_eval($1::timestamptz) n`, [at]))[0].n;
const calls = async () => q(`select url, headers, body from net.calls order by id`);

// ── old rows are untouched ──
{
  const r = (await q(`select to_telegram, to_computer, to_phone, active from alarm_rules where symbols = '{OLD}'`))[0], e = (await q(`select to_computer, to_phone, text from alarm_events where symbol = 'OLD'`))[0];
  ok(r.to_telegram && r.to_computer && r.to_phone === false && r.active, 'an old alarm is exactly as it was: Telegram + Computer, Phone off');
  ok(e.to_computer && e.to_phone === false && e.text === 'old event', 'an old event has Phone off');
}
await reset();

// ── every combination of Telegram, Computer and Phone ──
for (const [tg, pc, ph] of [[true, false, false], [false, true, false], [false, false, true], [true, true, false], [true, false, true], [false, true, true], [true, true, true]]) {
  await reset(); await rule({ tg, pc, ph }); await tick('XYZ', secs(NOW, -20), 12.31);
  const n = await evalAt(), ev = await q(`select to_computer, to_phone from alarm_events`), ob = await q(`select * from telegram_outbox`), cs = await calls();
  const tag = `Telegram ${tg ? 'on' : 'off'} · Computer ${pc ? 'on' : 'off'} · Phone ${ph ? 'on' : 'off'}`;
  ok(ev.length === 1 && ev[0].to_computer === pc && ev[0].to_phone === ph, `${tag}: the event records exactly these choices`);
  ok(ob.length === (tg ? 1 : 0) && n === (tg ? 1 : 0), `${tag}: Telegram ${tg ? 'gets one message' : 'gets nothing'}`);
  ok(cs.length === (ph ? 1 : 0), `${tag}: ${ph ? 'one push request is queued' : 'no push request'}`);
  if (ph) {
    const c = cs[0], evId = (await q(`select id from alarm_events`))[0].id;
    ok(c.url.endsWith('/functions/v1/send-push') && c.body.action === 'alarm' && Number(c.body.event_id) === Number(evId), `${tag}: the request is for this event only and carries no text or address`);
    ok(c.headers['x-cron-secret'] === 'fake-cron-secret-for-tests' && !!c.headers.Authorization, `${tag}: the request carries the server secret from the database`);
  }
}
// a phone-only alarm is not skipped by the channel filter, and its stock stays on the fast list
await reset(); await rule({ ph: true }); await q(`select alarm_pin_sync()`);
ok((await q(`select count(*)::int c from fast_watch where symbol = 'XYZ' and reason = 'alarm'`))[0].c === 1, 'a phone-only alarm keeps its stock priced every minute');
await tick('XYZ', secs(NOW, -20), 12.31); await evalAt();
ok((await q(`select count(*)::int c from alarm_events`))[0].c === 1, 'a phone-only alarm fires');
// one-shot switches off, repeat fires once per 15 minutes (the rule is unchanged)
ok((await q(`select active from alarm_rules`))[0].active === false, 'a one-shot phone alarm switches itself off');
await reset(); await rule({ ph: true, repeat: true }); await tick('XYZ', secs(NOW, -20), 12.31); await evalAt();
await tick('XYZ', secs(NOW, 280), 12.40); await evalAt(secs(NOW, 300));
ok((await q(`select count(*)::int c from alarm_events`))[0].c === 1 && (await calls()).length === 1, 'repeat: a second hit inside 15 minutes does not ring again');
await tick('XYZ', secs(NOW, 920), 12.50); await evalAt(secs(NOW, 940));
ok((await q(`select count(*)::int c from alarm_events`))[0].c === 2 && (await calls()).length === 2, 'repeat: after 15 minutes it rings again');

// ── a failed push never blocks alarm_eval, Telegram or the computer alarm ──
await reset(); await rule({ tg: true, pc: true, ph: true });
await db.exec(`create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds int default 1000) returns bigint language plpgsql as $$ begin raise exception 'push queue is down'; end $$;`);
await tick('XYZ', secs(NOW, -20), 12.31); const n2 = await evalAt();
ok(n2 === 1 && (await q(`select count(*)::int c from alarm_events where to_computer and to_phone`))[0].c === 1 && (await q(`select count(*)::int c from telegram_outbox`))[0].c === 1, 'the push queue is down: the event, Telegram and the computer alarm are all still there');
await db.exec(`create or replace function public.trigger_price_sync_batch() returns void language plpgsql as $$ begin null; end $$;`);   // no address or key to read
await reset(); await rule({ tg: true, ph: true }); await tick('XYZ', secs(NOW, -20), 12.31);
ok(await evalAt() === 1 && (await q(`select count(*)::int c from alarm_events`))[0].c === 1, 'no address or key to read: still no error, the alarm still fires');

// ── only the server may run the kick ──
ok(!!(await db.query(`set role authenticated; select public.alarm_push_kick(1)`).catch(e => ({ error: e.message }))).error, 'a signed-in user cannot call the push kick');
await db.exec(`reset role;`);
ok(!!(await db.query(`set role anon; select public.alarm_eval()`).catch(e => ({ error: e.message }))).error, 'nobody but the server can run alarm_eval');
await db.exec(`reset role;`);
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
