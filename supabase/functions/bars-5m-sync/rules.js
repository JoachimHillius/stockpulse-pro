// bars-5m-sync rules (pure functions, no network): which bars are finished, which days are kept.
// The range choice (60d the first time, 5d after) and the New York clock helper are the same as bars-15m-sync.
import { nyParts, rangeFor } from '../bars-15m-sync/rules.js';

export { rangeFor, nyParts };
export const FIRST_BAR_MIN = 4 * 60, LAST_BAR_MIN = 19 * 60 + 55, SESSION_END_MIN = 20 * 60;

// Yahoo chart JSON → every FINISHED 5-minute bar that starts 04:00-19:55 New York and has o/h/l/c.
// A bar dated before today (New York) is finished; today's only once it is 20:00 or later.
export function finishedBars(symbol, chart, now = new Date()) {
  const result = chart?.chart?.result?.[0];
  const times = result?.timestamp, q = result?.indicators?.quote?.[0];
  if (!Array.isArray(times) || !q) return [];
  const today = nyParts(now);
  const rows = [];
  for (let i = 0; i < times.length; i++) {
    const open = q.open?.[i], high = q.high?.[i], low = q.low?.[i], close = q.close?.[i];
    if ([open, high, low, close].some(v => v == null || !Number.isFinite(Number(v)))) continue;
    const when = nyParts(times[i]);
    if (when.minutes < FIRST_BAR_MIN || when.minutes > LAST_BAR_MIN) continue;
    const finished = when.date < today.date || (when.date === today.date && today.minutes >= SESSION_END_MIN);
    if (!finished) continue;
    const volume = q.volume?.[i];
    rows.push({ symbol, ts: new Date(times[i] * 1000).toISOString(), o: Number(open), h: Number(high), l: Number(low), c: Number(close), v: volume == null ? null : Math.round(Number(volume)) });
  }
  return rows;
}

// Only the days the database asked for (keepDays = ["2026-12-08", …], New York dates) are saved; everything else is dropped to keep the table small.
export function keepBars(rows, keepDays) {
  const keep = new Set(Array.isArray(keepDays) ? keepDays : []);
  return rows.filter(row => keep.has(nyParts(new Date(row.ts)).date));
}
