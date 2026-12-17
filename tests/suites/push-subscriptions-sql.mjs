// STEP 14 phase 1: migration 20261241 (phone push subscriptions; NOT applied to the real database) in an in-memory Postgres (PGlite). Made-up data only.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261241_push_subscriptions.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222';
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role;
  create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${U1}'), ('${U2}');
  create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
  grant usage on schema public to anon, authenticated, service_role; grant usage on schema auth to authenticated, anon;`);
await db.exec(migration); await db.exec(migration);   // twice: safe to run again
ok(true, 'the migration runs, and runs again without error');
const as = async (who, sql, p = []) => { await db.exec(`set request.jwt.claim.sub = '${who === 'u1' ? U1 : who === 'u2' ? U2 : ''}'; set role ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'};`);
  try { return { rows: (await db.query(sql, p)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec(`reset role; set request.jwt.claim.sub = '';`); } };
const EP1 = 'https://push.example.test/a1', EP2 = 'https://push.example.test/b2', KEYS = JSON.stringify({ p256dh: 'p', auth: 'a' });

ok((await as('u1', `insert into push_subscriptions(endpoint, keys, label) values ('${EP1}', '${KEYS}', 'iPhone') returning user_id`)).rows?.[0]?.user_id === U1, 'a user adds a device and it is theirs');
ok(!!(await as('u2', `insert into push_subscriptions(user_id, endpoint, keys) values ('${U1}', 'https://push.example.test/x', '${KEYS}')`)).error, 'a user cannot add a device for someone else');
ok((await as('u2', 'select * from push_subscriptions')).rows.length === 0, 'another user cannot read it');
ok((await as('u1', 'select * from push_subscriptions')).rows.length === 1, 'the owner reads their own device');
await as('u2', `delete from push_subscriptions where endpoint = '${EP1}'`);
ok((await as('u1', 'select * from push_subscriptions')).rows.length === 1, 'another user cannot delete it');
ok(!!(await as('u1', `update push_subscriptions set label = 'x'`)).error, 'nobody can edit a row (only add and delete)');
ok(!!(await as('u1', `insert into push_subscriptions(endpoint, keys) values ('${EP1}', '${KEYS}')`)).error, 'the same address cannot be stored twice');
ok(!!(await as('u1', `insert into push_subscriptions(endpoint, keys) values ('http://not-secure.test/z', '${KEYS}')`)).error, 'an address that is not https is refused');
ok(!!(await as('u1', `insert into push_subscriptions(endpoint, keys) values ('https://push.example.test/k', '{"p256dh":"x"}')`)).error, 'keys must have both parts');
ok(!!(await as('anon', 'select * from push_subscriptions')).error, 'the public key cannot read the table');
ok(!!(await as('anon', `select push_register('${EP2}', '${KEYS}')`)).error && !!(await as('anon', `select push_release('${EP1}')`)).error, 'the public key cannot call register or release');

// the same phone, another account
ok(!!(await as('u2', `select push_register('${EP1}', '${KEYS}', 'iPhone')`)).rows, 'a second account ticks the box on the same phone');
ok((await as('u1', 'select * from push_subscriptions')).rows.length === 0, 'the first account no longer gets alarms on that phone');
ok((await as('u2', 'select user_id from push_subscriptions')).rows.map(r => r.user_id).join() === U2, 'the phone now belongs to the second account');
ok((await as('u2', `select push_register('${EP1}', '${KEYS}', 'iPhone')`)).rows && (await as('u2', 'select * from push_subscriptions')).rows.length === 1, 'ticking again does not make a second row');
// release: an account that finds the phone on someone else's row drops it
await as('u1', `select push_release('${EP1}')`);
ok((await as('u2', 'select * from push_subscriptions')).rows.length === 0, 'release removes the row whoever owned it');
// deleting a user removes their devices
await as('u1', `select push_register('${EP2}', '${KEYS}')`); await db.exec(`delete from auth.users where id = '${U1}'`);
ok((await db.query('select count(*)::int n from push_subscriptions')).rows[0].n === 0, 'deleting an account removes its devices');
process.exit(fails ? 1 : 0);
