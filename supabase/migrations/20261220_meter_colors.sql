-- MAG 7+ / runner meter colours: weak up is blue (was yellow), flat is one yellow square (was a white one / nothing).
-- Runs after 20261218_lockdown.sql: "create or replace" keeps each function's existing access rules, and nothing is granted here.

-- The one source of the squares on Telegram. Already live: this is the same text, kept here so the repo matches the database.
create or replace function public.sp_meter_sq(p_n integer, p_strong boolean, p_up boolean)
returns text language sql immutable as $function$
  select case when p_n >= 6 then '🟪🟪🟪🟪🟪'
              when p_n <= 0 then '🟨'
              else repeat(case when p_up then case when p_strong then '🟩' else '🟦' end
                               else case when p_strong then '🟥' else '🟧' end end, p_n) end
$function$;

-- The flat message wrote its own square. Patched in place so the rest of the live function stays exactly as it is.
do $patch$
declare
  def text := pg_get_functiondef('public.meter_check()'::regprocedure);
  old_flat constant text := $a$txt := '⬜ <b>' || r.symbol$a$;
  new_flat constant text := $b$txt := sp_meter_sq(0, strong, true) || ' <b>' || r.symbol$b$;
begin
  if position(new_flat in def) > 0 then return; end if;
  if position(old_flat in def) = 0 then
    raise exception 'meter_check has changed since this migration was written - nothing was applied';
  end if;
  execute replace(def, old_flat, new_flat);
end
$patch$;
