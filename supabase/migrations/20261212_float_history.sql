-- ALREADY APPLIED — do not run again. (STEP 156: run in the Supabase SQL Editor.)
-- symbol_float keeps only the latest values; this keeps one row per change. Market data, not per user.

create table if not exists public.symbol_float_hist (
  symbol text not null,
  float_shares numeric,
  shares_out numeric,
  seen_at timestamptz not null default clock_timestamp(),
  checked_at timestamptz,            -- when float-sync looked at this change for an alert; each change is checked once
  primary key (symbol, seen_at)
);
create index if not exists symbol_float_hist_unchecked on public.symbol_float_hist (seen_at) where checked_at is null;

-- signed-in users read (the stock pop-up); only the service role writes
alter table public.symbol_float_hist enable row level security;
revoke all on public.symbol_float_hist from anon, authenticated;
grant select on public.symbol_float_hist to authenticated;
grant all on public.symbol_float_hist to service_role;
drop policy if exists symbol_float_hist_read on public.symbol_float_hist;
create policy symbol_float_hist_read on public.symbol_float_hist for select to authenticated using (true);

-- a row is written only when a value differs from the last saved one; an empty new value keeps the last known one
create or replace function public.symbol_float_remember() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare
  last public.symbol_float_hist%rowtype;
  new_float numeric;
  new_out numeric;
begin
  select * into last from symbol_float_hist where symbol = new.symbol order by seen_at desc limit 1;
  new_float := coalesce(new.float_shares, last.float_shares);
  new_out := coalesce(new.shares_out, last.shares_out);
  if (new_float is not null or new_out is not null)
     and (new_float is distinct from last.float_shares or new_out is distinct from last.shares_out) then
    insert into symbol_float_hist (symbol, float_shares, shares_out) values (new.symbol, new_float, new_out)
    on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function public.symbol_float_remember() from public, anon, authenticated;

drop trigger if exists symbol_float_history on public.symbol_float;
create trigger symbol_float_history after insert or update of float_shares, shares_out on public.symbol_float
  for each row execute function public.symbol_float_remember();

-- starting point: today's values, marked as checked (nothing to compare them with)
insert into public.symbol_float_hist (symbol, float_shares, shares_out, checked_at)
select symbol, float_shares, shares_out, now() from public.symbol_float f
where (float_shares is not null or shares_out is not null)
  and not exists (select 1 from public.symbol_float_hist h where h.symbol = f.symbol);
