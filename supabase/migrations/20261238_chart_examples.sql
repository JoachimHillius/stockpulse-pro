-- "Examples / Charts" library: your own chart pictures, kept inside the app.
-- NOT applied by Claude: reviewed first, then run in the SQL Editor.
--
--  * Storage bucket "chart-examples": PRIVATE (no public address ever), PNG / JPG / WebP only, 10 MB per file.
--    Files live under <your user id>/<file name>. The page shows them through short-lived signed addresses.
--  * public.chart_examples: one row per picture (title, notes, tags, where the file is, its size).
--  * Row security: every signed-in user sees and changes ONLY their own rows and their own folder in the bucket. Nobody else, and nobody signed out.

create table if not exists public.chart_examples (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null default '' check (char_length(title) <= 200),
  notes text not null default '' check (char_length(notes) <= 5000),
  tags text[] not null default '{}' check (cardinality(tags) <= 20),
  file_path text not null check (char_length(file_path) <= 300),
  width integer check (width is null or width > 0),
  height integer check (height is null or height > 0),
  created_at timestamptz not null default now()
);
create index if not exists chart_examples_user_idx on public.chart_examples (user_id, created_at desc);

alter table public.chart_examples enable row level security;
revoke all on public.chart_examples from public, anon;
grant select, insert, update, delete on public.chart_examples to authenticated;
grant all on public.chart_examples to service_role;
drop policy if exists own_select on public.chart_examples;
drop policy if exists own_insert on public.chart_examples;
drop policy if exists own_update on public.chart_examples;
drop policy if exists own_delete on public.chart_examples;
create policy own_select on public.chart_examples for select to authenticated using (user_id = auth.uid());
-- a new row must be yours AND point at a file inside your own folder
create policy own_insert on public.chart_examples for insert to authenticated
  with check (user_id = auth.uid() and file_path like auth.uid()::text || '/%' and file_path not like '%/../%');
create policy own_update on public.chart_examples for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and file_path like auth.uid()::text || '/%' and file_path not like '%/../%');
create policy own_delete on public.chart_examples for delete to authenticated using (user_id = auth.uid());

-- the private bucket
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chart-examples', 'chart-examples', false, 10485760, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = 10485760, allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp'];

-- the bucket's rules: only the first folder of the path decides, and it must be your user id
drop policy if exists chart_examples_select on storage.objects;
drop policy if exists chart_examples_insert on storage.objects;
drop policy if exists chart_examples_update on storage.objects;
drop policy if exists chart_examples_delete on storage.objects;
create policy chart_examples_select on storage.objects for select to authenticated
  using (bucket_id = 'chart-examples' and (storage.foldername(name))[1] = auth.uid()::text);
create policy chart_examples_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'chart-examples' and (storage.foldername(name))[1] = auth.uid()::text);
create policy chart_examples_update on storage.objects for update to authenticated
  using (bucket_id = 'chart-examples' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'chart-examples' and (storage.foldername(name))[1] = auth.uid()::text);
create policy chart_examples_delete on storage.objects for delete to authenticated
  using (bucket_id = 'chart-examples' and (storage.foldername(name))[1] = auth.uid()::text);
