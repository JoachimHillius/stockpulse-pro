// STEP 169: one case table for the tier square. tests/suites/tier-square.mjs checks the TypeScript rules with it,
// and the SQL functions in 20261214_next_day_outlook.sql were checked against the same table (see the commit notes).
// Tiers used by the cases: MAG = TSLA, NVDA · large = XOM, KO, A · small = ABCD, SNAP2 (price under $10)
export const TIERS = { TSLA: '🟦', NVDA: '🟦', XOM: '🟫', KO: '🟫', A: '🟫', ABCD: '', SNAP2: '' };
export const CASES = [
  { name: 'MAG stock: square at end of line 1', text: '⚡ TSLA +10% in 5 min · $420.10\nSTOP TSLA to mute', want: '⚡ TSLA +10% in 5 min · $420.10  🟦\nSTOP TSLA to mute' },
  { name: 'large cap: brown square', text: '⚠ XOM float 4.1B → 4.3B — dilution', want: '⚠ XOM float 4.1B → 4.3B — dilution  🟫' },
  { name: 'small cap: nothing', text: '⚠ ABCD float 12M → 15M — dilution', want: '⚠ ABCD float 12M → 15M — dilution' },
  { name: 'no symbol: unchanged', text: '⚠ Fed decision today 2:00 PM — too risky to trade', want: '⚠ Fed decision today 2:00 PM — too risky to trade' },
  { name: 'title line without a symbol: unchanged', text: '⏰ <b>CHECK YOUR OPEN POSITIONS · 3:50 PM</b>', want: '⏰ <b>CHECK YOUR OPEN POSITIONS · 3:50 PM</b>' },
  { name: 'XSP / SPX message: no square', text: '🎯 XSP 2:00 PM strikes\nSPX 5900', want: '🎯 XSP 2:00 PM strikes\nSPX 5900' },
  { name: 'HTML bold symbol', text: '🎯 <b>NVDA hit your TARGET</b> · $150', want: '🎯 <b>NVDA hit your TARGET</b> · $150  🟦' },
  { name: 'WATCH prefix', text: '👀 WATCH KO — spiking', want: '👀 WATCH KO — spiking  🟫' },
  { name: 'single-letter ticker', text: '📈 A new intraday high $150', want: '📈 A new intraday high $150  🟫' },
  { name: 'several symbols: each line', text: '📋 <b>POSITIONS · 7:49 PM</b>\n➡️ <b>TSLA</b> $420 (+1%)\n➡️ <b>ABCD</b> $3 (+2%)\n➡️ <b>XOM</b> $110 (0%)', want: '📋 <b>POSITIONS · 7:49 PM</b>\n➡️ <b>TSLA</b> $420 (+1%)  🟦\n➡️ <b>ABCD</b> $3 (+2%)\n➡️ <b>XOM</b> $110 (0%)  🟫' },
  { name: 'numbered digest', text: "🔎 <b>TOMORROW'S SCAN</b> · close of 12/9\n1. <b>NVDA</b> +4%\n2. <b>KO</b> +3%", want: "🔎 <b>TOMORROW'S SCAN</b> · close of 12/9\n1. <b>NVDA</b> +4%  🟦\n2. <b>KO</b> +3%  🟫" },
  { name: 'same symbol again on line 2: only line 1', text: '🌟 <b>TSLA +12.2%</b> · $420\nTSLA volume 3x', want: '🌟 <b>TSLA +12.2%</b> · $420  🟦\nTSLA volume 3x' },
  { name: 'already has a square: left alone', text: '⚡ TSLA +10%  🟦', want: '⚡ TSLA +10%  🟦' },
  { name: 'trailing spaces', text: '⚡ TSLA +10%   \nline 2', want: '⚡ TSLA +10%  🟦\nline 2' },
  { name: 'lowercase word is not a ticker', text: 'Fed holds rates', want: 'Fed holds rates' },
  { name: 'stoplist word', text: 'NEW high alert', want: 'NEW high alert' },
];

// STEP 171: the 🟫 rule. 🟫 = now $10+ OR a close of $10+ in the last 252 trading days; 🟦 (MAG 7+) first; no history = the current price only.
// The SQL copy of tg_tier was run on these same fixtures as temporary tables/functions (see the commit notes).
export const RULE_CASES = [
  { name: 'now $7, best close in the last 12 months $14 → 🟫', mag: false, now: 7, closes: [14, 7, 7], want: '🟫' },
  { name: 'now $7, last close of $10+ was 13 months ago → no square', mag: false, now: 7, closes: [7, ...Array(251).fill(7), 12], want: '' },
  { name: 'now $12, no history → 🟫', mag: false, now: 12, closes: [], want: '🟫' },
  { name: 'MAG stock wins over everything', mag: true, now: 3, closes: [], want: '🟦' },
  { name: 'always under $10 → nothing', mag: false, now: 3, closes: [4, 5, 9.99], want: '' },
];
// closes are newest first; only the newest 252 count
export const squareFor = ({ mag, now, closes }) => (mag ? '🟦' : Math.max(now || 0, ...closes.slice(0, 252), 0) >= 10 ? '🟫' : '');
