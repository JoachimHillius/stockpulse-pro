-- Telegram reminders when the OMEN file has not been uploaded in time. NOT applied by Claude: reviewed first, then run in the SQL Editor.
-- Why: High call flow (call_flow_yes) only counts calls with time_sort_key 52200-57600 (2:30-4:00 PM ET), so the power-hour trades (3-4 PM) need a
-- fresh upload by 12:00 PM and again by 2:00 PM, and the next morning's list needs the 2:30-4:00 PM flow after the close.
--   NOON   12:00, 12:15, 12:30 ET  while there is NO upload today at or after 11:00 AM ET
--   2 PM   14:00, 14:15, 14:30 ET  while there is NO upload today at or after 1:30 PM ET
--   CLOSE  16:20 ET                only if omen_flow has NO trade today with time_sort_key >= 52200
-- As soon as the upload is in, the remaining sends of that reminder are skipped. Each send happens at most once (omen_reminder_state).
-- Trading days only: the same helper the rest of the database uses, sp_is_trading_day(date) = Monday-Friday and not in us_market_holidays.
-- pg_cron runs in UTC, so the cron hours cover both summer and winter time; the New York time check is inside the function.

create table if not exists public.omen_reminder_state (
  d date not null,
  slot text not null,
  sent_at timestamptz not null default now(),
  primary key (d, slot)
);
alter table public.omen_reminder_state enable row level security;
revoke all on public.omen_reminder_state from public, anon, authenticated;
grant all on public.omen_reminder_state to service_role;

-- p_now is only there so the rules can be tested at any time of day; the cron job calls it without arguments.
-- Returns the slot that was sent ('noon1' ... 'close'), or null when nothing was due / already sent / the upload is in.
create or replace function public.omen_reminder_check(p_now timestamptz default now())
returns text language plpgsql security definer set search_path = public as $fn$
declare
  v_ny timestamp := p_now at time zone 'America/New_York';
  v_d date := (p_now at time zone 'America/New_York')::date;
  v_t time := (p_now at time zone 'America/New_York')::time;
  s record;
  v_missing boolean;
  v_rows int;
  v_last timestamptz;
  v_trade numeric;
  v_last_txt text;
  v_trade_txt text;
  v_title text;
  v_why text;
  v_text text;
  v_def text;
  v_url text;
  v_key text;
begin
  if not public.sp_is_trading_day(v_d) then return null; end if;

  -- the one slot that is due now: its time has come and it is less than 10 minutes old (the cron runs every 5 minutes, so one missed run is still caught)
  select x.* into s
  from (values
    ('noon1', 'noon', time '12:00', 1, time '11:00'), ('noon2', 'noon', time '12:15', 2, time '11:00'), ('noon3', 'noon', time '12:30', 3, time '11:00'),
    ('two1',  'two',  time '14:00', 1, time '13:30'), ('two2',  'two',  time '14:15', 2, time '13:30'), ('two3',  'two',  time '14:30', 3, time '13:30'),
    ('close', 'close', time '16:20', null, null)
  ) as x(slot, kind, mark, n, since)
  where v_t >= x.mark and v_t < x.mark + interval '10 minutes'
    and not exists (select 1 from public.omen_reminder_state st where st.d = v_d and st.slot = x.slot)
  order by x.mark limit 1;
  if not found then return null; end if;

  if s.kind = 'close' then
    v_missing := not exists (select 1 from public.omen_flow o where o.trading_date = v_d and o.time_sort_key >= 52200);
  else
    v_missing := not exists (select 1 from public.omen_flow o
                             where o.upload_date >= ((v_d + s.since) at time zone 'America/New_York') and o.upload_date <= p_now);
  end if;
  if not v_missing then return null; end if;

  -- once per day and slot, even if two runs overlap
  insert into public.omen_reminder_state(d, slot, sent_at) values (v_d, s.slot, p_now) on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return null; end if;

  select max(o.upload_date) into v_last from public.omen_flow o
   where (o.upload_date at time zone 'America/New_York')::date = v_d and o.upload_date <= p_now;
  select max(o.time_sort_key) into v_trade from public.omen_flow o where o.trading_date = v_d;
  v_last_txt := case when v_last is null then 'none today'
                     else to_char(v_last at time zone 'America/New_York', 'FMHH12:MI AM') || ' ET' end;
  v_trade_txt := case when v_trade is null then 'none'
                      else to_char(time '00:00' + make_interval(secs => v_trade::double precision), 'FMHH12:MI AM') || ' ET' end;
  v_title := case s.kind when 'noon' then 'NOON' when 'two' then '2 PM' else 'AFTER THE CLOSE' end;
  v_why := case when s.kind = 'close'
                then 'Tomorrow''s High call flow (9:30–10:00, MAG 7+ / Large caps) needs the 2:30–4:00 PM flow.'
                else 'Power hour 3–4 PM needs today''s flow.' end;
  -- HTML like the other alerts (telegram-outbox sends parse_mode HTML; Telegram has no big font, so capitals + bold + emojis)
  v_text := '🚨🚨 <b>NEED OMEN CONTRACTS</b> 🚨🚨' || E'\n'
         || '<b>UPLOAD THE OMEN FILE NOW — ' || v_title || ' UPLOAD</b>' || E'\n'
         || v_why || E'\n'
         || 'Last upload: ' || v_last_txt || ' · trades up to ' || v_trade_txt
         || case when s.n is null then '' else E'\n' || '(reminder ' || s.n || ' of 3)' end;
  insert into public.telegram_outbox(text, parse_mode) values (v_text, 'HTML');

  -- start the sender: address and key are read from the existing sync trigger, so neither is written in this file
  v_def := pg_get_functiondef('public.trigger_price_sync_batch'::regproc);
  v_url := substring(v_def from 'https://[a-z0-9]+\.supabase\.co');
  v_key := substring(v_def from 'Bearer ([A-Za-z0-9._-]+)');
  if v_url is not null and v_key is not null then
    perform net.http_post(url := v_url || '/functions/v1/telegram-outbox',
      headers := public.cron_headers() || jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
  end if;
  return s.slot;
end
$fn$;
-- only the scheduler runs it (a visitor must not be able to trigger a Telegram message)
revoke all on function public.omen_reminder_check(timestamptz) from public, anon, authenticated;

-- every 5 minutes on weekdays, 16:00-21:59 UTC: that covers 12:00 PM-4:30 PM New York in summer (UTC-4) and in winter (UTC-5)
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'omen-reminder';
  perform cron.schedule('omen-reminder', '*/5 16-21 * * 1-5', 'select public.omen_reminder_check()');
end $$;

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select jobname, schedule from cron.job where jobname = 'omen-reminder';
--    select * from public.omen_reminder_state order by d desc, slot;
