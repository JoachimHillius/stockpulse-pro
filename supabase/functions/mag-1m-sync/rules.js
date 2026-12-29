// mag-1m-sync rules (pure functions, no network): Yahoo chart JSON -> 1-minute candles.
// Every candle Yahoo gives (pre-market, regular and after-hours) is kept; the only ones skipped are empty ones (a missing or non-positive o/h/l/c).
export const RANGES = ['1d', '7d'];

// the range comes from the request body; anything else means a normal one-day run
export function rangeOf(body) {
  return RANGES.includes(body?.range) ? body.range : '1d';
}

export function candles(symbol, chart) {
  const result = chart?.chart?.result?.[0];
  const times = result?.timestamp, quote = result?.indicators?.quote?.[0];
  if (!Array.isArray(times) || !quote) return [];
  const rows = [];
  for (let i = 0; i < times.length; i++) {
    const open = quote.open?.[i], high = quote.high?.[i], low = quote.low?.[i], close = quote.close?.[i];
    if ([open, high, low, close].some(v => v == null || !Number.isFinite(Number(v)) || Number(v) <= 0)) continue;
    const volume = quote.volume?.[i];
    rows.push({ symbol, ts: new Date(times[i] * 1000).toISOString(), o: Number(open), h: Number(high), l: Number(low), c: Number(close), v: volume == null ? 0 : Math.round(Number(volume)) });
  }
  return rows;
}
