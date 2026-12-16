-- NOT APPLIED YET — Joachim runs this after reviewing it. (STEP 282)
-- Undo for deleted journal trades and plans: a delete now only sets deleted_at; the app hides those rows,
-- "Recently deleted" lists them for 30 days, and a nightly job removes them for good after that.
-- The app keeps working before this runs (it falls back to the old hard delete until deleted_at exists).

alter table public.jr_trades add column if not exists deleted_at timestamptz;
alter table public.jr_plans  add column if not exists deleted_at timestamptz;

-- the live lists only ever read rows that are not deleted
create index if not exists jr_trades_user_d_alive on public.jr_trades (user_id, d) where deleted_at is null;
create index if not exists jr_plans_user_d_alive  on public.jr_plans  (user_id, d) where deleted_at is null;

-- RLS: the existing "own_rows" policies (user_id = the signed-in user) already cover the new column, for reading,
-- deleting (set deleted_at) and restoring (clear it). Nothing to change: nobody can see or restore another user's rows.

-- nightly clean-up: gone for good 30 days after the delete (same style as the other nightly jobs)
select cron.schedule('jr-soft-delete-purge', '40 3 * * *', $job$
  delete from public.jr_plans  where deleted_at is not null and deleted_at < now() - interval '30 days';
  delete from public.jr_trades where deleted_at is not null and deleted_at < now() - interval '30 days';
$job$);

-- Every database function that counts or shows trades / plans now skips deleted rows.
-- Done by patching the live definition (so no function body, address or key is copied into this file);
-- each patch must change something, otherwise the whole migration stops.
do $fix$
declare
  r record; def text; newdef text;
begin
  for r in
    select * from (values
      -- function,                       pattern (regex),                                                              replacement
      ('public.option_quotes_refresh(boolean)'::regprocedure, 'from\s+jr_trades\s+where\s+kind',                      'from jr_trades where deleted_at is null and kind'),
      ('public.pos_alarm_check()'::regprocedure,              'from\s+jr_trades\s+t\s+cross\s+join\s+lateral\s+sp_live\(t\.symbol\)\s+lv\s+where\s+t\.user_id', 'from jr_trades t cross join lateral sp_live(t.symbol) lv where t.deleted_at is null and t.user_id'),
      ('public.pos_check(boolean)'::regprocedure,             'from\s+jr_trades\s+t\s+left\s+join\s+lateral\s+sp_live\(t\.symbol\)\s+lv\s+on\s+true\s+where\s+t\.user_id', 'from jr_trades t left join lateral sp_live(t.symbol) lv on true where t.deleted_at is null and t.user_id'),
      ('public.pos_update(boolean)'::regprocedure,            'from\s+jr_trades\s+t\s+where\s+t\.user_id',            'from jr_trades t where t.deleted_at is null and t.user_id'),
      ('public.pos_update(boolean)'::regprocedure,            'from\s+jr_plans\s+p\s+where\s+p\.user_id',             'from jr_plans p where p.deleted_at is null and p.user_id'),
      -- a plan whose trade was deleted counts as "not taken yet" again
      ('public.pos_update(boolean)'::regprocedure,            'p\.trade_id\s+is\s+null',                              '(p.trade_id is null or not exists (select 1 from jr_trades z where z.id = p.trade_id and z.deleted_at is null))'),
      ('public.sp_starter_penny_refresh()'::regprocedure,     'from\s+jr_trades\s+j\s+where\s+j\.symbol',             'from jr_trades j where j.deleted_at is null and j.symbol'),
      ('public.sp_starter_penny_refresh()'::regprocedure,     'from\s+jr_plans\s+j\s+where\s+j\.symbol',              'from jr_plans j where j.deleted_at is null and j.symbol'),
      ('public.wl_autofill(integer)'::regprocedure,           'select\s+symbol\s+from\s+jr_trades\s+where\s+user_id', 'select symbol from jr_trades where deleted_at is null and user_id'),
      ('public.wl_autofill(integer)'::regprocedure,           'select\s+symbol\s+from\s+jr_plans\s+where\s+user_id',  'select symbol from jr_plans where deleted_at is null and user_id')
    ) as x(fn, pat, rep)
  loop
    def := pg_get_functiondef(r.fn);
    newdef := regexp_replace(def, r.pat, r.rep, 'g');
    if newdef = def then
      raise exception 'soft-delete patch did not match in % (pattern %)', r.fn, r.pat;
    end if;
    execute newdef;
  end loop;
end
$fix$;
