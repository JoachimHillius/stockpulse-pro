-- ALREADY APPLIED — do not run again. (STEP 142: run in the Supabase SQL Editor.)
-- STEP 142: 2 PM risk score and light for each XSP/SPX day. The xsp-spx function fills these from the 10:00–14:00 SPX and ^VIX 5-minute bars.
-- Inputs (what the score is built from), then the 0–100 score (higher = safer), the light, and a one-line reason.
-- The table already has row security (own_rows); new columns follow it.
alter table public.xsp_spx_days
  add column if not exists risk_trend_pct numeric,        -- % change SPX 10:00 → 14:00
  add column if not exists risk_up_share numeric,         -- share of 5-minute bars that closed up (0–1)
  add column if not exists risk_r2 numeric,               -- steadiness: R² of a straight-line fit, negative when it points down
  add column if not exists risk_chop_ratio numeric,       -- 5-minute standard deviation ÷ what the 14:00 VIX implies (1 = as expected)
  add column if not exists risk_wick_pct numeric,         -- average (high − low) of a 5-minute bar, % of price
  add column if not exists risk_drop_pts numeric,         -- largest fall from the window's high, SPX points
  add column if not exists risk_range_pos numeric,        -- where the 2 PM price sits in the 10–2 range (0 = low, 1 = high)
  add column if not exists risk_vix_chg_pct numeric,      -- % change ^VIX 10:00 → 14:00 (empty when Yahoo has no VIX bars)
  add column if not exists risk_expected_move numeric,    -- expected 2-hour SPX move in points: 5-minute sd × √24 × price
  add column if not exists risk_cushion_spx_em numeric,   -- (2 PM SPX − SPX short strike) ÷ expected move
  add column if not exists risk_cushion_xsp_em numeric,   -- (2 PM XSP − XSP short strike) ÷ the same expected move in XSP points
  add column if not exists risk_score integer check (risk_score between 0 and 100),
  add column if not exists risk_light text check (risk_light in ('green', 'yellow', 'orange', 'red')),
  add column if not exists risk_reason text;
