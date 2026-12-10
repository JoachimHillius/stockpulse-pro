-- STEP 177. NOT APPLIED — Joachim applies it (SQL Editor) BEFORE the new outlook35 is deployed: the old colour constraint would reject blue / yellow rows.
-- 1) verified bull / bear ETF names  2) five meter colours  3) tier square on the premarket message  4) the 4:05 AM schedule.

-- 1) ETF names (source: Direxion's single-stock ETF page; bull 2x / bear 1x). UPDATE only, no new rows.
update public.nextday_etf set long_etf = 'TSLL', inverse_etf = 'TSLS', updated_at = now() where symbol = 'TSLA';
update public.nextday_etf set long_etf = 'NVDU', inverse_etf = 'NVDD', updated_at = now() where symbol = 'NVDA';
update public.nextday_etf set long_etf = 'AAPU', inverse_etf = 'AAPD', updated_at = now() where symbol = 'AAPL';
update public.nextday_etf set long_etf = 'AMZU', inverse_etf = 'AMZD', updated_at = now() where symbol = 'AMZN';
update public.nextday_etf set long_etf = 'MSFU', inverse_etf = 'MSFD', updated_at = now() where symbol = 'MSFT';
update public.nextday_etf set long_etf = 'GGLL', inverse_etf = 'GGLS', updated_at = now() where symbol = 'GOOGL';
update public.nextday_etf set long_etf = 'METU', inverse_etf = 'METD', updated_at = now() where symbol = 'META';
update public.nextday_etf set long_etf = 'AMUU', inverse_etf = 'AMDD', updated_at = now() where symbol = 'AMD';
update public.nextday_etf set long_etf = 'MUU', inverse_etf = 'MUD', updated_at = now() where symbol = 'MU';
update public.nextday_etf set long_etf = 'TSMX', inverse_etf = 'TSMZ', updated_at = now() where symbol = 'TSM';
update public.nextday_etf set long_etf = 'AVL', inverse_etf = 'AVS', updated_at = now() where symbol = 'AVGO';
update public.nextday_etf set long_etf = 'LOFF', inverse_etf = null, updated_at = now() where symbol = 'SPCX';
update public.nextday_etf set long_etf = 'SNXX', inverse_etf = null, updated_at = now() where symbol = 'SNDK';
update public.nextday_etf set long_etf = null, inverse_etf = null, updated_at = now() where symbol = 'ANT';

-- 2) the 3-5 day meter now has five colours. Old rows (green / orange / red) stay valid.
--    outlook35_state.last_light has no check constraint (only its primary key), so nothing to change there.
alter table public.outlook35 drop constraint if exists outlook35_light_check;
alter table public.outlook35 add constraint outlook35_light_check check (light in ('green', 'blue', 'yellow', 'orange', 'red'));

-- 3) "🌅 PRE 4:05 — 🟢 NVDA …": skip the premarket prefix, otherwise "PRE" would be read as the ticker (same rule as _shared/tier.js)
create or replace function public.tg_line_symbol(p_line text)
returns text language sql immutable set search_path = public as $fn$
  select case when s = any (array['STOP','WATCH','NEW','NEWS','TEST','CHECK','NEAR','ALERT','FOMC','CPI','FED','GDP','OMEN','ETF','SPX','XSP','NOW','ALL','FOR','IT','SO','BIG','TOP','LOW','HIGH']) then null else s end
  from (select (regexp_match(regexp_replace(regexp_replace(regexp_replace(p_line, '<[^>]*>', '', 'g'), '^\s*🌅 PRE \d{1,2}:\d{2} — ', ''), '^[^A-Za-z$]*(WATCH\s+)?', ''),
                             '^\$?([A-Z]{1,5}(?:\.[A-Z])?)(?=$|[\s—:+·,\-–])'))[1] as s) t
$fn$;

-- 4) 4:05 AM New York premarket check. pg_cron runs in UTC, so both daylight-saving hours (08 and 09) are listed;
--    the function only acts inside the New York 4:05-4:19 window. A few tries; each message still goes out once.
select cron.schedule('outlook35-premarket', '5,9,14 8,9 * * 1-5', $$select public.trigger_outlook35()$$);

-- ── Verification (read-only) — run after applying ───────────────────────────────────────────────
--    select symbol, long_etf, inverse_etf from public.nextday_etf order by symbol;
--    select pg_get_constraintdef(oid) from pg_constraint where conname = 'outlook35_light_check';
--    select public.tg_line_symbol('🌅 PRE 4:05 — 🟢 NVDA ↑ next 3–5 days');   -- NVDA
--    select jobname, schedule from cron.job where jobname like 'outlook35%';
