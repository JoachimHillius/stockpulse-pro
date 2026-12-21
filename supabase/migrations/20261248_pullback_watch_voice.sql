-- PULLBACK & HOLD WATCH + VOLUME-SURGE VOICE + 90 days of price/volume snapshots (STEP 287).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. Apply this BEFORE deploying the new fast-scan.
-- Every number below lives in ONE row, public.pb_settings. Change one with a single update, for example:
--    update public.pb_settings set surge_shares = 1500000, range_pct = 10;
-- No market data is fetched here: the rules read the prices fast-scan already stores and the volume snapshots.

-- 1) snapshots: price and % against the previous close, written together with the volume; kept 90 days.
--    ext_at = when the pre-market / after-hours source last answered: a number carried forward through an outage is not a fresh one.
--    "symbol + day + time" reads are already served by the primary key (symbol, d, at) of vol_accum_hist. The one new index is for
--    "everything from the last few minutes", which the surge rule asks every minute.
alter table public.vol_accum add column if not exists px numeric, add column if not exists pct numeric, add column if not exists ext_at timestamptz;
alter table public.vol_accum_hist add column if not exists px numeric, add column if not exists pct numeric, add column if not exists ext_at timestamptz;

create index if not exists vol_accum_hist_day_at on public.vol_accum_hist (d, at);

create or replace function public.vol_accum_log() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.today_vol is distinct from old.today_vol or new.d is distinct from old.d or new.px is distinct from old.px then
    insert into vol_accum_hist(symbol, d, at, today_vol, pre_vol, reg_vol, post_vol, px, pct, ext_at)
    values (new.symbol, new.d, coalesce(new.updated_at, now()), new.today_vol, new.pre_vol, new.reg_vol, new.post_vol, new.px, new.pct, new.ext_at)
    on conflict do nothing;
  end if;
  return new;
end $$;

create or replace function public.vol_accum_hist_trim() returns void language sql security definer set search_path = public as $$
  delete from vol_accum_hist where d < current_date - 90 $$;

-- the Telegram News page reads volume only: snapshots without a volume (price only) are left out
create or replace function public.tg_vol(p_days int default 9)
returns table(symbol text, d date, today_vol bigint, pre_vol bigint, reg_vol bigint, post_vol bigint, prev_vol bigint, updated_at timestamptz,
              first_vol bigint, first_at timestamptz, readings int)
language sql stable security definer set search_path = public as $$
  select v.symbol, v.d, v.today_vol, v.pre_vol, v.reg_vol, v.post_vol, v.prev_vol, v.updated_at,
         h.first_vol, h.first_at, coalesce(h.n, 0)::int
  from vol_accum v
  left join lateral (select (array_agg(x.today_vol order by x.at))[1] first_vol, min(x.at) first_at, count(*) n
                     from vol_accum_hist x where x.symbol = v.symbol and x.d = v.d and x.today_vol is not null) h on true
  where v.d >= current_date - least(greatest(coalesce(p_days, 9), 1), 14)
$$;
create or replace function public.tg_vol_hist(p_symbol text)
returns table(at timestamptz, today_vol bigint, pre_vol bigint, reg_vol bigint, post_vol bigint)
language sql stable security definer set search_path = public as $$
  select x.at, x.today_vol, x.pre_vol, x.reg_vol, x.post_vol from vol_accum_hist x
  where x.symbol = upper(p_symbol) and x.d = (select max(d) from vol_accum_hist where symbol = upper(p_symbol)) and x.today_vol is not null
  order by x.at
$$;

