// bars-15m-sync rules (pure functions, no network): which Yahoo range to ask for, which bars to keep.
const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// New York date ("2026-12-09") and minutes since midnight for a time in seconds (Yahoo) or a Date.
export function nyParts(time) {
  const date = time instanceof Date ? time : new Date(time * 1000);
  const parts = Object.fromEntries(NY.formatToParts(date).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

// Yahoo keeps 60 days of 15-minute bars: a stock never synced (or not for 50+ days) asks for all of them, otherwise the last 5 days.
export function rangeFor(lastTs, now = new Date()) {
  if (!lastTs) return '60d';
  const ageDays = (now.getTime() - new Date(lastTs).getTime()) / 86400000;
  return ageDays > 50 || Number.isNaN(ageDays) ? '60d' : '5d';
}

export const FIRST_BAR_MIN = 4 * 60, LAST_BAR_MIN = 19 * 60 + 45, SESSION_END_MIN = 20 * 60;

// Yahoo chart JSON → rows for bars_15m. Keeps bars that start 04:00-19:45 New York and have o/h/l/c, and only from finished days:
// a bar dated before today (New York), or today once it is 20:00 or later.
export function barsFromChart(symbol, chart, now = new Date()) {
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
