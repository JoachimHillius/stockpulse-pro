// Scan indicators: migration 20261244 (NOT applied to the real database), in an in-memory Postgres (PGlite). Made-up data only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const file = n => fs.readFileSync(new URL('../../supabase/migrations/' + n, import.meta.url), 'utf8');
const migration = file('20261244_scan_indicators.sql');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
const U1 = '00000000-0000-0000-0000-000000000001', U2 = '00000000-0000-0000-0000-000000000002';
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth; create table auth.users (id uuid primary key);
  insert into auth.users values ('${U1}'), ('${U2}');
  create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
`);
await db.exec(migration);
await db.exec(`grant usage on schema public to anon, authenticated;`);
const as = async (u, sql) => { await db.exec(`select set_config('request.jwt.claim.sub', '${u || ''}', false); set role ${u ? 'authenticated' : 'anon'};`); return db.query(sql).catch(e => ({ error: e.message })); };
const reset = () => db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
const rows = async (u, sql) => { const r = await as(u, sql); await reset(); return r.error ? { error: r.error } : r.rows; };
ok(!/https?:\/\/|api_key|secret|apikey|Bearer/i.test(migration), 'the migration has no address, key or secret');
ok(/enable row level security/.test(migration) && /revoke all on public\.scan_indicators from public, anon/.test(migration), 'row level security is on; anon and public have nothing');

// I save my own readings
let r = await rows(U1, `insert into scan_indicators(symbol, d, supernova, supernova_color, supernova_at, psd, psd_color, psd_at, sse, sse_kind, sse_color, sse_at) values ('MYTK', '2026-12-09', 'B', 'purple', now(), 7.5, 'green', now(), 12.25, 'rotation', 'yellow', now()) returning user_id`);
ok(r.length === 1 && r[0].user_id === U1, 'I can save a row; the owner is filled in from my sign-in, not from the page');
r = await rows(U1, `select symbol, supernova, psd, sse, sse_kind, supernova_color, psd_color, sse_color from scan_indicators`);
ok(r.length === 1 && r[0].supernova === 'B' && +r[0].psd === 7.5 && +r[0].sse === 12.25 && r[0].sse_kind === 'rotation' && r[0].psd_color === 'green', 'I read my row back, one color per value, kind saved');
// another user cannot see or change mine
r = await rows(U2, `select * from scan_indicators`); ok(Array.isArray(r) && r.length === 0, 'another user sees none of my rows');
r = await rows(U2, `update scan_indicators set psd = 99 where symbol = 'MYTK' returning 1`); ok(Array.isArray(r) && r.length === 0, 'another user cannot change my row');
r = await rows(U2, `delete from scan_indicators where symbol = 'MYTK' returning 1`); ok(Array.isArray(r) && r.length === 0, 'another user cannot delete my row');
r = await rows(U2, `insert into scan_indicators(user_id, symbol, d, psd) values ('${U1}', 'FAKE', '2026-12-09', 1) returning 1`); ok(!!r.error, 'another user cannot write a row in MY name');
r = await rows(U1, `select psd from scan_indicators where symbol = 'MYTK'`); ok(r.length === 1 && +r[0].psd === 7.5, 'my row is untouched after all that');
// no public access
r = await rows(null, `select * from scan_indicators`); ok(!!r.error, 'the public (anon) cannot read the table');
r = await rows(null, `insert into scan_indicators(symbol, d, psd) values ('ANON', '2026-12-09', 1)`); ok(!!r.error, 'the public (anon) cannot write the table');
// the same ticker and day is one row; another day is another row
r = await rows(U1, `insert into scan_indicators(symbol, d, psd) values ('MYTK', '2026-12-09', 3)`); ok(!!r.error, 'one row per ticker and day: a second one is refused');
r = await rows(U1, `insert into scan_indicators(symbol, d, psd) values ('MYTK', '2026-12-08', 3) returning 1`); ok(r.length === 1, 'yesterday is its own row');
// bad values are refused
for (const [bad, sql] of [['grade E', `supernova = 'E'`], ['grade a (lowercase)', `supernova = 'a'`], ['colour pink', `psd_color = 'pink'`], ['kind other', `sse_kind = 'other'`]]) {
  r = await rows(U1, `update scan_indicators set ${sql} where symbol = 'MYTK' and d = '2026-12-09' returning 1`); ok(!!r.error, `${bad} is refused`);
}
r = await rows(U1, `insert into scan_indicators(symbol, d) values ('bad symbol!', '2026-12-09')`); ok(!!r.error, 'a ticker that is not a ticker is refused');
// clearing a value
r = await rows(U1, `update scan_indicators set psd = null, psd_color = null, psd_at = null where symbol = 'MYTK' and d = '2026-12-09' returning psd`); ok(r.length === 1 && r[0].psd === null, 'I can clear one value (the others stay)');
r = await rows(U1, `select supernova, sse from scan_indicators where symbol = 'MYTK' and d = '2026-12-09'`); ok(r[0].supernova === 'B' && +r[0].sse === 12.25, '...the other two are still there');
// deleting the user deletes their rows
await db.exec(`delete from auth.users where id = '${U1}'`); r = await db.query(`select count(*)::int n from scan_indicators`); ok(r.rows[0].n === 0, 'rows go when the account goes');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
