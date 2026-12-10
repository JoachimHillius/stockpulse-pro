// STEP 169: tier square on Telegram messages. 🟦 = MAG 7+ (the "mag7" list in sp_compare, same as JR_MAG in the page),
// 🟫 = large cap (price $10 or more — the app's own rule in sp_watch_universe / sp_live_candidates), small cap = no square.
// The lists live ONLY in the database (SQL function tg_tier in 20261214_next_day_outlook.sql); this file only reads the message text.
// The text rules below are the same as the SQL function tg_add_tier (a shared case table checks both: tests/lib/tier-cases.mjs).

export const MAG_SQUARE = '🟦';
export const LARGE_SQUARE = '🟫';

// words that can open a message in capitals without being a ticker (some ARE tickers: NOW, ALL, IT ...)
export const NOT_TICKERS = ['STOP', 'WATCH', 'NEW', 'NEWS', 'TEST', 'CHECK', 'NEAR', 'ALERT', 'FOMC', 'CPI', 'FED', 'GDP', 'OMEN', 'ETF', 'SPX', 'XSP', 'NOW', 'ALL', 'FOR', 'IT', 'SO', 'BIG', 'TOP', 'LOW', 'HIGH'];

// the ticker a line is about: its first word after any emoji, numbering, HTML tags and "WATCH"; null when it has none
export function lineSymbol(line) {
  const plain = String(line).replace(/<[^>]*>/g, '').replace(/^\s*🌅 PRE \d{1,2}:\d{2} — /u, '')   // STEP 177: the premarket prefix is not a ticker
    .replace(/^[^A-Za-z$]*(WATCH\s+)?/, '');
  const match = plain.match(/^\$?([A-Z]{1,5}(?:\.[A-Z])?)(?=$|[\s—:+·,\-–])/);
  return match && !NOT_TICKERS.includes(match[1]) ? match[1] : null;
}

// the tickers that need a tier lookup for this text
export function candidateSymbols(text) {
  return [...new Set(String(text).split('\n').map(lineSymbol).filter(Boolean))];
}

const hasSquare = (line) => /(🟦|🟫)\s*$/.test(line);

// squareOf(sym) -> '🟦' | '🟫' | ''. One symbol in the message: only its first line gets the square. Several: each symbol's line.
export function addTierToText(text, squareOf) {
  const lines = String(text).split('\n');
  const found = lines.map(lineSymbol);
  const distinct = new Set(found.filter(Boolean));
  const firstIndex = found.findIndex(Boolean);
  return lines.map((line, i) => {
    const sym = found[i];
    if (!sym || (distinct.size === 1 && i !== firstIndex) || hasSquare(line)) return line;
    const square = squareOf(sym);
    return square ? `${line.replace(/\s+$/, '')}  ${square}` : line;
  }).join('\n');
}
