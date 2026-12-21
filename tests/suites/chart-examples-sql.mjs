// STEP 274: migration 20261238 (Examples / Charts library) run in an in-memory Postgres (PGlite) with stand-ins for Supabase's auth and storage. Made-up users only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261238_chart_examples.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key/i.test(migration), 'no key and no project address written in the migration');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log(results.join('\n')); console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
const ALICE = '11111111-1111-1111-1111-111111111111', BOB = '22222222-2222-2222-2222-222222222222';
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth; create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role;
  create schema storage;
  create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid default auth.uid());
  create function storage.foldername(name text) returns text[] language plpgsql as $$ declare _parts text[]; begin select string_to_array(name, '/') into _parts; return _parts[1:array_length(_parts, 1) - 1]; end $$;
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role; grant select, insert, update, delete on storage.objects to authenticated, service_role; grant select on storage.buckets to authenticated;
  grant usage on schema public to anon, authenticated, service_role;
  insert into auth.users values ('${ALICE}'), ('${BOB}');`);
await db.exec(migration);
await db.exec(migration);   // twice: nothing breaks

const as = async (uid, fn) => { await db.exec(uid ? `set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false)` : `set role anon; select set_config('request.jwt.claim.sub', '', false)`); try { return await fn(); } finally { await db.exec('reset role'); } };
const fail = async sql => { try { await db.exec(sql); return false; } catch (e) { return String(e.message); } };

// the bucket
const b = (await db.query(`select * from storage.buckets where id = 'chart-examples'`)).rows[0];
ok(b && b.public === false && Number(b.file_size_limit) === 10485760 && b.allowed_mime_types.join() === 'image/png,image/jpeg,image/webp', 'the bucket is private, 10 MB per file, PNG / JPG / WebP only');
ok((await db.query(`select count(*) n from pg_policies where tablename = 'objects' and policyname like 'chart_examples_%'`)).rows[0].n == 4, 'four storage policies: select, insert, update, delete');
ok((await db.query(`select count(*) n from pg_policies where tablename = 'chart_examples'`)).rows[0].n == 4, 'four table policies');

// Alice adds two pictures
await as(ALICE, async () => {
  await db.exec(`insert into public.chart_examples (title, notes, tags, file_path, width, height) values ('Gap and go', 'first candle', array['gap','day1'], '${ALICE}/a1.png', 1200, 800), ('Fade', '', '{}', '${ALICE}/a2.webp', 900, 600)`);
  await db.exec(`insert into storage.objects (bucket_id, name) values ('chart-examples', '${ALICE}/a1.png'), ('chart-examples', '${ALICE}/a2.webp')`);
});
const aliceRows = await as(ALICE, async () => (await db.query(`select title, user_id from public.chart_examples order by title`)).rows);
ok(aliceRows.length === 2 && aliceRows.every(r => r.user_id === ALICE), 'the user id is filled in by the database (auth.uid()), and Alice sees her 2 pictures');
ok(await as(ALICE, async () => (await db.query(`select count(*) n from storage.objects`)).rows[0].n) == 2, 'Alice sees her 2 files in the bucket');
// Bob sees nothing and cannot touch Alice's things
const idA = (await db.query(`select id from public.chart_examples where title = 'Fade'`)).rows[0].id;
await as(BOB, async () => {
  ok((await db.query(`select count(*) n from public.chart_examples`)).rows[0].n == 0, "another user sees none of Alice's pictures");
  ok((await db.query(`select count(*) n from storage.objects`)).rows[0].n == 0, "another user sees none of Alice's files");
  ok((await db.query(`update public.chart_examples set title = 'hacked' where id = $1 returning id`, [idA])).rows.length === 0, "another user cannot change Alice's row");
  ok((await db.query(`delete from public.chart_examples where id = $1 returning id`, [idA])).rows.length === 0, "another user cannot delete Alice's row");
  ok((await db.query(`delete from storage.objects where name = '${ALICE}/a1.png' returning id`)).rows.length === 0, "another user cannot delete Alice's file");
  ok(/row-level security/.test(await fail(`insert into public.chart_examples (user_id, title, file_path) values ('${ALICE}', 'sneaky', '${ALICE}/x.png')`)), "another user cannot add a row in Alice's name");
  ok(/row-level security/.test(await fail(`insert into public.chart_examples (title, file_path) values ('sneaky', '${ALICE}/x.png')`)), "another user cannot point a row at a file in Alice's folder");
  ok(/row-level security/.test(await fail(`insert into storage.objects (bucket_id, name) values ('chart-examples', '${ALICE}/evil.png')`)), "another user cannot upload into Alice's folder");
  ok(/row-level security/.test(await fail(`insert into storage.objects (bucket_id, name) values ('chart-examples', 'loose.png')`)), 'a file with no user folder is refused');
  await db.exec(`insert into public.chart_examples (title, file_path) values ('Bob chart', '${BOB}/b1.png')`);
  await db.exec(`insert into storage.objects (bucket_id, name) values ('chart-examples', '${BOB}/b1.png')`);
  ok((await db.query(`select count(*) n from public.chart_examples`)).rows[0].n == 1, 'Bob sees only his own 1 picture');
});
ok(await as(ALICE, async () => (await db.query(`select count(*) n from public.chart_examples`)).rows[0].n) == 2, "and Alice still sees only her 2 (Bob's is not there)");
// a row cannot be moved to another folder or another owner
await as(ALICE, async () => {
  ok(/row-level security/.test(await fail(`update public.chart_examples set file_path = '${BOB}/b1.png' where title = 'Fade'`)), "Alice cannot point her row at Bob's file");
  ok(/row-level security/.test(await fail(`update public.chart_examples set user_id = '${BOB}' where title = 'Fade'`)), 'Alice cannot hand a row to someone else');
  ok(/row-level security/.test(await fail(`insert into public.chart_examples (title, file_path) values ('t', '${ALICE}/../${BOB}/b1.png')`)) || /violates/.test(await fail(`insert into public.chart_examples (title, file_path) values ('t', '${ALICE}/../${BOB}/b1.png')`)), 'a path with ../ is refused');
  await db.exec(`update public.chart_examples set title = 'Fade (edited)', notes = 'n', tags = array['a'] where title = 'Fade'`);
  ok((await db.query(`select count(*) n from public.chart_examples where title = 'Fade (edited)'`)).rows[0].n == 1, 'Alice can edit title, notes and tags of her own row');
  ok(/check/.test(await fail(`update public.chart_examples set title = '${'x'.repeat(201)}' where title = 'Gap and go'`)), 'a title over 200 characters is refused');
  ok(/check/.test(await fail(`update public.chart_examples set tags = (select array_agg(i::text) from generate_series(1, 21) i) where title = 'Gap and go'`)), 'more than 20 tags are refused');
  await db.exec(`delete from public.chart_examples where title = 'Fade (edited)'; delete from storage.objects where name = '${ALICE}/a2.webp'`);
  ok((await db.query(`select count(*) n from public.chart_examples`)).rows[0].n == 1, 'Alice can delete her own row and file');
});
// signed out
const anonErr = await as(null, async () => await fail(`select * from public.chart_examples`));
ok(/permission denied/.test(anonErr), 'signed out: no access at all to the table');
ok(/permission denied|row-level/.test(await as(null, async () => await fail(`insert into storage.objects (bucket_id, name) values ('chart-examples', 'x/y.png')`))), 'signed out: cannot upload');
ok((await db.query(`select has_table_privilege('anon', 'public.chart_examples', 'select') a, has_table_privilege('public', 'public.chart_examples', 'select') b`)).rows[0].a === false, 'no table privilege for anon');
// removing a user removes their pictures' rows
await db.exec(`delete from auth.users where id = '${BOB}'`);
ok((await db.query(`select count(*) n from public.chart_examples where user_id = '${BOB}'`)).rows[0].n == 0, 'deleting a user deletes their rows');

// STEP 295: migration 20261251 (PDFs) — only the bucket's two limits change
const pdfMig = fs.readFileSync(new URL('../../supabase/migrations/20261251_chart_library_pdf.sql', import.meta.url), 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase|secret|password|sb_|api_?key/i.test(pdfMig), 'PDF migration: no key and no project address');
const snap = async () => JSON.stringify({ pol: (await db.query(`select policyname, cmd, qual, with_check from pg_policies order by schemaname, tablename, policyname`)).rows, cols: (await db.query(`select column_name, data_type from information_schema.columns where table_name = 'chart_examples' order by 1`)).rows, rls: (await db.query(`select relrowsecurity from pg_class where relname = 'chart_examples'`)).rows });
const beforePdf = await snap();
await db.exec(pdfMig); await db.exec(pdfMig);   // twice: nothing breaks
const b2 = (await db.query(`select * from storage.buckets where id = 'chart-examples'`)).rows[0];
ok(b2.public === false, 'PDF migration: the bucket stays private');
ok(b2.file_size_limit == 20971520 && b2.allowed_mime_types.join() === 'image/png,image/jpeg,image/webp,application/pdf', `PDF migration: PDFs allowed, 20 MB (${b2.allowed_mime_types}, ${b2.file_size_limit})`);
ok(await snap() === beforePdf, 'PDF migration: no policy, table column or row security changed');
ok(!/create policy|drop policy|alter table|create table/i.test(pdfMig.replace(/--.*$/gm, '')), 'PDF migration: it is one update on the bucket, nothing else');

console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