-- 2) settings: one row
create table if not exists public.pb_settings (
  id int primary key default 1 check (id = 1),
  day_start time not null default '04:00',        -- ET
  day_end time not null default '20:00',
  min_px numeric not null default 0.20,           -- previous close, both alerts
  watch_max_px numeric not null default 10,
  surge_max_px numeric not null default 20,
  jump_pct numeric not null default 20,           -- a) up this much above the previous close ...
  jump_minutes int not null default 60,           --    ... within this long from the start of the move
  move_start_pct numeric not null default 5,      --    the move "starts" the last time the price was less than this above the previous close
  giveback_frac numeric not null default 0.3333,  -- b) gave back at least this part of the gain
  hold_pct numeric not null default 5,            -- c) stayed at least this far above the previous close ...
  hold_minutes int not null default 15,           --    ... for this long
  range_minutes int not null default 60,          -- consolidation: the high-to-low range of this long ...
  range_pct numeric not null default 12,          --    ... within about this much
  range_need_minutes int not null default 30,     --    at least this much of it must have prices
  breakout_pct numeric not null default 1,        -- breakout: this far above the top of the range
  breakout_vol_x numeric not null default 2,      --    with this many times the normal volume ...
  vol_minutes int not null default 10,            --    ... in the last this many minutes
  breakout_gap_minutes int not null default 30,
  surge_shares numeric not null default 1000000,  -- volume surge: this many shares ...
  surge_minutes int not null default 10,          --    ... within this long
  surge_slack_minutes numeric not null default 1.5, -- snapshots are not exactly on the minute
  surge_repeat_minutes int not null default 10,
  lower_lows int not null default 3,              -- off watch: this many lower lows in a row ...
  bar_minutes int not null default 15,            --    ... on bars of this length
  next_day_until time not null default '12:00',   -- the watch carries into the next trading day until this time
  history_pct int not null default 62             -- "closed above yesterday's close N% of the time"
);
insert into public.pb_settings (id) values (1) on conflict (id) do nothing;

-- 3) state
create table if not exists public.pb_watch (
  symbol text primary key check (symbol ~ '^[A-Z][A-Z0-9.\-]{0,9}$'),
  d date not null,                  -- the day it qualified
  next_d date,                      -- the one following trading day it is carried into
  state text not null check (state in ('on', 'off')),
  on_at timestamptz not null,
  high numeric not null,
  day_low numeric,                  -- lowest price seen on day low_d (used if price_history has no bar for that day)
  low_d date,
  prev_low numeric,
  breakout_at timestamptz,
  off_at timestamptz,
  off_reason text
);
create table if not exists public.pb_surge (symbol text primary key, sent_at timestamptz not null);
create table if not exists public.pb_seeded (symbol text not null, d date not null, primary key (symbol, d));
create table if not exists public.pb_skip (d date not null, sess text not null, stocks int not null, first_at timestamptz not null, last_at timestamptz not null, primary key (d, sess));
alter table public.pb_settings enable row level security;
alter table public.pb_watch enable row level security;
alter table public.pb_surge enable row level security;
alter table public.pb_seeded enable row level security;
alter table public.pb_skip enable row level security;
revoke all on public.pb_settings, public.pb_watch, public.pb_surge, public.pb_seeded, public.pb_skip from public, anon, authenticated;
grant all on public.pb_settings, public.pb_watch, public.pb_surge, public.pb_seeded, public.pb_skip to service_role;

-- 4) the price memory of the same-day pattern is reused. same = false marks the extra prices only this watch needs,
--    so the same-day pattern sees exactly the prices it saw before.
alter table public.intraday_px add column if not exists prev_close numeric, add column if not exists same boolean not null default true;

create or replace function public.intraday_series(p_symbols text[])
returns table(symbol text, pts jsonb) language sql stable security definer set search_path = public as $fn$
  select x.symbol, jsonb_agg(jsonb_build_object('t', x.b, 'hi', x.hi, 'lo', x.lo, 'low0', x.dl) order by x.b)
  from (select p.symbol, floor(extract(epoch from p.at) / 300)::bigint * 300 b, max(p.px) hi, min(p.px) lo, min(p.day_low) dl
        from public.intraday_px p
        where p.d = (now() at time zone 'America/New_York')::date and p.symbol = any(p_symbols) and p.same
        group by 1, 2) x
  group by x.symbol
