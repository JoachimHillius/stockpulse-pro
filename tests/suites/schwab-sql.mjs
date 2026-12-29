// STEP 326: migration 20261259 (NOT applied to the real database) in an in-memory Postgres (PGlite): the token tables are closed to anon and authenticated, the monitor remembers the source, the cron job exists.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261259_schwab_connect.sql', import.meta.url), 'utf8');
const feed = fs.readFileSync(new URL('../../supabase/migrations/20261243_volume_feed.sql', import.meta.url), 'utf8');
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_/i.test(migration), 'the migration holds no address, key, client secret or token');
ok(!/\b(order|orders|trade)\b/i.test(migration.replace(/--.*$/gm, '')), 'the migration has nothing about orders');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create schema cron; create table cron.job (jobid serial, jobname text primary key, schedule text, command text);
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ insert into cron.job (jobname, schedule, command) values (a, b, c) on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning 1::bigint $f$;
  create function cron.unschedule(j int) returns boolean language sql as $f$ delete from cron.job where jobid = j returning true $f$;
`);
await db.exec(feed.slice(feed.lastIndexOf('-- 3)'), feed.lastIndexOf('-- 4)')));   // the monitor as it is today
await db.exec(migration);
await db.exec(migration);   // safe to run again
ok(true, 'the migration runs, and runs again');
const q = async (role, sql) => { try { await db.exec(`set role ${role}`); const r = await db.query(sql); await db.exec('reset role'); return { rows: r.rows }; } catch (e) { await db.exec('reset role'); return { err: String(e.message) }; } };
// closed tables
for (const t of ['schwab_tokens', 'schwab_oauth_state']) {
  const rls = (await db.query(`select relrowsecurity r from pg_class where oid = 'public.${t}'::regclass`)).rows[0].r;
  ok(rls === true, `${t}: row security is on`);
  for (const role of ['anon', 'authenticated']) {
    const s = await q(role, `select * from public.${t}`), i = await q(role, t === 'schwab_tokens' ? `insert into public.${t} (id) values (1)` : `insert into public.${t} (state) values ('x')`), u = await q(role, `update public.${t} set created_at = now()`.replace('created_at', t === 'schwab_tokens' ? 'updated_at' : 'created_at')), d = await q(role, `delete from public.${t}`);
    ok(/permission denied/.test(s.err || '') && /permission denied/.test(i.err || '') && /permission denied/.test(u.err || '') && /permission denied/.test(d.err || ''), `${t}: ${role} cannot read, insert, change or delete (${(s.err || 'READ').slice(0, 40)})`);
  }
}
const ins = await q('service_role', `insert into public.schwab_tokens (id, access_token, refresh_token) values (1, 'a', 'r') returning id`);
ok(ins.rows?.length === 1, 'the server (service role) can write the token row');
ok((await q('service_role', `select access_token from public.schwab_tokens`)).rows?.[0]?.access_token === 'a', 'and read it');
ok(/check/i.test((await q('service_role', `insert into public.schwab_tokens (id) values (2)`)).err || ''), 'only ONE row is possible (id = 1)');
ok(/check/i.test((await q('service_role', `update public.schwab_tokens set reminder_kind = 'whenever'`)).err || ''), 'reminder_kind only takes soon / expired');
ok(!!(await q('service_role', `insert into public.schwab_oauth_state (state) values ('s1') returning state`)).rows?.length, 'the server can write a state value');
// no grants at all for the browser roles
const priv = (await db.query(`select has_table_privilege('anon','public.schwab_tokens','select') a, has_table_privilege('authenticated','public.schwab_tokens','select') b, has_table_privilege('authenticated','public.schwab_oauth_state','select') c`)).rows[0];
ok(!priv.a && !priv.b && !priv.c, 'has_table_privilege says no for anon and authenticated');
// the monitor
ok((await q('service_role', `select public.vol_feed_note(5, 0, null, 800, 'schwab') v`)).rows?.[0]?.v === null, 'vol_feed_note accepts the source');
const st = (await q('authenticated', `select * from public.vol_feed_state()`)).rows?.[0];
ok(st && st.source === 'schwab' && st.down === false, 'vol_feed_state shows which source answered (schwab)');
await q('service_role', `select public.vol_feed_note(1, 0, null, 500, 'nasdaq')`);
ok((await q('authenticated', `select source from public.vol_feed_state()`)).rows?.[0]?.source === 'nasdaq', 'and switches to nasdaq when Nasdaq answers');
await q('service_role', `select public.vol_feed_note(0, 5, 'timeout', null, null)`);
const kept = { rows: (await db.query(`select source from public.vol_feed_status`)).rows };
ok(kept.rows?.[0]?.source === 'nasdaq', `a failed pass keeps the last known source (${JSON.stringify(kept)})`);
ok(/permission denied/.test((await q('anon', `select public.vol_feed_note(1, 0, null, 1, 'x')`)).err || '') && /permission denied/.test((await q('authenticated', `select public.vol_feed_note(1, 0, null, 1, 'x')`)).err || ''), 'only the server can report to the monitor');
// the old four-argument form is gone (no two versions side by side)
ok((await db.query(`select count(*)::int n from pg_proc where proname = 'vol_feed_note'`)).rows[0].n === 1, 'one vol_feed_note only');
// cron
const job = (await db.query(`select schedule, command from cron.job where jobname = 'schwab-refresh'`)).rows;
ok(job.length === 1 && job[0].schedule === '*/20 * * * *' && /schwab_refresh_kick/.test(job[0].command), 'cron: schwab-refresh every 20 minutes (one job, even after running twice)');
ok(/permission denied/.test((await q('anon', `select public.schwab_refresh_kick()`)).err || '') && /permission denied/.test((await q('authenticated', `select public.schwab_refresh_kick()`)).err || ''), 'nobody but the server can start the refresh');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
