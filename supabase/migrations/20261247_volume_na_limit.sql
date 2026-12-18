-- "volume n/a" alerts. NOT applied to the real database until Joachim runs it.
-- Problem: in pre-market / after-hours, when today's volume is not known yet, the old checks used YESTERDAY's volume (TKLF 12/18: $1.45 -> $3.08, yesterday 4,811 shares, nothing sent).
-- New rule: volume unknown -> never yesterday's. The alert goes out if the session move is +20% / -20% or more and the price is $0.30+, and says "volume n/a".
-- ONE shared limit for fast-scan and check_spike_alerts: max 3 per stock per day, at least 30 minutes apart (volna_claim). Known volume: nothing changes ($1M / $250K rules stay).
-- fast-scan calls volna_claim; until this file is run it sends no "volume n/a" alert (fails closed).

create table if not exists public.volna_log (
  id bigint generated always as identity primary key,
  symbol text not null check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  d date not null,
  at timestamptz not null default now(),
  src text
);
create index if not exists volna_log_symbol_day on public.volna_log (symbol, d);
alter table public.volna_log enable row level security;
revoke all on public.volna_log from public, anon, authenticated;

-- one claim = one message. true only if fewer than 3 today and the last one is 30+ minutes old.
create or replace function public.volna_claim(p_symbol text, p_src text default 'fast')
returns boolean language plpgsql security definer set search_path = public as $fn$
declare v_d date := (now() at time zone 'America/New_York')::date;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then return false; end if;
  perform pg_advisory_xact_lock(hashtext('volna:' || p_symbol));   -- two jobs asking at the same moment: one after the other
  if (select count(*) from public.volna_log where symbol = p_symbol and d = v_d) >= 3 then return false; end if;
  if exists (select 1 from public.volna_log where symbol = p_symbol and d = v_d and at > now() - interval '30 minutes') then return false; end if;
  insert into public.volna_log (symbol, d, src) values (p_symbol, v_d, left(p_src, 20));
  return true;
end $fn$;

-- is today's extended-hours volume unknown? (extended hours, and no reading above zero for today)
create or replace function public.volna_unknown(p_symbol text, p_state text)
returns boolean language sql stable security definer set search_path = public as $fn$
  select coalesce(p_state, '') in ('PRE', 'POST', 'POSTPOST')
     and not exists (select 1 from public.vol_accum a where a.symbol = p_symbol and a.d = (now() at time zone 'America/New_York')::date and coalesce(a.today_vol, 0) > 0)
$fn$;

-- dollars traded today. Extended hours with no reading for today: a huge number, so the old volume checks pass; volna_pass then decides. (dollars_today itself is unchanged.)
create or replace function public.dollars_today_x(p_symbol text, p_state text, p_px numeric, p_vol numeric)
returns numeric language sql stable security definer set search_path = public as $fn$
  select case when public.volna_unknown(p_symbol, p_state) then 1e15
              when coalesce(p_state, '') in ('PRE', 'POST', 'POSTPOST')
                then p_px * (select a.today_vol from public.vol_accum a where a.symbol = p_symbol and a.d = (now() at time zone 'America/New_York')::date)
              else public.dollars_today(p_symbol, p_state, p_px, p_vol) end
$fn$;

-- known volume: true (the normal rules already decided). Unknown: needs a session move of 20%+ either way, price $0.30+, and the shared limit.
create or replace function public.volna_pass(p_symbol text, p_state text, p_px numeric, p_pct numeric, p_src text default 'spike')
returns boolean language plpgsql security definer set search_path = public as $fn$
begin
  if not public.volna_unknown(p_symbol, p_state) then return true; end if;
  if not (abs(coalesce(p_pct, 0)) >= 20 and coalesce(p_px, 0) >= 0.30) then return false; end if;
  return public.volna_claim(p_symbol, p_src);
end $fn$;

-- the line under a message: "Volume n/a" when unknown, otherwise the old line
create or replace function public.vol_line_x(p_symbol text, p_state text, p_vol numeric)
returns text language sql stable security definer set search_path = public as $fn$
  select case when public.volna_unknown(p_symbol, p_state) then '📊 Volume n/a' else public.vol_line(p_symbol, p_state, p_vol) end
$fn$;

revoke all on function public.volna_claim(text, text), public.volna_unknown(text, text), public.dollars_today_x(text, text, numeric, numeric),
  public.volna_pass(text, text, numeric, numeric, text), public.vol_line_x(text, text, numeric) from public, anon, authenticated;
grant execute on function public.volna_claim(text, text), public.volna_unknown(text, text), public.dollars_today_x(text, text, numeric, numeric),
  public.volna_pass(text, text, numeric, numeric, text), public.vol_line_x(text, text, numeric) to service_role;

-- check_spike_alerts: the live function is copied, four places are changed, and it is re-created. If any place is not found, NOTHING changes (an error stops it).
do $patch$
declare d text := pg_get_functiondef('public.check_spike_alerts'::regproc);
begin
  if position('public.dollars_today(' in d) = 0 or position('select count(*) into v_n from _new;' in d) = 0
     or position('select count(*) into v_j from _jump;' in d) = 0 or position('public.vol_line(' in d) = 0 then
    raise exception 'check_spike_alerts has changed: the patch was not applied';
  end if;
  d := replace(d, 'public.dollars_today(', 'public.dollars_today_x(');          -- 1) unknown volume passes the $250K / 20-day checks instead of using yesterday's
  d := replace(d, 'public.vol_line(', 'public.vol_line_x(');                     -- 2) "Volume n/a" under the message
  d := replace(d, 'select count(*) into v_n from _new;',                         -- 3) unknown volume: +20% / -20%, $0.30+, shared limit
    'delete from _new n where not public.volna_pass(n.symbol, n.market_state, n.px, n.pct, ''spike'');' || E'\n  select count(*) into v_n from _new;');
  d := replace(d, 'select count(*) into v_j from _jump;',                        -- 4) the same for the 5-minute jump
    'delete from _jump n where not public.volna_pass(n.symbol, n.market_state, n.px, n.pct, ''spike'');' || E'\n  select count(*) into v_j from _jump;');
  execute d;
end $patch$;
