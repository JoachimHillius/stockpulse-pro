-- Scan indicators: three outside readings (Supernova grade A-D, PSD, SSE) that Joachim or his assistant TYPE in by hand. Nothing is fetched from any site.
-- One row per user, ticker and New York day. Shown next to Score in the Scan window and on Journal > Watchlist; no Score, sort, alert or alarm reads them.
-- Row level security: each user sees and changes only their own rows. No access for anon or the public.

create table if not exists public.scan_indicators (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  d date not null,
  supernova text check (supernova in ('A', 'B', 'C', 'D')),
  supernova_color text check (supernova_color in ('purple', 'green', 'yellow', 'none')),
  supernova_at timestamptz,
  psd numeric,
  psd_color text check (psd_color in ('purple', 'green', 'yellow', 'none')),
  psd_at timestamptz,
  sse numeric,
  sse_kind text check (sse_kind in ('rotation', 'score')),
  sse_color text check (sse_color in ('purple', 'green', 'yellow', 'none')),
  sse_at timestamptz,
  primary key (user_id, symbol, d)
);

alter table public.scan_indicators enable row level security;
revoke all on public.scan_indicators from public, anon;
grant select, insert, update, delete on public.scan_indicators to authenticated;

drop policy if exists scan_indicators_own on public.scan_indicators;
create policy scan_indicators_own on public.scan_indicators for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
