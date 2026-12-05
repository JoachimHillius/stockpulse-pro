-- ALREADY APPLIED — do not run again. (STEP 122: applied to live Supabase on 2026-12-05 via the SQL Editor.)
-- STEP 119: keep every Scan window result, and let the end-of-day scan rebuild a past day.
--  1) jr_eod_snaps: one row per scan run. Own rows only (like jr_watch). Rows are kept; there is no clean-up job.
--  2) jr_eod_scan gets p_d (default null = latest). For a past p_d the today-only columns (after-hours, float rotation,
--     phase line, multi-day run) are null and so add nothing to the score.

-- ===== 1) saved scans =====
create table public.jr_eod_snaps (
  id bigserial primary key,
  user_id uuid not null default public.sp_owner(),
  d date not null,                                        -- trading date the rows are for
  tab text not null check (tab in ('small', 'large', 'mag')),
  mode text not null check (mode in ('close', 'live')),
  kind text not null,                                     -- the jrEodKind key
  filters jsonb,                                          -- live-scan filters; null for close
  rows jsonb not null,
  n int,
  scanned_at timestamptz not null default now()
);
create index jr_eod_snaps_user_kind_d on public.jr_eod_snaps (user_id, kind, d desc, scanned_at desc);
alter table public.jr_eod_snaps enable row level security;
create policy own_rows on public.jr_eod_snaps for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
-- signed-in users only: nothing for the public (anon) key
revoke all on public.jr_eod_snaps from public, anon;
revoke all on sequence public.jr_eod_snaps_id_seq from public, anon;
grant select, insert, update, delete on public.jr_eod_snaps to authenticated;
grant usage, select on sequence public.jr_eod_snaps_id_seq to authenticated;

-- ===== 2) end-of-day scan with a date =====
drop function if exists public.jr_eod_scan(text, int, text[]);
create function public.jr_eod_scan(p_kind text default 'penny', p_n integer default 20, p_syms text[] default null, p_d date default null)
 returns table(symbol text, close numeric, chg numeric, split boolean, vol numeric, rv numeric, dollars numeric, cl numeric, runner integer, spikes integer, ig_d date, rot numeric, ah numeric, phase text, score numeric, d date)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with t as (select max(trading_date) d,
      coalesce(p_d < (now() at time zone 'America/New_York')::date, false) past   -- true = rebuilding an earlier day
    from price_history where trading_date <= coalesce(p_d, (now() at time zone 'America/New_York')::date)),
  ph as (
    select p.symbol, p.high, p.low, p.close, p.volume::numeric volume, t.d, t.past,
      (select q.close from price_history q where q.symbol = p.symbol and q.trading_date < t.d order by q.trading_date desc limit 1) pc,
      (select avg(z.volume) from (select q.volume from price_history q where q.symbol = p.symbol and q.trading_date < t.d order by q.trading_date desc limit 20) z) av
    from price_history p cross join t
    where p.trading_date = t.d and p.close > 0
      and (case when p_syms is not null then p.symbol = any(p_syms)
                when p_kind = 'large' then p.close >= 10 and p.volume * p.close >= 5e7
                else p.close >= 0.10 and p.close < 20 and p.volume * p.close >= 1e6 end)),
  live as (
    select distinct on (l.symbol) l.symbol, l.change_pct, l.ext_change_pct, l.market_state, l.updated_at
    from (select symbol, change_pct, ext_change_pct, market_state, updated_at from price_live
          union all select symbol, change_pct, ext_change_pct, market_state, updated_at from market_live) l
    where l.symbol in (select ph.symbol from ph) order by l.symbol, l.updated_at desc),
  x as (
    select ph.*, lv.change_pct lchg, lv.ext_change_pct, lv.market_state, lv.updated_at lat,
      (ph.close / nullif(ph.pc, 0) - 1) * 100 dchg, ph.volume / nullif(ph.av, 0) rv0,
      (ph.close - ph.low) / nullif(ph.high - ph.low, 0) cl0,
      (select count(*)::int from runner_alerts a where a.symbol = ph.symbol and a.d = ph.d) ra,
      (select count(*)::int from fast_alerts f where f.symbol = ph.symbol and f.at >= ph.d::timestamp at time zone 'America/New_York'
         and f.at < (ph.d + 1)::timestamp at time zone 'America/New_York' and f.kind in ('1m', '5m', 'hi')) ups,
      case when not ph.past then (select r.ig_d from phase_runners r where r.symbol = ph.symbol) end igd,
      case when not ph.past then (select ph.volume / greatest(coalesce(s.float_shares, 0), coalesce(s.shares_out, 0)) from symbol_float s
         where s.symbol = ph.symbol and greatest(coalesce(s.float_shares, 0), coalesce(s.shares_out, 0)) > 0) end rot0,
      case when not ph.past then (select c.line from phase_cache c where c.symbol = ph.symbol) end pl
    from ph left join live lv on lv.symbol = ph.symbol),
  y as (
    select x.*,
      x.lchg is not null and (x.lat at time zone 'America/New_York')::date = x.d sameday,
      ((x.lchg is not null and (x.lat at time zone 'America/New_York')::date = x.d and abs(coalesce(x.dchg, 0) - x.lchg) > 50)
        or x.pc > x.high * 2.5 or x.pc < x.low / 2.5) spl,
      case when not x.past and x.market_state in ('POST', 'POSTPOST', 'CLOSED') and (x.lat at time zone 'America/New_York')::date = x.d then x.ext_change_pct end ah0
    from x),
  z as (select y.*, case when not y.spl then y.dchg when y.sameday then y.lchg end c, case when y.spl then null else y.rv0 end rvv from y)
  select z.symbol, z.close, round(z.c, 1), z.spl, z.volume, round(z.rvv, 1), round(z.close * z.volume), round(z.cl0, 2),
    z.ra, z.ups, z.igd, round(z.rot0, 1), round(z.ah0, 1), z.pl,
    round(case when p_kind = 'large' then
        least(abs(coalesce(z.c, 0)), 15) * 3 + least(coalesce(z.rvv, 0), 10) * 4
      + case when z.cl0 >= 0.8 or z.cl0 <= 0.2 then 10 else 0 end + least(z.ups, 10) * 2 + least(abs(coalesce(z.ah0, 0)), 10) * 2
      else
        least(greatest(coalesce(z.c, 0), 0), 100) * 0.4 + least(coalesce(z.rvv, 0), 20) * 2
      + case when z.cl0 >= 0.8 then 15 when z.cl0 <= 0.2 then -10 else 0 end
      + least(z.ra, 3) * 8 + least(z.ups, 10) + case when z.igd is not null then 10 else 0 end
      + least(coalesce(z.rot0, 0), 10) * 2 + least(greatest(coalesce(z.ah0, 0), -20), 30) * 0.5 end, 1) sc,
    z.d
  from z order by sc desc nulls last limit greatest(1, least(p_n, 50))
$function$;
revoke all on function public.jr_eod_scan(text, int, text[], date) from public, anon;
grant execute on function public.jr_eod_scan(text, int, text[], date) to authenticated, service_role;
