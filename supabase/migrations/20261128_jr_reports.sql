-- STEP 102 (SOURCE COPY — already applied to the live database; do not run).
-- Journal → Audit → 📁 Reports: saved weekly and monthly report snapshots, one per period.
create table if not exists public.jr_reports (
  id bigserial primary key, user_id uuid not null default sp_owner(), kind text not null check (kind in ('week', 'month')),
  period_start date not null, period_end date not null, title text, data jsonb not null default '{}'::jsonb, notes text,
  created_at timestamptz default now(), updated_at timestamptz default now(), unique (user_id, kind, period_start));
alter table public.jr_reports enable row level security;
create policy own_rows on public.jr_reports for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.jr_reports to authenticated;
grant usage on sequence public.jr_reports_id_seq to authenticated;
