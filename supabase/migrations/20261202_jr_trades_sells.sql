-- ALREADY APPLIED — do not run again. (STEP 290: jr_trades.sells jsonb exists on live Supabase.)
-- Partial sales ("Sell part") for journal trades: a list of sale lots, [{ "qty": n, "price": n, "date": "YYYY-MM-DD", "time": "HH:MM" }, …]
-- qty / entry on the trade stay the TOTAL bought and the average of all buys; shares still open = qty - sum of the sold qty.
-- When the last share is sold the app sets exit = quantity-weighted average of the sale prices and exit_date / exit_time = the last sale,
-- so the generated pnl column equals the sum of the partial P&Ls. No change to RLS, triggers or the pnl column.
alter table public.jr_trades add column if not exists sells jsonb;
