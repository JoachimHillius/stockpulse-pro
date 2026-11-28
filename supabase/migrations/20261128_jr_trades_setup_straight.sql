-- STEP 98 (source copy — already applied live; do not run): options setup "straight" (a plain call / put, not a scalp)
alter table public.jr_trades drop constraint if exists jr_trades_setup_check;
alter table public.jr_trades add constraint jr_trades_setup_check check (setup = any (array['straight','scalp','power','spread','other']));