$fn$;

-- which quotes need their price kept (track), and which need today's earlier prices loaded once (seed)
create or replace function public.pb_track(p_quotes jsonb, p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = public as $fn$
  with s as (select * from public.pb_settings where id = 1),
  q as (select x->>'s' symbol, (x->>'px')::numeric px, (x->>'pc')::numeric pc from jsonb_array_elements(p_quotes) x),
  dy as (select (p_now at time zone 'America/New_York')::date d)
  select jsonb_build_object(
    'track', coalesce((select jsonb_agg(q.symbol) from q, dy where exists (select 1 from public.pb_watch w where w.symbol = q.symbol and w.state = 'on')
                        or exists (select 1 from public.pb_seeded z where z.symbol = q.symbol and z.d = dy.d)), '[]'::jsonb),
    'seed', coalesce((select jsonb_agg(q.symbol) from q, s, dy where q.pc between s.min_px and s.watch_max_px and q.px >= q.pc * (1 + s.jump_pct / 100)
                        and not exists (select 1 from public.pb_seeded z where z.symbol = q.symbol and z.d = dy.d)), '[]'::jsonb))
$fn$;

-- today's one-minute prices so far (fast-scan reads them once from the same chart it uses for volume)
create or replace function public.pb_seed(p_symbol text, p_prev_close numeric, p_pts jsonb, p_now timestamptz default now())
returns void language plpgsql security definer set search_path = public as $fn$
declare v_d date := (p_now at time zone 'America/New_York')::date;
begin
  if p_symbol is null or p_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' or coalesce(p_prev_close, 0) <= 0 then return; end if;
  insert into public.intraday_px (symbol, d, at, px, prev_close, same)
  select p_symbol, v_d, date_trunc('minute', to_timestamp((x->>'t')::numeric)), (x->>'px')::numeric, p_prev_close, false
  from jsonb_array_elements(p_pts) x
  where (x->>'px')::numeric > 0 and (to_timestamp((x->>'t')::numeric) at time zone 'America/New_York')::date = v_d and to_timestamp((x->>'t')::numeric) <= p_now
  on conflict (symbol, at) do nothing;
  insert into public.pb_seeded (symbol, d) values (p_symbol, v_d) on conflict do nothing;
end $fn$;

-- a volume reading that can be trusted for its session. Extended hours: that session's number must be there AND the source must have
-- answered recently (it is asked every 10 minutes at most, the job runs every 2: 13 minutes is the oldest a healthy reading gets). Else unknown.
create or replace function public.pb_vol_ok(p_at timestamptz, p_today bigint, p_pre bigint, p_post bigint, p_ext_at timestamptz)
returns boolean language sql immutable set search_path = public as $fn$
  select p_today is not null and case
    when (p_at at time zone 'America/New_York')::time < time '09:30' then p_pre is not null and coalesce(p_ext_at >= p_at - interval '13 minutes', false)
    when (p_at at time zone 'America/New_York')::time >= time '16:00' then p_post is not null and coalesce(p_ext_at >= p_at - interval '13 minutes', false)
    else true end
$fn$;

create or replace function public.pb_px(p numeric) returns text language sql immutable as $fn$
  select '$' || case when p < 1 then to_char(p, 'FM0.0000') else to_char(p, 'FM999999990.00') end
$fn$;

-- 5) ONE evaluator for both alerts, called by fast-scan every minute. It writes the computer voice events (owner only) and
--    returns the Telegram texts: fast-scan puts them in the outbox.
create or replace function public.pb_eval(p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  s public.pb_settings%rowtype;
  v_et timestamp := p_now at time zone 'America/New_York';
  v_d date := (p_now at time zone 'America/New_York')::date;
  v_t time := (p_now at time zone 'America/New_York')::time;
  v_owner uuid := public.sp_owner();
  v_msgs jsonb := '[]'::jsonb;
  v_done text[] := '{}';            -- stocks that already got their one line this minute
  v_skip text[] := '{}';
  w public.pb_watch%rowtype;
  r record;
  v_px numeric; v_at timestamptz; v_pc numeric; v_high numeric; v_high_at timestamptz; v_first timestamptz; v_t20 timestamptz; v_start timestamptz;
  v_low_after numeric; v_hold_min numeric; v_prev_low numeric; v_today_low numeric;
  v_top numeric; v_bot numeric; v_span numeric; v_reason text; v_lows numeric[]; v_bks bigint[]; v_i int; v_n int; v_down boolean; v_stopped boolean;
  v_v1 bigint; v_a1 timestamptz; v_v10 bigint; v_a10 timestamptz; v_v0 bigint; v_a0 timestamptz; v_recent numeric; v_base numeric;
  v_found boolean; v_txt text; v_sess text;
begin
  if not pg_try_advisory_xact_lock(hashtext('pb_eval')) then return jsonb_build_object('messages', v_msgs, 'skipped', 0); end if;   -- an overlapping run: one of them is enough
  select * into s from public.pb_settings where id = 1;
  if extract(isodow from v_et) > 5 or v_t < s.day_start or v_t > s.day_end then return jsonb_build_object('messages', v_msgs, 'skipped', 0); end if;
  v_sess := case when v_t < time '09:30' then 'pre' when v_t >= time '16:00' then 'post' else 'reg' end;

  -- ── PULLBACK & HOLD ──
  for r in
    select x.symbol from (
      select z.symbol from public.pb_seeded z where z.d = v_d
      union select y.symbol from public.pb_watch y where y.state = 'on') x
    where not exists (select 1 from public.tg_mute m where m.symbol = x.symbol)
    order by x.symbol
  loop
    w := null;
    select * into w from public.pb_watch where symbol = r.symbol;
    v_found := found;

    -- carried into ONE following trading day, until next_day_until; then it ends quietly
    if v_found and w.state = 'on' and w.d < v_d then
      if w.next_d is null then w.next_d := v_d; update public.pb_watch set next_d = v_d where symbol = r.symbol; end if;
      if w.next_d <> v_d or v_t >= s.next_day_until then
        update public.pb_watch set state = 'off', off_at = p_now, off_reason = 'ended' where symbol = r.symbol;
        w.state := 'off';
      end if;
    end if;

    select p.px, p.at into v_px, v_at from public.intraday_px p
     where p.symbol = r.symbol and p.d = v_d and p.at <= p_now and p.at > p_now - interval '3 minutes' order by p.at desc limit 1;
    if not found then continue; end if;                        -- no current price: nothing is decided
    select p.prev_close into v_pc from public.intraday_px p
     where p.symbol = r.symbol and p.d = v_d and p.at <= p_now and p.prev_close > 0 order by p.at desc limit 1;
    select min(p.px) into v_today_low from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at <= p_now;

    -- the previous trading day's low (daily bar; else what was seen here)
    select h.low into v_prev_low from public.price_history h
     where h.symbol = r.symbol and h.trading_date < v_d and h.trading_date >= v_d - 5 order by h.trading_date desc limit 1;
    if v_prev_low is null and v_found then v_prev_low := case when w.low_d < v_d then w.day_low else w.prev_low end; end if;

    if v_found and w.state = 'on' then
      update public.pb_watch set day_low = case when low_d = v_d then least(day_low, v_today_low) else v_today_low end,
        prev_low = v_prev_low, low_d = v_d where symbol = r.symbol;
      -- off watch?
      v_reason := null;
      if v_prev_low is not null and v_px < v_prev_low then v_reason := 'broke below the previous day''s low (' || public.pb_px(v_prev_low) || ')';
      else
        -- every finished bar since it went on watch, newest first
        select array_agg(b.lo order by b.bk desc), array_agg(b.bk order by b.bk desc) into v_lows, v_bks from (
          select floor(extract(epoch from p.at) / (s.bar_minutes * 60))::bigint bk, min(p.px) lo from public.intraday_px p
           where p.symbol = r.symbol and p.d = v_d and p.at <= p_now
             and floor(extract(epoch from p.at) / (s.bar_minutes * 60)) >= floor(extract(epoch from w.on_at) / (s.bar_minutes * 60))
             and floor(extract(epoch from p.at) / (s.bar_minutes * 60)) < floor(extract(epoch from p_now) / (s.bar_minutes * 60))
           group by 1) b;
        v_n := coalesce(cardinality(v_lows), 0);
        if v_n >= s.lower_lows + 1 then
          v_down := true;
          for v_i in 1 .. s.lower_lows loop
            if not (v_lows[v_i] < v_lows[v_i + 1] and v_bks[v_i] = v_bks[v_i + 1] + 1) then v_down := false; end if;
          end loop;
          -- The first pullback is what put it on watch: lower lows count only once that fall has STOPPED (a bar before this run
          -- did not make a lower low), or once it no longer holds hold_pct above the previous close.
          if v_down then
            v_stopped := v_pc > 0 and v_px < v_pc * (1 + s.hold_pct / 100);
            for v_i in s.lower_lows + 1 .. v_n - 1 loop
              if v_lows[v_i] >= v_lows[v_i + 1] then v_stopped := true; end if;
            end loop;
            v_down := v_stopped;
          end if;
          if v_down then v_reason := s.lower_lows || ' lower lows in a row on ' || s.bar_minutes || '-minute bars'; end if;
        end if;
      end if;
      if v_reason is not null then
        update public.pb_watch set state = 'off', off_at = p_now, off_reason = v_reason where symbol = r.symbol;
        v_msgs := v_msgs || to_jsonb(r.symbol || ' off watch — ' || v_reason || '.');
        v_done := v_done || r.symbol;
        continue;
      end if;

      -- breakout: the range is measured BEFORE the last vol_minutes, so a climb of a few minutes still counts as breaking out of it
      select max(p.px), min(p.px), extract(epoch from max(p.at) - min(p.at)) / 60 into v_top, v_bot, v_span from public.intraday_px p
       where p.symbol = r.symbol and p.at > p_now - make_interval(mins => s.range_minutes + s.vol_minutes) and p.at <= p_now - make_interval(mins => s.vol_minutes);
      if v_top is not null and v_span >= s.range_need_minutes - 1 and (v_top - v_bot) / v_bot * 100 <= s.range_pct
         and v_px >= v_top * (1 + s.breakout_pct / 100)
         and (w.breakout_at is null or w.breakout_at <= p_now - make_interval(mins => s.breakout_gap_minutes)) then
        v_v1 := null; v_v10 := null; v_v0 := null;
        select h.today_vol, h.at into v_v1, v_a1 from public.vol_accum_hist h
         where h.symbol = r.symbol and h.d = v_d and h.at <= p_now and h.at > p_now - interval '4 minutes' and public.pb_vol_ok(h.at, h.today_vol, h.pre_vol, h.post_vol, h.ext_at)
         order by h.at desc limit 1;
        if v_v1 is not null then
          select h.today_vol, h.at into v_v10, v_a10 from public.vol_accum_hist h
           where h.symbol = r.symbol and h.d = v_d and h.at between v_a1 - make_interval(mins => s.vol_minutes + 3) and v_a1 - make_interval(mins => s.vol_minutes - 3)
             and public.pb_vol_ok(h.at, h.today_vol, h.pre_vol, h.post_vol, h.ext_at)
           order by abs(extract(epoch from h.at - (v_a1 - make_interval(mins => s.vol_minutes)))) limit 1;
        end if;
        if v_v10 is not null then
          select h.today_vol, h.at into v_v0, v_a0 from public.vol_accum_hist h
           where h.symbol = r.symbol and h.d = v_d and h.at >= p_now - make_interval(mins => s.range_minutes + s.vol_minutes) and h.at < v_a10
             and public.pb_vol_ok(h.at, h.today_vol, h.pre_vol, h.post_vol, h.ext_at)
           order by h.at limit 1;
        end if;
        if v_v0 is not null and v_a10 - v_a0 >= make_interval(mins => 2 * s.vol_minutes - 1) then
          v_recent := (v_v1 - v_v10) / (extract(epoch from v_a1 - v_a10) / 60) * s.vol_minutes;
          v_base := (v_v10 - v_v0) / (extract(epoch from v_a10 - v_a0) / 60) * s.vol_minutes;
          if v_recent > 0 and v_recent >= s.breakout_vol_x * v_base then
            v_txt := r.symbol || ' breaking out of consolidation — watch volume and price now.';
            update public.pb_watch set breakout_at = p_now, high = greatest(high, v_px) where symbol = r.symbol;
            v_msgs := v_msgs || to_jsonb(v_txt);
            v_done := v_done || r.symbol;
            if v_owner is not null then
              insert into public.alarm_events (user_id, symbol, fired_at, text, px, say, to_computer) values (v_owner, r.symbol, p_now, v_txt, v_px, v_txt, true);
            end if;
          end if;
        elsif v_v1 is null then v_skip := v_skip || r.symbol;
        end if;
      end if;
      if w.d = v_d then continue; end if;                       -- on watch since today: nothing to qualify
    end if;

    -- ── does it qualify? (needs today's earlier prices) ──
    if v_pc is null or v_pc < s.min_px or v_pc > s.watch_max_px then continue; end if;
    if not exists (select 1 from public.pb_seeded z where z.symbol = r.symbol and z.d = v_d) then continue; end if;
    select max(p.px), min(p.at) into v_high, v_first from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at <= p_now;
    if v_high < v_pc * (1 + s.jump_pct / 100) then continue; end if;
    if v_found and w.state = 'off' and w.d = v_d and v_high <= w.high then continue; end if;   -- after "off" only a new high can qualify again
    select min(p.at) into v_t20 from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at <= p_now and p.px >= v_pc * (1 + s.jump_pct / 100);
    select max(p.at) into v_start from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at < v_t20 and p.px < v_pc * (1 + s.move_start_pct / 100);
    if v_t20 - coalesce(v_start, v_first) > make_interval(mins => s.jump_minutes) then continue; end if;                       -- a) not quick
    select p.at into v_high_at from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at <= p_now and p.px = v_high order by p.at limit 1;
    select min(p.px) into v_low_after from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at > v_high_at and p.at <= p_now;
    if v_low_after is null or (v_high - v_low_after) < s.giveback_frac * (v_high - v_pc) then continue; end if;                 -- b) not given back
    if not exists (select 1 from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at <= p_now - make_interval(mins => s.hold_minutes - 1)) then continue; end if;
    select min(p.px) into v_hold_min from public.intraday_px p where p.symbol = r.symbol and p.d = v_d and p.at <= p_now and p.at > p_now - make_interval(mins => s.hold_minutes);
    if v_hold_min < v_pc * (1 + s.hold_pct / 100) then continue; end if;                                                        -- c) not holding
    if v_prev_low is not null and v_px < v_prev_low then continue; end if;

    insert into public.pb_watch (symbol, d, state, on_at, high, day_low, low_d, prev_low)
    values (r.symbol, v_d, 'on', p_now, v_high, v_today_low, v_d, v_prev_low)
    on conflict (symbol) do update set d = excluded.d, next_d = null, state = 'on', on_at = excluded.on_at, high = excluded.high,
      day_low = excluded.day_low, low_d = excluded.low_d, prev_low = excluded.prev_low, breakout_at = null, off_at = null, off_reason = null;
    v_msgs := v_msgs || to_jsonb(r.symbol || ' on watch: pulled back from +' || round((v_high / v_pc - 1) * 100) || '% (high ' || public.pb_px(v_high)
      || '), holding +' || round((v_px / v_pc - 1) * 100) || '% (' || public.pb_px(v_px) || ') above yesterday''s close. In our test this setup closed above yesterday''s close '
      || s.history_pct || '% of the time.');
    v_done := v_done || r.symbol;
  end loop;

  -- ── VOLUME SURGE ── the newest snapshot of each stock against the oldest one inside the window
  for r in
    select distinct on (h.symbol) h.symbol, h.at, h.today_vol, h.pre_vol, h.post_vol, h.ext_at, h.px, h.pct
    from public.vol_accum_hist h
    where h.d = v_d and h.at <= p_now and h.at > p_now - interval '4 minutes'
      and not exists (select 1 from public.tg_mute m where m.symbol = h.symbol)
    order by h.symbol, h.at desc
  loop
    if r.px is null or r.pct is null or r.pct <= -100 then continue; end if;
    v_pc := r.px / (1 + r.pct / 100);
    if v_pc < s.min_px - 0.00005 or v_pc > s.surge_max_px + 0.00005 then continue; end if;   -- pct is rounded: a hair of slack
    if not public.pb_vol_ok(r.at, r.today_vol, r.pre_vol, r.post_vol, r.ext_at) then v_skip := v_skip || r.symbol; continue; end if;   -- unknown: no guess, never yesterday's
    v_v0 := null;
    select h.today_vol into v_v0 from public.vol_accum_hist h
     where h.symbol = r.symbol and h.d = v_d and h.at < r.at and h.at >= r.at - make_interval(secs => (s.surge_minutes + s.surge_slack_minutes) * 60)
       and h.today_vol is not null
       -- both ends must include the same sessions: an after-hours total that only now learned its number would look like a surge
       and (public.pb_vol_ok(h.at, h.today_vol, h.pre_vol, h.post_vol, h.ext_at))
     order by h.at limit 1;
    if v_v0 is null or r.today_vol - v_v0 < s.surge_shares then continue; end if;
    if exists (select 1 from public.pb_surge x where x.symbol = r.symbol and x.sent_at > p_now - make_interval(mins => s.surge_repeat_minutes) + interval '5 seconds') then continue; end if;
    insert into public.pb_surge (symbol, sent_at) values (r.symbol, p_now) on conflict (symbol) do update set sent_at = excluded.sent_at;
    if r.symbol = any (v_done) then continue; end if;          -- it already got its one line this minute (breakout / on watch)
    if exists (select 1 from public.pb_watch y where y.symbol = r.symbol and y.state = 'on') then
      v_txt := r.symbol || ' on watch, volume surging — watch volume and price now.';
      v_msgs := v_msgs || to_jsonb(v_txt);
    else
      v_txt := 'Watch ' || r.symbol || ' — volume and price now.';
      v_msgs := v_msgs || to_jsonb(r.symbol || ' volume surge: ' || public.alarm_fmt_vol(r.today_vol - v_v0) || ' shares in ' || s.surge_minutes || ' min, '
        || public.pb_px(r.px) || ' (' || case when r.pct >= 0 then '+' else '−' end || abs(round(r.pct)) || '% vs yesterday).');
    end if;
    if v_owner is not null then
      insert into public.alarm_events (user_id, symbol, fired_at, text, px, say, to_computer) values (v_owner, r.symbol, p_now, v_txt, r.px, v_txt, true);
    end if;
  end loop;

  -- what could not be judged, one row per day and session: select * from public.pb_skip order by d desc;
  if cardinality(v_skip) > 0 and v_sess <> 'reg' then
    insert into public.pb_skip (d, sess, stocks, first_at, last_at) values (v_d, v_sess, cardinality(v_skip), p_now, p_now)
    on conflict (d, sess) do update set stocks = greatest(pb_skip.stocks, excluded.stocks), last_at = excluded.last_at;
  end if;
  return jsonb_build_object('messages', v_msgs, 'skipped', cardinality(v_skip));
