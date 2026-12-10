// STEP 169: "next 3-5 days" meter for the MAG 7+ stocks.
// Pure functions (no network, no DB) so the edge function, the backtest and the tests share one copy.

export const SYMBOLS = ['AAPL', 'AMD', 'AMZN', 'ANT', 'AVGO', 'GOOGL', 'META', 'MSFT', 'MU', 'NVDA', 'SNDK', 'SPCX', 'TSLA', 'TSM'];
export const SEMIS = ['NVDA', 'MU', 'AMD', 'AVGO', 'TSM', 'SNDK'];

// symbol_sectors raw value -> sector ETF (the sector_override "MAG 7+" label is NOT used here)
export const SECTOR_ETF = { Technology: 'XLK', Communication: 'XLC', Consumer: 'XLY', Semiconductors: 'SMH' };

export const TRAIN_END = '2023-12-31';
export const MIN_CASES = 40;
export const GREEN = { up5: 62, avg5: 1.5 };
export const RED = { up5: 42, avg5: -1.0 };

export const SIGNALS = {
  A_semi_above200: 'Pullback (semis, above 200-day)',
  A_semi_below200: 'Pullback (semis, below 200-day)',
  A_other_above200: 'Pullback (others, above 200-day)',
  A_other_below200: 'Pullback (others, below 200-day)',
  B_drop10: 'Sharp drop 10-15% in 6 days',
  B_drop15: 'Sharp drop over 15% in 6 days',
  C_oilDown: 'Oil down over 5% in 5 days',
  C_oilUp: 'Oil up over 5% in 5 days',
  D_sectorDown: 'Sector down 3%+ in 5 days',
  D_sectorUp: 'Sector up 3%+ in 5 days',
  E_marketDown: 'SPY and QQQ both down 2%+ in 5 days',
  E_marketUp: 'SPY and QQQ both up 2%+ in 5 days',
  E_vixHigh: 'VIX 25 or higher',
  E_vixJump: 'VIX up 25%+ in 5 days',
  F_below50: 'Below the 50-day average',
  F_below100: 'Below the 100-day average',
  F_below200: 'Below the 200-day average',
  F_aboveAll: 'Above the 50, 100 and 200-day averages',
  G_hammer: 'Hammer candle',
  G_bullEngulf: 'Bullish engulfing candle',
  G_bearEngulf: 'Bearish engulfing candle',
  G_doji: 'Doji candle',
};

export const groupOf = (sym) => (SEMIS.includes(sym) ? 'semis' : sym === 'TSLA' ? 'tsla' : 'others');

const pct = (a, b) => (a && b ? (a / b - 1) * 100 : null);

export function sma(closes, i, n) {
  if (i < n - 1) return null;
  let sum = 0;
  for (let k = i - n + 1; k <= i; k++) sum += closes[k];
  return sum / n;
}

