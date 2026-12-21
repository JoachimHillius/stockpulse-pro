-- STEP 290: news-check also covers the Small Stocks movers and every Watchlist stock, so the News button can be coloured.
-- Replaces the queue news-check reads and runs it every 5 minutes on weekdays (was every 15). Safe to run again.
--
-- What is due, in this order:
--   1. a mover with no verdict yet            (moving 5%+ either way, small-stock size rule, 4 AM-8 PM ET weekdays)
--   2. movers last checked 15+ minutes ago
--   3. Single Pattern lists, last checked 40+ minutes ago
--   4. Watchlist stocks, last checked 20+ hours ago (never-checked first)
create or replace function public.sp_news_queue(p_limit integer default 80)
returns table(symbol text, name text)
language sql stable security definer set search_path to 'public'
as $$
  with pool as (
    select m.symbol s, 1 tier, abs(m.chg) mv
      from public.jr_live_scan(p_n => 1000, p_chg_mode => 'both', p_chg => 5, p_min_dollars => 0, p_min_shares => 0) m
     where extract(isodow from now() at time zone 'America/New_York') < 6
       and (now() at time zone 'America/New_York')::time >= time '04:00'
       and (now() at time zone 'America/New_York')::time < time '20:00'
    union all
    select x.symbol, 2, null::numeric from (
      select sp.symbol from single_pattern sp
      union select c.symbol from sp_compare c
      union select split_part(l.key, ':', 4) from sp_live_state l
             where l.key like 'live:' || (now() at time zone 'America/New_York')::date || ':%' and coalesce(l.hits, 0) > 0) x
    union all
    select w.symbol, 3, null::numeric from (
      select a.symbol from user_watchlist a
      union select b.symbol from sp_user_watchlist b
      union select j.symbol from jr_watch j) w
  ),
  u as (
    select upper(trim(p.s)) s, min(p.tier) tier, max(p.mv) mv from pool p group by 1
  )
  select u.s, ms.name
    from u
    left join sp_news n on n.symbol = u.s
    left join market_symbols ms on ms.symbol = u.s
   where u.s ~ '^[A-Z][A-Z0-9.\-]{0,9}$'
     and (n.symbol is null or n.checked_at < now() - case u.tier when 1 then interval '14 minutes'
                                                                 when 2 then interval '40 minutes'
                                                                 else interval '20 hours' end)
   order by case when u.tier = 1 and n.symbol is null then 0 else u.tier end, n.checked_at nulls first, u.mv desc nulls last, u.s
   limit greatest(0, least(p_limit, 200))
$$;
revoke all on function public.sp_news_queue(integer) from public, anon, authenticated;
grant execute on function public.sp_news_queue(integer) to service_role;

-- same job names as before, so they are replaced rather than added (weekend job unchanged)
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('news-check-a', '*/5 8-23 * * 1-5', 'select public.trigger_news_check()');
    perform cron.schedule('news-check-b', '*/5 0-3 * * 2-6', 'select public.trigger_news_check()');
  end if;
end $$;