end $fn$;

-- 6) watched stocks stay on the fast list (every minute a price) and are measured first
create or replace function public.alarm_needed_symbols() returns setof text
language sql stable security definer set search_path = public as $fn$
  select distinct s.symbol
  from public.alarm_rules r
  cross join lateral unnest(case when r.type = 5 and r.symbols is null
                                 then (select coalesce(array_agg(c.symbol), '{}') from public.sp_compare c where c.list = 'mag7')
                                 else r.symbols end) as s(symbol)
  where r.active and (r.to_telegram or r.to_computer or r.to_phone)   -- PHONE
  union
  select b.symbol from public.breakout_setups b where b.status = 'active'   -- BREAKOUT SETUP
  union
  select w.symbol from public.pb_watch w where w.state = 'on'              -- PULLBACK WATCH
  union
  -- candidates: up 20%+ today and still at least hold_pct above the previous close
  select z.symbol from public.pb_seeded z
  cross join public.pb_settings s
  join lateral (select p.px, p.prev_close from public.intraday_px p where p.symbol = z.symbol and p.d = z.d and p.prev_close > 0 order by p.at desc limit 1) l on true
  where z.d = (now() at time zone 'America/New_York')::date and l.px >= l.prev_close * (1 + s.hold_pct / 100)
$fn$;

