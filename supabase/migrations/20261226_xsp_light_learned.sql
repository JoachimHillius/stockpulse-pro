-- The 2:00 PM light is now LEARNED from all past days (xsp-spx function, rules.js), so it needs a win-probability column per product,
-- the 'orange' colour allowed, and the stored lights of past days unlocked once so the function can recompute them (each past day from
-- the days before it only). NOT applied yet: run it in the SQL Editor, deploy xsp-spx, then call it once with {"mode":"light1400"}.
alter table public.xsp_spx_days
  add column if not exists win_prob_1400_xsp numeric,   -- today's learned win chance for XSP at 2:00 PM (0–1)
  add column if not exists win_prob_1400_spx numeric;   -- the same for SPX

-- allow 'orange' in the three light columns (only changes a constraint that does not allow it yet)
do $do$
declare c record;
begin
  for c in
    select con.conname, att.attname
    from pg_constraint con
    join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
    where con.conrelid = 'public.xsp_spx_days'::regclass and con.contype = 'c'
      and att.attname in ('risk_light_1400', 'light_1400_xsp', 'light_1400_spx')
      and pg_get_constraintdef(con.oid) not like '%orange%'
  loop
    execute format('alter table public.xsp_spx_days drop constraint %I', c.conname);
    execute format('alter table public.xsp_spx_days add constraint %I check (%I in (''green'', ''yellow'', ''orange'', ''red''))', c.conname, c.attname);
  end loop;
end $do$;

-- unlock the past rows so the function can recompute them: the trigger is switched off for this one update, then back on
alter table public.xsp_spx_days disable trigger xsp_keep_light_1400;
update public.xsp_spx_days set
  risk_at_1400 = null, risk_light_1400 = null, risk_score_1400 = null, risk_reason_1400 = null,
  cushion_1400_xsp_em = null, cushion_1400_spx_em = null,
  light_1400_xsp = null, reason_1400_xsp = null, light_1400_spx = null, reason_1400_spx = null,
  light_1400_source = null, win_prob_1400_xsp = null, win_prob_1400_spx = null;
alter table public.xsp_spx_days enable trigger xsp_keep_light_1400;
