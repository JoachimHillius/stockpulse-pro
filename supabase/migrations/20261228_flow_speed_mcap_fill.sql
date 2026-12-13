-- NOT applied by Claude: reviewed first, then run in the SQL Editor.
-- A) sp_options_flow_run: the options-flow lookup hit the statement timeout with ~1,500 symbols (9 s against an 8 s limit).
--    The old version collected every omen_flow row of the given symbols into one CTE and scanned it again per symbol.
--    New version: the latest date per symbol and that day's rows are read straight from omen_flow (symbol, trading_date),
--    one small lookup per symbol. Same signature, same output, same grants (CREATE OR REPLACE keeps them).
--    sp_options_flow (the admin wrapper) is not touched.
-- B) float_sync_list: market caps were missing for ~600 listed stocks because the float list only asks for runner alerts (1),
--    phase_cache (2) and fast_watch (3). New priority 4 = every market_symbols stock with no usable shares_out, whose row is
--    missing or older than 7 days (so the same dead lookups, mostly funds, do not repeat every day). Priorities 1-3 and their
--    freshness rule are unchanged; priority 4 only fills what is left of the p_n per run.

create or replace function public.sp_options_flow_run(p_syms text[]) returns jsonb
  language sql stable security definer
as $function$
  -- Last options-flow entry (your Options Flow uploads, omen_flow) per stock: date, contracts that day, calls / puts.
  select coalesce(jsonb_object_agg(l.symbol, jsonb_build_object('d', l.d, 'contracts', s.c, 'calls', s.calls, 'puts', s.puts, 'trades', s.n)), '{}'::jsonb)
  from (select u.symbol, (select max(o.trading_date) from omen_flow o where o.symbol = u.symbol) d
          from (select distinct x as symbol from unnest(p_syms) x) u) l
  cross join lateral (select sum(sz) c, sum(sz) filter (where cp ilike 'c%') calls, sum(sz) filter (where cp ilike 'p%') puts, count(*) n
                        from (select o.cp, nullif(regexp_replace(o.size, '[^0-9.]', '', 'g'), '')::numeric sz
                                from omen_flow o where o.symbol = l.symbol and o.trading_date = l.d) q) s
  where l.d is not null;
$function$;

create or replace function public.float_sync_list(p_n integer default 60) returns table(symbol text)
  language sql stable security definer
  set search_path to 'public'
as $function$
  select s from (
    select symbol s, 1 pri from runner_alerts where d = (now() at time zone 'America/New_York')::date
    union all select symbol, 2 from phase_cache
    union all select symbol, 3 from fast_watch
    union all select m.symbol, 4 from market_symbols m
      where not exists (select 1 from symbol_float f where f.symbol = m.symbol and f.shares_out > 0)
        and not exists (select 1 from symbol_float f where f.symbol = m.symbol and f.updated_at >= now() - interval '7 days')) x
  where not exists (select 1 from symbol_float f where f.symbol = x.s and f.updated_at > now() - case when f.float_shares is null then interval '1 day' else interval '7 days' end)
  group by s order by min(pri), s limit p_n $function$;
