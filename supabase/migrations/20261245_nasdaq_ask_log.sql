-- Call discipline for the pre-market / after-hours volume source (Nasdaq). Every fast-scan run is a new process, so what it asked and when is kept here:
--  one row per stock and session ('nasdaq:pre' / 'nasdaq:post'): when it was last asked (the same stock is not asked again within 10 minutes),
--  one row symbol '*' kind 'nasdaq:feed': when the last call went out and how many calls failed in a row (3 = down: one test call every 30 minutes).
-- A second source later gets its own kinds ('<name>:feed', '<name>:pre', ...). Only the server function reads or writes it: no access for anyone else.
-- Until this table exists fast-scan makes NO Nasdaq calls at all (it fails closed).

create table if not exists public.nasdaq_ask_log (
  symbol text not null,
  kind text not null,
  asked_at timestamptz not null default now(),
  fails int not null default 0,
  primary key (symbol, kind)
);

alter table public.nasdaq_ask_log enable row level security;
revoke all on public.nasdaq_ask_log from public, anon, authenticated;
