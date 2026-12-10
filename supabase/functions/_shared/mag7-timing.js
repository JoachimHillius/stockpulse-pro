// "Best time": the 30-minute windows (4:00 AM – 8:00 PM New York) in which a stock usually moves the most.
// Pure math plus the fetch/save steps, kept out of index.ts so the tests can run them without a network.
import { isUsTradingDay, isUsHalfDay } from './market-days.ts';
import { YAHOO_UA } from './yahoo.ts';

export const DAYS = 60;
export const MIN_DAYS = 40;   // a window seen on fewer days (thin premarket) is not ranked
const FIRST_MINUTE = 4 * 60, LAST_MINUTE = 20 * 60, WINDOW = 30;
const OPEN = 9 * 60 + 30, CLOSE = 16 * 60, HALF_DAY_CLOSE = 13 * 60;

const NEW_YORK = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// Asking Intl for every one of ~11,000 bars used up the server's CPU limit. The distance to UTC only changes on a whole
// hour (the clock change), so it is looked up once per hour and reused.
const HOUR = 3600000, offsets = new Map();
export function newYorkTime(milliseconds) {
  const hour = Math.floor(milliseconds / HOUR);
  let offset = offsets.get(hour);
  if (offset === undefined) {
    const part = Object.fromEntries(NEW_YORK.formatToParts(new Date(hour * HOUR)).map((p) => [p.type, Number(p.value)]));
    offset = Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute) - hour * HOUR;
    offsets.set(hour, offset);
  }
  const local = new Date(milliseconds + offset);
  return { date: local.toISOString().slice(0, 10), minute: local.getUTCHours() * 60 + local.getUTCMinutes() };
}
const clock = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
const average = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
function median(values) {
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Yahoo chart result → { date: [bars of that New York day, in time order] }
function barsByDay(chart) {
  const quote = chart?.indicators?.quote?.[0] || {}, days = {};
  (chart?.timestamp || []).forEach((seconds, i) => {
    const bar = { open: quote.open?.[i], high: quote.high?.[i], low: quote.low?.[i], close: quote.close?.[i], volume: quote.volume?.[i] || 0 };
    if ([bar.open, bar.high, bar.low, bar.close].some((v) => !(v > 0))) return;
    const { date, minute } = newYorkTime(seconds * 1000);
    (days[date] ||= []).push({ ...bar, minute });
  });
  return days;
}

// The last DAYS full sessions with their previous close. Holidays and half days are left out; today counts only after 8 PM.
export function sessionsOf(chart, now = Date.now()) {
  const days = barsByDay(chart), today = newYorkTime(now), sessions = [];
  let previousClose = chart?.meta?.chartPreviousClose;
  for (const date of Object.keys(days).sort()) {
    if (!isUsTradingDay(date)) continue;
    const half = isUsHalfDay(date), finished = date < today.date || (date === today.date && today.minute >= LAST_MINUTE);
    if (!half && finished && previousClose > 0) sessions.push({ date, previousClose, bars: days[date].filter((b) => b.minute >= FIRST_MINUTE && b.minute < LAST_MINUTE) });
    const regular = days[date].filter((b) => b.minute >= OPEN && b.minute < (half ? HALF_DAY_CLOSE : CLOSE));
    if (regular.length) previousClose = regular.at(-1).close;
  }
  return sessions.slice(-DAYS);
}

// Every window with at least one bar, unranked.
export function windowStats(sessions) {
  const windows = [];
  const dayVolume = sessions.map((s) => s.bars.reduce((sum, b) => sum + b.volume, 0));
  for (let start = FIRST_MINUTE; start < LAST_MINUTE; start += WINDOW) {
    const moves = []; let up = 0, volume = 0, allVolume = 0;
    sessions.forEach((session, i) => {
      const bars = session.bars.filter((b) => b.minute >= start && b.minute < start + WINDOW);
      if (!bars.length) return;
      moves.push((Math.max(...bars.map((b) => b.high)) - Math.min(...bars.map((b) => b.low))) / session.previousClose * 100);
      if (bars.at(-1).close > bars[0].open) up++;
      volume += bars.reduce((sum, b) => sum + b.volume, 0);
      allVolume += dayVolume[i];
    });
    if (!moves.length) continue;
    windows.push({
      window_start: clock(start), window_end: clock(start + WINDOW), avg_move_pct: round(average(moves), 3), median_move_pct: round(median(moves), 3),
      up_pct: round(up / moves.length * 100, 1),
      // no volume reported for the window = unknown, not "0%"
      vol_share: volume > 0 ? round(volume / allVolume * 100, 1) : null,
      days: moves.length,
    });
  }
  return windows;
}

// Ranked by the typical (median) day: a few earnings evenings lift an average a lot and the median hardly at all.
// Yahoo sends no volume outside regular hours, so bad prints there cannot be told apart by volume: a premarket or
// after-hours window that "typically" moves more than twice as much as the opening half hour is treated as bad data.
export function topWindows(sessions) {
  const windows = windowStats(sessions);
  const opening = windows.find((w) => w.window_start === clock(OPEN))?.median_move_pct ?? 0;
  const regular = (w) => w.window_start >= clock(OPEN) && w.window_start < clock(CLOSE);
  return windows
    .filter((w) => w.days >= MIN_DAYS && (regular(w) || w.median_move_pct <= 2 * opening))
    .sort((a, b) => b.median_move_pct - a.median_move_pct || b.avg_move_pct - a.avg_move_pct || a.window_start.localeCompare(b.window_start))
    .slice(0, 5)
    .map((w, i) => ({ rank: i + 1, ...w }));
}

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// 5-minute bars incl. premarket and after-hours. "Too Many Requests" waits longer each time, on the other Yahoo host.
export async function fetchChart(symbol, { fetchImpl = fetch, sleep = pause, tries = 4 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const host = attempt % 2 ? 'query2' : 'query1';
    const response = await fetchImpl(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=60d&includePrePost=true`,
      { headers: { 'User-Agent': YAHOO_UA }, signal: AbortSignal.timeout(15000) });
    if (response.status === 429) {
      if (attempt < tries - 1) await sleep(4000 * 2 ** attempt);
      continue;
    }
    if (!response.ok) throw new Error(`Yahoo answered ${response.status}`);
    const chart = (await response.json())?.chart?.result?.[0];
    if (!chart) throw new Error('Yahoo sent no data');
    return chart;
  }
  throw new Error('Yahoo rate limit');
}

// ONE stock: fetch, work out, save. A stock that fails, or has too little history, keeps the rows it already has.
// dry = work out, save nothing.
export async function runStock(supa, symbol, { dry = false, now = Date.now(), fetchImpl, sleep = pause } = {}) {
  try {
    const sessions = sessionsOf(await fetchChart(symbol, { fetchImpl, sleep, tries: 3 }), now);
    if (sessions.length < MIN_DAYS) return { symbol, skipped: `only ${sessions.length} full days of data` };
    const top = topWindows(sessions);
    if (!dry) {
      if (top.length) {
        const computedAt = new Date(now).toISOString();
        const { error } = await supa.from('mag7_timing').upsert(top.map((w) => ({ symbol, ...w, computed_at: computedAt })), { onConflict: 'symbol,rank' });
        if (error) throw new Error('save failed: ' + error.message);
      }
      const { error } = await supa.from('mag7_timing').delete().eq('symbol', symbol).gte('rank', top.length + 1);
      if (error) throw new Error('cleanup failed: ' + error.message);
    }
    return { symbol, windows: top };
  } catch (e) {
    return { symbol, skipped: String(e?.message || e) };
  }
}

// The whole list, one stock per call to the server (each call has its own CPU limit), one after the other.
// A call that dies is tried once more; whatever happens, the next stock still runs.
export async function runAll(symbols, callStock, { sleep = pause, deadline = 110000 } = {}) {
  const startedAt = Date.now(), results = {}, skipped = {};
  for (const [i, symbol] of symbols.entries()) {
    if (Date.now() - startedAt > deadline) { skipped[symbol] = 'out of time'; continue; }
    if (i) await sleep(1500);
    let outcome;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { outcome = await callStock(symbol); break; }
      catch (e) { outcome = { skipped: String(e?.message || e) }; if (!attempt) await sleep(3000); }
    }
    if (outcome?.windows) results[symbol] = outcome.windows;
    else skipped[symbol] = outcome?.skipped || 'no answer';
  }
  return { results, skipped };
}
