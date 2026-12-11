-- The fixed 2:00 PM light for each XSP/SPX day. NOT applied yet: run it in the SQL Editor, then deploy the xsp-spx function.
-- The existing risk_* columns stay as they are. These are separate, written once, and never changed afterwards.
-- The rule lives in the xsp-spx function (rules.js, light1400Columns); the database only stores the answer and keeps it fixed.
-- The table already has row security (own_rows); new columns follow it.
alter table public.xsp_spx_days
  add column if not exists risk_light_1400 text check (risk_light_1400 in ('green', 'yellow', 'orange', 'red')),   -- the score's light (event days forced), before the cushion rule
  add column if not exists risk_score_1400 integer check (risk_score_1400 between 0 and 100),
  add column if not exists risk_reason_1400 text,
  add column if not exists cushion_1400_xsp_em numeric,   -- (2:00 XSP − XSP long strike) ÷ the expected move for the rest of the day, in XSP points
  add column if not exists cushion_1400_spx_em numeric,   -- the same for SPX
  add column if not exists light_1400_xsp text check (light_1400_xsp in ('green', 'yellow', 'orange', 'red')),   -- the light to use for XSP: red when its cushion is under 1.5×
  add column if not exists reason_1400_xsp text,
  add column if not exists light_1400_spx text check (light_1400_spx in ('green', 'yellow', 'orange', 'red')),
  add column if not exists reason_1400_spx text,
  add column if not exists light_1400_source text check (light_1400_source in ('live', 'late', 'backfill')),   -- live = stored at 2:01–2:10 PM; late = a missed run filled in afterwards; backfill = a past day
  add column if not exists risk_at_1400 timestamptz;   -- when it was stored; once set, the 2:00 PM light is locked

-- Locks it: once risk_at_1400 is set, any update (the page, the function, anyone) keeps the stored 2:00 PM light as it was.
create or replace function public.xsp_keep_light_1400()
returns trigger language plpgsql set search_path = public as $fn$
begin
  if old.risk_at_1400 is not null then
    new.risk_light_1400 := old.risk_light_1400; new.risk_score_1400 := old.risk_score_1400; new.risk_reason_1400 := old.risk_reason_1400;
    new.cushion_1400_xsp_em := old.cushion_1400_xsp_em; new.cushion_1400_spx_em := old.cushion_1400_spx_em;
    new.light_1400_xsp := old.light_1400_xsp; new.reason_1400_xsp := old.reason_1400_xsp;
    new.light_1400_spx := old.light_1400_spx; new.reason_1400_spx := old.reason_1400_spx;
    new.light_1400_source := old.light_1400_source; new.risk_at_1400 := old.risk_at_1400;
  end if;
  return new;
end $fn$;
revoke all on function public.xsp_keep_light_1400() from public, anon, authenticated;

drop trigger if exists xsp_keep_light_1400 on public.xsp_spx_days;
create trigger xsp_keep_light_1400 before update on public.xsp_spx_days
  for each row execute function public.xsp_keep_light_1400();

-- Past days get their 2:00 PM light from the function, not from SQL (one copy of the rule):
--   after deploying, call xsp-spx once with {"mode":"light1400"} — it works from the stored values, no Yahoo needed.