// Wilder RSI for every bar (null until 14 bars exist)
export function rsiSeries(closes, n = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= n) return out;
  let gain = 0, loss = 0;
  for (let k = 1; k <= n; k++) {
    const d = closes[k] - closes[k - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= n; loss /= n;
  out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let k = n + 1; k < closes.length; k++) {
    const d = closes[k] - closes[k - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
    out[k] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

// bars: [{date:'YYYY-MM-DD', o, h, l, c}] oldest first. Returns the candle name or ''.
export function candleOf(bars, i) {
  const bar = bars[i], prev = bars[i - 1];
  if (!bar) return '';
  const range = bar.h - bar.l, body = Math.abs(bar.c - bar.o);
  if (!(range > 0)) return '';
  const upper = bar.h - Math.max(bar.o, bar.c), lower = Math.min(bar.o, bar.c) - bar.l;
  if (prev && prev.c < prev.o && bar.c > bar.o && bar.o <= prev.c && bar.c >= prev.o) return 'bullEngulf';
  if (prev && prev.c > prev.o && bar.c < bar.o && bar.o >= prev.c && bar.c <= prev.o) return 'bearEngulf';
  if (body <= 0.1 * range) return 'doji';
  if (lower >= 2 * body && upper <= 0.1 * range) return 'hammer';
  return '';
}

// ctx maps: {uso, sector, spy, qqq, vix} each = Map(date -> close). The stock's own dates drive "5 days ago".
export function factsAt(sym, bars, i, closes, rsi, ctx) {
  const c = closes[i];
  const back = (k) => (i - k >= 0 ? bars[i - k].date : null);
  const move5 = (map) => {
    const now = map && map.get(bars[i].date), then = map && map.get(back(5));
    return now && then ? pct(now, then) : null;
  };
  const dayMove = (map) => {
    const now = map && map.get(bars[i].date), then = map && map.get(back(1));
    return now && then ? pct(now, then) : null;
  };
  let low60 = Infinity;
  for (let k = Math.max(0, i - 59); k <= i; k++) low60 = Math.min(low60, bars[k].l);
  const sma50 = sma(closes, i, 50), sma100 = sma(closes, i, 100), sma200 = sma(closes, i, 200);
  return {
    price: c,
    rsi: rsi[i],
    nearLow60: i >= 59 ? pct(c, low60) : null,
    move6: i >= 6 ? pct(c, closes[i - 6]) : null,
    move1: i >= 1 ? pct(c, closes[i - 1]) : null,
    move5: i >= 5 ? pct(c, closes[i - 5]) : null,
    sma50, sma100, sma200,
    d50: sma50 ? pct(c, sma50) : null,
    d100: sma100 ? pct(c, sma100) : null,
    d200: sma200 ? pct(c, sma200) : null,
    oil5: move5(ctx.uso),
    sector1: dayMove(ctx.sector), sector5: move5(ctx.sector),
    spy1: dayMove(ctx.spy), spy5: move5(ctx.spy),
    qqq1: dayMove(ctx.qqq), qqq5: move5(ctx.qqq),
    vix: ctx.vix ? ctx.vix.get(bars[i].date) ?? null : null,
    vix5: move5(ctx.vix),
    candle: candleOf(bars, i),
    semis: SEMIS.includes(sym),
  };
}

// The list of signal names that are ON for these facts.
export function flagsOf(f) {
  const on = [];
  const pull = f.nearLow60 !== null && f.nearLow60 <= 3 && f.rsi !== null && f.rsi < 40;
  if (pull && f.sma200 !== null) {
    const above = f.price >= f.sma200;
    on.push(`A_${f.semis ? 'semi' : 'other'}_${above ? 'above' : 'below'}200`);
  }
  if (f.move6 !== null && f.move6 < -15) on.push('B_drop15');
  else if (f.move6 !== null && f.move6 <= -10) on.push('B_drop10');
  if (f.oil5 !== null && f.oil5 < -5) on.push('C_oilDown');
  if (f.oil5 !== null && f.oil5 > 5) on.push('C_oilUp');
  if (f.sector5 !== null && f.sector5 <= -3) on.push('D_sectorDown');
  if (f.sector5 !== null && f.sector5 >= 3) on.push('D_sectorUp');
  if (f.spy5 !== null && f.qqq5 !== null && f.spy5 <= -2 && f.qqq5 <= -2) on.push('E_marketDown');
  if (f.spy5 !== null && f.qqq5 !== null && f.spy5 >= 2 && f.qqq5 >= 2) on.push('E_marketUp');
  if (f.vix !== null && f.vix >= 25) on.push('E_vixHigh');
  if (f.vix5 !== null && f.vix5 >= 25) on.push('E_vixJump');
  if (f.d50 !== null && f.d50 < 0) on.push('F_below50');
  if (f.d100 !== null && f.d100 < 0) on.push('F_below100');
  if (f.d200 !== null && f.d200 < 0) on.push('F_below200');
  if (f.d50 !== null && f.d100 !== null && f.d200 !== null && f.d50 > 0 && f.d100 > 0 && f.d200 > 0) on.push('F_aboveAll');
  if (f.candle === 'hammer') on.push('G_hammer');
  if (f.candle === 'bullEngulf') on.push('G_bullEngulf');
  if (f.candle === 'bearEngulf') on.push('G_bearEngulf');
  if (f.candle === 'doji') on.push('G_doji');
  return on;
}

// What happened next (needs 5 later bars). Returns null for the newest bars.
export function outcomeAt(bars, i) {
  if (i + 5 >= bars.length) return null;
  const c = bars[i].c;
  let high3 = 0;
  for (let k = 1; k <= 3; k++) high3 = Math.max(high3, bars[i + k].h);
  return {
    ret3: pct(bars[i + 3].c, c),
    ret5: pct(bars[i + 5].c, c),
    reach: pct(high3, c),
  };
}

// One row per symbol per day: {sym, date, flags, ret3, ret5, reach}
export function buildEvents(sym, bars, ctx) {
  const closes = bars.map((bar) => bar.c);
  const rsi = rsiSeries(closes);
  const rows = [];
  for (let i = 60; i < bars.length - 5; i++) {
    const facts = factsAt(sym, bars, i, closes, rsi, ctx);
    const out = outcomeAt(bars, i);
    if (!out) continue;
    rows.push({ sym, date: bars[i].date, flags: flagsOf(facts), ...out });
  }
  return rows;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Summary of a set of event rows
export function statsOf(rows) {
  const n = rows.length;
  if (!n) return { n: 0, up3: null, up5: null, avg3: null, avg5: null, reach3: null, reach5: null, reachMed: null };
  const share = (test) => (rows.filter(test).length / n) * 100;
  const mean = (key) => rows.reduce((sum, r) => sum + r[key], 0) / n;
  return {
    n,
    up3: share((r) => r.ret3 > 0), up5: share((r) => r.ret5 > 0),
    avg3: mean('ret3'), avg5: mean('ret5'),
    reach3: share((r) => r.reach >= 3), reach5: share((r) => r.reach >= 5),
    reachMed: median(rows.map((r) => r.reach)),
  };
}

export const splitTrainTest = (rows) => ({
  train: rows.filter((r) => r.date <= TRAIN_END),
  test: rows.filter((r) => r.date > TRAIN_END),
});

// A signal "counts" only when it has enough out-of-sample cases
export function countedSignals(rows) {
  const { test } = splitTrainTest(rows);
  const counted = {};
  for (const name of Object.keys(SIGNALS)) {
    const mine = test.filter((r) => r.flags.includes(name));
    if (mine.length >= MIN_CASES) counted[name] = true;
  }
  return counted;
}

// Light for a stats object (test period). n < MIN_CASES -> no light.
export function lightOfStats(stats) {
  if (!stats || stats.n < MIN_CASES) return 'orange';
  if (stats.up5 >= GREEN.up5 && stats.avg5 >= GREEN.avg5) return 'green';
  if (stats.up5 <= RED.up5 || stats.avg5 <= RED.avg5) return 'red';
  return 'orange';
}

// Meter for today's active signals: the biggest set of counted signals that still has MIN_CASES test cases.
export function meterFor(activeFlags, rows) {
  const { test } = splitTrainTest(rows);
  const counted = countedSignals(rows);
  const usable = activeFlags.filter((name) => counted[name]).slice(0, 8);
  if (!usable.length) return { light: 'orange', used: [], stats: null, why: 'no tested signal is active' };
  let best = null;
  for (let mask = 1; mask < 1 << usable.length; mask++) {
    const names = usable.filter((_, k) => mask & (1 << k));
    const hit = test.filter((r) => names.every((name) => r.flags.includes(name)));
    if (hit.length < MIN_CASES) continue;
    if (!best || names.length > best.names.length || (names.length === best.names.length && hit.length > best.hit.length)) {
      best = { names, hit };
    }
  }
  if (!best) return { light: 'orange', used: [], stats: null, why: 'not enough data' };
  const stats = statsOf(best.hit);
  const trainStats = statsOf(splitTrainTest(rows).train.filter((r) => best.names.every((name) => r.flags.includes(name))));
  return { light: lightOfStats(stats), used: best.names, stats, trainStats, why: '' };
}

export const meterPos = (stats) => (stats ? Math.round(Math.max(0, Math.min(1, stats.up5 / 100)) * 100) : 50);

const signed = (x, digits = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(digits)}`;

// Bearish things worth a look when the light is orange or red. `extras` = {badHeadlines}
export function checkList(f, extras = {}) {
  const items = [];
  if (f.oil5 !== null && f.oil5 > 5) items.push(`Oil ${signed(f.oil5, 0)}% this week`);
  if (f.sector5 !== null && f.sector5 <= -3) items.push(`${extras.sectorName || 'Sector'} ${signed(f.sector5)}% in 5 days`);
  if (f.d200 !== null && f.d200 < 0) items.push('below the 200-day');
  else if (f.d100 !== null && f.d100 < 0) items.push('below the 100-day');
  else if (f.d50 !== null && f.d50 < 0) items.push('below the 50-day');
  if (f.spy5 !== null && f.qqq5 !== null && f.spy5 <= -2 && f.qqq5 <= -2) items.push(`market ${signed(Math.min(f.spy5, f.qqq5))}% in 5 days`);
  if (f.vix !== null && f.vix >= 25) items.push(`VIX ${f.vix.toFixed(0)}`);
  else if (f.vix5 !== null && f.vix5 >= 25) items.push(`VIX ${signed(f.vix5, 0)}% in 5 days`);
  if (f.candle === 'bearEngulf') items.push('bearish engulfing candle');
  if (extras.badHeadlines >= 2) items.push(`${extras.badHeadlines} negative headlines`);
  return items;
}

// Short "why" for the Telegram text: biggest facts behind the signals
export function whyOf(f) {
  const bits = [];
  if (f.move6 !== null && f.move6 <= -10) bits.push(`down ${Math.abs(f.move6).toFixed(0)}% in 6d`);
  if (f.rsi !== null && f.rsi < 40) bits.push(`RSI ${f.rsi.toFixed(0)}`);
  if (f.oil5 !== null && Math.abs(f.oil5) > 5) bits.push(`oil ${signed(f.oil5, 0)}%`);
  if (f.sector5 !== null && Math.abs(f.sector5) >= 3) bits.push(`sector ${signed(f.sector5, 0)}%`);
  if (f.d200 !== null && f.d200 < 0) bits.push('below 200-day');
  if (f.vix !== null && f.vix >= 25) bits.push(`VIX ${f.vix.toFixed(0)}`);
  return bits.slice(0, 4).join(', ');
}

export const LIGHT_ICON = { green: '🟢', red: '🔴', orange: '🟠' };

// Telegram text. `etf` = ETF names, `reachUsd` = median bounce in $
export function telegramText({ sym, light, stats, reachUsd, why, etf }) {
  const arrow = light === 'green' ? '↑' : '↓';
  const lines = [
    `${LIGHT_ICON[light]} ${sym} ${arrow} next 3–5 days — ${Math.round(stats.up5)}% (n=${stats.n})`,
  ];
  const second = [];
  if (reachUsd !== null && reachUsd !== undefined) second.push(`bounce reach +$${Math.round(reachUsd)}`);
  if (why) second.push(`why: ${why}`);
  if (second.length) lines.push(second.join(' | '));
  if (etf) lines.push(`ETF: ${etf}`);
  return lines.join('\n');
}

// Which ET check windows exist (minutes after midnight, 9:45 and 15:45, +/- 14 minutes)
export const CHECK_SLOTS = [{ name: '9:45 AM', at: 9 * 60 + 45 }, { name: '3:45 PM', at: 15 * 60 + 45 }];
export function slotNow(minutesET) {
  return CHECK_SLOTS.find((s) => minutesET >= s.at && minutesET < s.at + 15) || null;
}

// Send only when the light changed to green/red compared to the last one sent. One per stock/day/direction.
export function shouldSend({ light, lastSent, sentToday }) {
  if (light !== 'green' && light !== 'red') return false;
  if (lastSent && lastSent === light) return false;
  if (sentToday && sentToday.includes(light)) return false;
  return true;
}
