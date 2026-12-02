-- ALREADY APPLIED — do not run again.
-- STEP 302 — RECORD-ONLY: the live definitions after the change.
--  1) sp_meter_sq: "beyond its top-5% day" is now 🟪🟪🟪🟪🟪 (was 🌟🌟🌟🌟🌟), so ⭐ keeps one meaning (Journal Watchlist / Scan top 20).
--  2) fifty_fifty_premkt: the "don't chase" message now starts with 🔺 (was 🟠, the colour of the 50-50 candle alert itself).
-- No keys or tokens are in this file: fifty_fifty_premkt reads the key at run time from an existing function, as before (and repeats the project's own function URL).

CREATE OR REPLACE FUNCTION public.sp_meter_sq(p_n integer, p_strong boolean, p_up boolean)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case when p_n >= 6 then '🟪🟪🟪🟪🟪' else repeat(case when p_up then case when p_strong then '🟩' else '🟨' end
                                                      else case when p_strong then '🟥' else '🟧' end end, greatest(p_n, 0)) end $function$;

CREATE OR REPLACE FUNCTION public.fifty_fifty_premkt(p_force boolean DEFAULT false)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_et timestamp := now() at time zone 'America/New_York'; v_today date := (now() at time zone 'America/New_York')::date; v_prev date; r record; n int := 0; v_key text; v_q int;
begin
  if not p_force and not (v_et::time >= time '04:00' and v_et::time < time '09:30') then return 0; end if;
  if not sp_is_trading_day(v_today) then return 0; end if;
  select max(x::date) into v_prev from generate_series(v_today - 7, v_today - 1, interval '1 day') x where sp_is_trading_day(x::date);
  for r in select a.symbol, a.d, a.hi, l.px, l.pct, va.pre_vol from fifty_alerts a
           join lateral (select case when ext_price is not null then ext_price else price end px, case when ext_price is not null then ext_change_pct else change_pct end pct
                         from price_live pl where pl.symbol = a.symbol and pl.market_state in ('PRE', 'PREPRE') and pl.updated_at > now() - interval '15 minutes') l on true
           left join vol_accum va on va.symbol = a.symbol and va.d = v_today
           where a.d = v_prev and not a.chase_sent and l.px > a.hi and not exists (select 1 from tg_mute m where m.symbol = a.symbol) loop
    update fifty_alerts set chase_sent = true where symbol = r.symbol and d = r.d;
    insert into telegram_outbox(text, parse_mode) values ('🔺 <b>' || r.symbol || '</b> — already above the 50-50 high ' || sp_px(r.hi) || ' in pre-market (' || sp_px(r.px)
      || coalesce(' · ' || case when r.pct >= 0 then '+' else '' end || round(r.pct, 1) || '%', '') || coalesce(' · pre-market volume ' || sp_fvol(r.pre_vol), '')
      || ' at ' || to_char(v_et, 'FMHH12:MI AM') || ') — don''t chase.' || E'\nSTOP ' || r.symbol || ' to mute', 'HTML');
    n := n + 1;
  end loop;
  if n > 0 then
    select count(*) into v_q from telegram_outbox where sent_at is null and status is null;
    v_key := substring(pg_get_functiondef('public.trigger_price_sync_batch'::regproc) from 'Bearer ([A-Za-z0-9._-]+)');
    for i in 1 .. greatest(1, ceil(v_q / 25.0)::int) loop
      perform net.http_post(url := 'https://siwrhqcojoyxxwaxnopc.supabase.co/functions/v1/telegram-outbox',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_key,'apikey',v_key), body := '{}'::jsonb, timeout_milliseconds := 30000);
    end loop;
  end if;
  return n;
end $function$;
