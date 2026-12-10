-- STEP 179. NOT APPLIED — Joachim applies it (SQL Editor).
-- MAG 7+ breadth alert: one Telegram message for the whole group.
--   BROAD DROP  = 9+ of the MAG 7+ stocks down AND QQQ <= -0.75%
--   BROAD RALLY = 9+ of the MAG 7+ stocks up   AND QQQ >= +0.75%
-- Premarket % before 9:30 New York, day % after. Only price_live rows updated in the last 15 minutes.
-- The stocks are the "mag7" list in sp_compare; bull / bear ETF names come from nextday_etf.

-- the direction last sent (one row). Same day + same direction = nothing to send; the other direction re-arms it.
create table if not exists public.mag7_breadth_state (
  id boolean primary key default true check (id),
  d date not null,
  direction text not null check (direction in ('drop', 'rally')),
  fired_at timestamptz not null default now()
);
alter table public.mag7_breadth_state enable row level security;   -- no policies: only the functions below use it
revoke all on public.mag7_breadth_state from anon, authenticated;

-- 1) the rule itself (reads only). direction is null when nothing qualifies or the market window is closed.
create or replace function public.mag7_breadth(p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = public as $fn$
  with clock as (
    select (p_now at time zone 'America/New_York')::date as d,
           (extract(hour from p_now at time zone 'America/New_York') * 60 + extract(minute from p_now at time zone 'America/New_York'))::int as mins
  ),
  -- 4:00 AM to 4:00 PM on trading days (the 4:00 PM check itself runs at 4:02)
  session as (select d, mins < 570 as pre from clock where mins between 240 and 962 and public.sp_is_trading_day(d)),
  -- before 9:30 only premarket quotes count; after, only quotes from today's session (never yesterday's day %)
  quotes as (
    select l.symbol, case when s.pre then l.ext_change_pct else l.change_pct end as pct
    from session s join price_live l
      on l.updated_at > p_now - interval '15 minutes'
     and case when s.pre then l.market_state = 'PRE'
              else l.quote_date = s.d and coalesce(l.market_state, '') not in ('PRE', 'PREPRE') end
  ),
  mag as (select distinct symbol from sp_compare where list = 'mag7'),
  stocks as (select q.symbol, q.pct from quotes q join mag using (symbol) where q.pct is not null),
  counts as (
    select count(*) filter (where pct < 0) as down, count(*) filter (where pct > 0) as up, (select count(*) from mag) as total from stocks
  ),
  qqq as (select (select pct from quotes where symbol = 'QQQ') as pct),
  rule as (
    select c.*, q.pct as qqq,
           case when c.down >= 9 and q.pct <= -0.75 then 'drop' when c.up >= 9 and q.pct >= 0.75 then 'rally' end as direction
    from counts c cross join qqq q
  ),
  -- the 3 weakest (drop) or strongest (rally), each with its bear / bull ETF
  top3 as (
    select s.symbol, s.pct, e.etf, row_number() over (order by case when r.direction = 'drop' then s.pct else -s.pct end, s.symbol) as n
    from stocks s
    cross join rule r
    left join lateral (
      select case when r.direction = 'drop' then x.inverse_etf else x.long_etf end as etf
      from nextday_etf x where x.symbol = s.symbol order by x.updated_at desc limit 1
    ) e on true
    where (r.direction = 'drop' and s.pct < 0) or (r.direction = 'rally' and s.pct > 0)
  )
  select jsonb_build_object(
    'open', exists (select 1 from session),
    'day', (select d from clock),
    'premarket', coalesce((select pre from session), false),
    'down', r.down, 'up', r.up, 'total', r.total, 'qqq', r.qqq, 'direction', r.direction,
    'text', case when r.direction is not null then
      case when r.direction = 'drop' then '📉 MAG 7+ BROAD DROP — ' || r.down || ' of ' || r.total || ' down'
           else '📈 MAG 7+ BROAD RALLY — ' || r.up || ' of ' || r.total || ' up' end
      || ' · QQQ ' || case when r.qqq < 0 then '−' else '+' end || to_char(abs(r.qqq), 'FM990.0') || '%'
      || case when (select pre from session) then ' (premarket)' else '' end
      || E'\n' || case when r.direction = 'drop' then 'Weakest: ' else 'Strongest: ' end
      || (select string_agg(t.symbol || ' ' || case when t.pct < 0 then '−' else '+' end || to_char(abs(t.pct), 'FM990.0') || '% → ' || coalesce(t.etf, 'none'), ' · ' order by t.n)
          from top3 t where t.n <= 3)
      || E'\n' || case when r.direction = 'drop' then 'Index: PSQ 1x / SQQQ 3x' else 'Index: QQQ / TQQQ 3x' end
    end)
  from rule r
$fn$;

-- 2) send once: claim the direction, put the message in the outbox, flush (same pattern as check_spike_alerts)
create or replace function public.mag7_breadth_alert(p_now timestamptz default now())
returns text language plpgsql security definer set search_path = public as $fn$
declare
  v jsonb;
  v_source text;
  v_key text;
  v_url text;
begin
  v := public.mag7_breadth(p_now);
  if v->>'direction' is null then return null; end if;

  insert into mag7_breadth_state as s (id, d, direction, fired_at) values (true, (v->>'day')::date, v->>'direction', p_now)
  on conflict (id) do update set d = excluded.d, direction = excluded.direction, fired_at = excluded.fired_at
  where s.d <> excluded.d or s.direction <> excluded.direction;
  if not found then return null; end if;

  insert into telegram_outbox(text) values (v->>'text');

  -- address and key are read from the existing sync trigger, so neither is written in this file
  v_source := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_key := substring(v_source from 'Bearer ([A-Za-z0-9._-]+)');
  v_url := substring(v_source from 'https://[a-z0-9]+\.supabase\.co/functions/v1/');
  if v_key is not null and v_url is not null then
    perform net.http_post(url := v_url || 'telegram-outbox',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
  end if;
  return v->>'direction';
end
$fn$;

-- only the scheduler runs these (a visitor must not be able to trigger a Telegram message)
revoke all on function public.mag7_breadth(timestamptz) from public, anon, authenticated;
revoke all on function public.mag7_breadth_alert(timestamptz) from public, anon, authenticated;

-- 3) every 5 minutes, 2 minutes after price-scan. pg_cron runs in UTC, so the hours cover both daylight-saving cases;
--    the New York time check is inside mag7_breadth.
select cron.schedule('mag7-breadth', '2-59/5 8-21 * * 1-5', $$select public.mag7_breadth_alert()$$);

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select public.mag7_breadth();
--    select jobname, schedule from cron.job where jobname = 'mag7-breadth';