create or replace function public.vol_movers_list(p_n integer default 60)
returns table(symbol text)
language sql stable security definer set search_path to 'public'
as $function$
  with lv as (
    select distinct on (l.symbol) l.symbol,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_price is not null then l.ext_price else l.price end px,
      case when l.market_state in ('PRE','POST','POSTPOST') and l.ext_change_pct is not null then l.ext_change_pct else l.change_pct end pct, l.updated_at
    from (select symbol, price, change_pct, ext_price, ext_change_pct, market_state, updated_at from price_live
          union all select symbol, price, change_pct, ext_price, ext_change_pct, market_state, updated_at from market_live) l
    order by l.symbol, l.updated_at desc),
  pick as (
    select w.symbol, 0 pri, 0::numeric mv from pb_watch w where w.state = 'on'
    union all
    select lv.symbol, case when abs(lv.pct) >= 10 then 1 else 2 end, abs(lv.pct) from lv
    where lv.updated_at > now() - interval '30 minutes' and lv.px between 0.025 and 100 and abs(lv.pct) >= 5
      and not exists (select 1 from pb_watch w where w.symbol = lv.symbol and w.state = 'on'))
  select p.symbol from pick p
  left join vol_accum va on va.symbol = p.symbol and va.d = (now() at time zone 'America/New_York')::date
  where p.symbol ~ '^[A-Z][A-Z.\-]{0,6}$'
    and (va.updated_at is null or va.updated_at < now() - case when p.pri < 2 then interval '60 seconds' else interval '5 minutes' end)
    and not exists (select 1 from tg_mute m where m.symbol = p.symbol)
  order by p.pri, (va.updated_at is null) desc, p.mv desc, p.symbol
  limit greatest(1, least(p_n, 100))
$function$;

revoke all on function public.pb_track(jsonb, timestamptz), public.pb_seed(text, numeric, jsonb, timestamptz), public.pb_vol_ok(timestamptz, bigint, bigint, bigint, timestamptz),
  public.pb_px(numeric), public.pb_eval(timestamptz), public.intraday_series(text[]), public.alarm_needed_symbols(), public.vol_movers_list(integer),
  public.vol_accum_hist_trim() from public, anon, authenticated;
grant execute on function public.pb_track(jsonb, timestamptz), public.pb_seed(text, numeric, jsonb, timestamptz), public.pb_eval(timestamptz),
  public.intraday_series(text[]), public.vol_movers_list(integer) to service_role;

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select * from public.pb_settings;
--    select symbol, state, on_at, high, off_reason from public.pb_watch order by on_at desc limit 20;
--    select * from public.pb_skip order by d desc limit 6;
