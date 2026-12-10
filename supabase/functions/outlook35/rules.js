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
export const BLUE = { up5: 57 }, ORANGE = { up5: 48 };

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


// ══ STEP 170: candle size and shape, named candles, context, sequences, Single Pattern, conviction ══
const mean = (xs) => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const body = (bar) => Math.abs(bar.c - bar.o);

// Size and shape of bar i, measured against this stock's own previous 20 days (body) and ATR(14) (range). null when the bar has no range.
export function candleMetrics(bars, i) {
  const bar = bars[i];
  if (!bar) return null;
  const range = bar.h - bar.l;
  if (!(range > 0)) return null;
  const avgBody = i >= 20 ? mean(bars.slice(i - 20, i).map(body)) : null;
  let atr = null;
  if (i >= 14) {
    let sum = 0;
    for (let k = i - 13; k <= i; k++) sum += Math.max(bars[k].h - bars[k].l, Math.abs(bars[k].h - bars[k - 1].c), Math.abs(bars[k].l - bars[k - 1].c));
    atr = sum / 14;
  }
  const size = body(bar);
  return {
    green: bar.c >= bar.o,
    bodyX: avgBody > 0 ? size / avgBody : null,
    rangeAtr: atr > 0 ? range / atr : null,
    bodyPct: size / range,
    upper: (bar.h - Math.max(bar.o, bar.c)) / range,
    lower: (Math.min(bar.o, bar.c) - bar.l) / range,
    closePos: (bar.c - bar.l) / range,
  };
}

export const SIZE_BUCKETS = ['small', 'normal', 'large', 'vlarge'];
export const sizeBucket = (bodyX) => (bodyX < 0.5 ? 'small' : bodyX > 2.5 ? 'vlarge' : bodyX > 1.5 ? 'large' : 'normal');

// Named candle types (several can be true at once, e.g. a doji with a long upper wick)
export function namedTypes(m) {
  if (!m) return [];
  const out = [];
  if (m.bodyPct >= 0.85) out.push(m.green ? 'fullGreen' : 'fullRed');
  if (m.upper >= 0.5) out.push('upperWick');
  if (m.lower >= 0.5) out.push('lowerWick');
  if (m.bodyPct >= 0.3 && m.bodyPct <= 0.6 && Math.abs(m.upper - m.lower) <= 0.2) out.push('spinning');
  if (m.bodyPct <= 0.1) out.push('doji');
  return out;
}
export const NAMED_LABEL = { fullGreen: 'full green', fullRed: 'full red', upperWick: 'long upper wick', lowerWick: 'long lower wick', spinning: '50/50 candle', doji: 'doji' };
// these have no direction of their own: the data decides, per context (and so do full green / full red)
export const CONTEXT_TYPES = ['upperWick', 'spinning', 'doji', 'fullGreen', 'fullRed'];

export const CTX_LABEL = {
  loc_low60: 'at the 60-day low', loc_high60: 'at the 60-day high', loc_mid: 'mid-range',
  rsi_lt30: 'RSI under 30', rsi_30_40: 'RSI 30-40', rsi_40_60: 'RSI 40-60', rsi_60_70: 'RSI 60-70', rsi_gt70: 'RSI over 70',
  ma50_above: 'above the 50-day', ma50_below: 'below the 50-day', ma100_above: 'above the 100-day', ma100_below: 'below the 100-day', ma200_above: 'above the 200-day', ma200_below: 'below the 200-day',
  touch50: 'touching the 50-day', far50: 'far above the 50-day', hot: 'RSI over 70 and far above the 50-day',
  sector_up: 'sector up in 5 days', sector_down: 'sector down in 5 days', oil_up: 'oil up over 5%', oil_down: 'oil down over 5%', mkt_up: 'SPY and QQQ up in 5 days', mkt_down: 'SPY and QQQ down in 5 days',
  after_bigRed: 'after a large red candle', after_bigGreen: 'after a large green candle',
};

// The context tags that are true for this day
export function contextTags(f) {
  const tags = [];
  if (f.nearLow60 !== null && f.nearLow60 <= 3) tags.push('loc_low60');
  else if (f.nearHigh60 !== null && f.nearHigh60 !== undefined && f.nearHigh60 <= 3) tags.push('loc_high60');
  else if (f.nearLow60 !== null) tags.push('loc_mid');
  if (f.rsi !== null) tags.push(f.rsi < 30 ? 'rsi_lt30' : f.rsi < 40 ? 'rsi_30_40' : f.rsi < 60 ? 'rsi_40_60' : f.rsi < 70 ? 'rsi_60_70' : 'rsi_gt70');
  for (const [key, d] of [['50', f.d50], ['100', f.d100], ['200', f.d200]]) if (d !== null && d !== undefined) tags.push(`ma${key}_${d >= 0 ? 'above' : 'below'}`);
  if (f.d50 !== null && f.d50 !== undefined) {
    if (Math.abs(f.d50) <= 1) tags.push('touch50');
    if (f.d50 >= 10) tags.push('far50');
    if (f.d50 >= 10 && f.rsi !== null && f.rsi > 70) tags.push('hot');
  }
  if (f.sector5 !== null && f.sector5 !== undefined) tags.push(f.sector5 > 0 ? 'sector_up' : 'sector_down');
  if (f.oil5 !== null && f.oil5 !== undefined) { if (f.oil5 > 5) tags.push('oil_up'); else if (f.oil5 < -5) tags.push('oil_down'); }
  if (f.spy5 !== null && f.qqq5 !== null && f.spy5 !== undefined) { if (f.spy5 > 0 && f.qqq5 > 0) tags.push('mkt_up'); else if (f.spy5 < 0 && f.qqq5 < 0) tags.push('mkt_down'); }
  if (f.prevBig === 'red') tags.push('after_bigRed');
  if (f.prevBig === 'green') tags.push('after_bigGreen');
  return tags;
}

export const SEQ_LABEL = {
  red3: '3+ red candles in a row', green3: '3+ green candles in a row', shrinkRed: 'shrinking red bodies after a drop (selling fading)',
  bigRedInside: 'large red candle, then an inside day', bigRedDoji: 'large red candle, then a doji', bigRedHammer: 'large red candle, then a hammer', gapDownUp: 'gap down, closed above the open',
};
// Sequences over the last 3-5 days
export function sequencesAt(bars, i, m, prevM, move6) {
  const out = [];
  if (i < 5 || !m) return out;
  const red = (k) => bars[i - k].c < bars[i - k].o, green = (k) => bars[i - k].c > bars[i - k].o;
  if (red(0) && red(1) && red(2)) out.push('red3');
  if (green(0) && green(1) && green(2)) out.push('green3');
  if (red(0) && red(1) && red(2) && body(bars[i]) < body(bars[i - 1]) && body(bars[i - 1]) < body(bars[i - 2]) && move6 !== null && move6 <= -5) out.push('shrinkRed');
  const prev = bars[i - 1], bigRed = prevM && !prevM.green && prevM.bodyX !== null && prevM.bodyX > 1.5;
  if (bigRed && bars[i].h <= prev.h && bars[i].l >= prev.l) out.push('bigRedInside');
  if (bigRed && m.bodyPct <= 0.1) out.push('bigRedDoji');
  if (bigRed && m.lower >= 0.5) out.push('bigRedHammer');
  if (bars[i].o <= prev.c * 0.99 && bars[i].c > bars[i].o) out.push('gapDownUp');
  return out;
}

// The Single Pattern rules, a copy of the SQL function refresh_single_pattern (the only place the pop-up's pattern is detected).
// 'penny' = close $0.40-$10, $1M traded, 3 straight down closes before, close in the top 25% of the range, lower wick 2x body, volume over the 50-day average.
// 'large' = close $10+, $5M traded, 5 straight down closes before, doji (body up to 10% of the range), volume over the 20-day average.
// 'near' = the same without the doji: body up to 30% (red) / 20% (green) and not up 3%+ on the day. (The SQL also needs listed options; every MAG 7+ stock has them.)
// tests/suites/outlook35.mjs checks this copy on a table of cases; if the SQL rules change, change them here too.
export function singlePatternAt(bars, i) {
  if (i < 50) return null;
  const bar = bars[i], range = bar.h - bar.l, c1 = bars[i - 1].c;
  if (!(range > 0) || !(c1 > 0)) return null;
  const closeAt = (k) => bars[i - k].c, volAvg = (n) => mean(bars.slice(i - n, i).map((b) => b.v));
  const size = Math.abs(bar.c - bar.o);
  if (bar.c >= 10) {
    const down5 = closeAt(6) > closeAt(5) && closeAt(5) > closeAt(4) && closeAt(4) > closeAt(3) && closeAt(3) > closeAt(2) && closeAt(2) > closeAt(1);
    if (!(bar.c * bar.v >= 5e6) || !down5 || !(bar.v > volAvg(20))) return null;
    if (size <= 0.1 * range) return 'large';
    const bodyOk = bar.c < bar.o ? size <= 0.3 * range : size <= 0.2 * range;
    return bodyOk && bar.c < c1 * 1.03 ? 'near' : null;
  }
  if (bar.c >= 0.4 && bar.c * bar.v >= 1e6 && closeAt(4) > closeAt(3) && closeAt(3) > closeAt(2) && closeAt(2) > closeAt(1)
    && (bar.c - bar.l) / range >= 0.75 && Math.min(bar.o, bar.c) - bar.l >= 2 * Math.max(size, range * 0.05) && bar.v > volAvg(50)) return 'penny';
  return null;
}
export const PATTERN_LABEL = { large: 'Single Pattern (large)', near: 'Single Pattern (near)', penny: 'Single Pattern (penny)' };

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
    ...stepFacts(bars, i),
  };
}

function stepFacts(bars, i) {
  const m = candleMetrics(bars, i), prevM = i >= 1 ? candleMetrics(bars, i - 1) : null, c = bars[i].c;
  let high60 = 0;
  for (let k = Math.max(0, i - 59); k <= i; k++) high60 = Math.max(high60, bars[k].h);
  const move6 = i >= 6 ? pct(c, bars[i - 6].c) : null;
  return {
    bodyX: m ? m.bodyX : null, rangeAtr: m ? m.rangeAtr : null, green: m ? m.green : null, bodyPct: m ? m.bodyPct : null,
    upperPct: m ? m.upper : null, lowerPct: m ? m.lower : null, closePos: m ? m.closePos : null,
    nearHigh60: i >= 59 && high60 ? (high60 / c - 1) * 100 : null,
    named: namedTypes(m),
    prevBig: prevM && prevM.bodyX !== null && prevM.bodyX > 1.5 ? (prevM.green ? 'green' : 'red') : null,
    seq: sequencesAt(bars, i, m, prevM, move6),
    pattern: singlePatternAt(bars, i),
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
  // STEP 170 inputs (undefined on older callers = nothing added)
  if (f.pattern) on.push(`P_${f.pattern}`);
  if (f.bodyX !== null && f.bodyX !== undefined && f.green !== null) on.push(`SZ_${sizeBucket(f.bodyX)}_${f.green ? 'green' : 'red'}`);
  if (f.rangeAtr !== null && f.rangeAtr !== undefined) { if (f.rangeAtr > 1.5) on.push('RNG_wide'); else if (f.rangeAtr < 0.7) on.push('RNG_narrow'); }
  if (f.closePos !== null && f.closePos !== undefined) { if (f.closePos >= 0.8) on.push('CP_top'); else if (f.closePos <= 0.2) on.push('CP_bottom'); }
  const named = f.named || [];
  for (const type of named) if (type !== 'doji') on.push(`N_${type}`);
  const tags = named.some((type) => CONTEXT_TYPES.includes(type)) ? contextTags(f) : [];
  for (const type of named) if (CONTEXT_TYPES.includes(type)) for (const tag of tags) on.push(`X_${type}__${tag}`);
  for (const seq of f.seq || []) on.push(`Q_${seq}`);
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

// rows per signal, split train / test (one pass)
export function groupByFlag(rows) {
  const groups = {};
  for (const row of rows) {
    const side = row.date <= TRAIN_END ? 'train' : 'test';
    for (const name of row.flags) (groups[name] ||= { train: [], test: [] })[side].push(row);
  }
  return groups;
}

// A signal "counts" only when it has enough out-of-sample cases
export function countedSignals(rows, groups = groupByFlag(rows)) {
  const counted = {};
  for (const name of Object.keys(groups)) if (groups[name].test.length >= MIN_CASES) counted[name] = true;
  return counted;
}

// A TESTED, PASSING signal points up or down. The direction is chosen from the TRAIN years only (so the test years stay out-of-sample),
// and both periods need MIN_CASES cases. up: train 60%+ up in 5 days and a positive average · down: train 45% or less up.
export const PASS = { upTrain: 60, downTrain: 45 };
export function passingSignals(rows, groups = groupByFlag(rows)) {
  const out = {};
  for (const [name, g] of Object.entries(groups)) {
    if (g.train.length < MIN_CASES || g.test.length < MIN_CASES) continue;
    const tr = statsOf(g.train);
    if (tr.up5 >= PASS.upTrain && tr.avg5 > 0) out[name] = 'up';
    else if (tr.up5 <= PASS.downTrain) out[name] = 'down';
  }
  return out;
}

// Conviction of a day: how many passing signals agree. kBucket 4 means "4 or more".
export const convictionKey = (dir, k) => `${dir}${Math.min(k, 4)}`;

// Every signal belongs to one family; a family is one vote, however many of its signals are on (a doji with 3 context flags is ONE candle vote).
export const FAMILY_ORDER = ['setup', 'oil', 'sector', 'market', 'moving averages', 'candle', 'sequence', 'Single Pattern'];
export function familyOf(name) {
  const prefix = name.split('_')[0];   // 'CP' (close position) is a candle, not oil
  if (prefix === 'A' || prefix === 'B') return 'setup';
  if (prefix === 'C') return 'oil';
  if (prefix === 'D') return 'sector';
  if (prefix === 'E') return 'market';
  if (prefix === 'F') return 'moving averages';
  if (prefix === 'Q') return 'sequence';
  if (prefix === 'P') return 'Single Pattern';
  return 'candle';   // SZ_, RNG_, CP_, N_, G_, X_
}
// A family counts once, for the direction its passing signals agree on. A family with up AND down signals counts as neither.
export function agreeing(flags, pass) {
  const votes = {};
  for (const name of flags) if (pass[name]) (votes[familyOf(name)] ||= new Set()).add(pass[name]);
  const up = [], down = [];
  for (const family of FAMILY_ORDER) {
    const dirs = votes[family];
    if (!dirs || dirs.size !== 1) continue;
    (dirs.has('up') ? up : down).push(family);
  }
  if (up.length === down.length) return { dir: null, k: 0, families: [] };
  return up.length > down.length ? { dir: 'up', k: up.length, families: up } : { dir: 'down', k: down.length, families: down };
}
export function convictionStats(rows, pass) {
  const buckets = {};
  for (const row of rows) {
    if (row.date <= TRAIN_END) continue;
    const { dir, k } = agreeing(row.flags, pass);
    if (dir) (buckets[convictionKey(dir, k)] ||= []).push(row);
  }
  return Object.fromEntries(Object.entries(buckets).map(([key, list]) => [key, statsOf(list)]));
}
// HIGH: 68%+ up (32% or less for down) with 40+ test cases · MEDIUM: the green / red meter cut-offs · LOW: everything else
export function convictionLabel(dir, stats) {
  if (!dir || !stats || stats.n < MIN_CASES) return 'LOW';
  if (dir === 'up' ? stats.up5 >= 68 : stats.up5 <= 32) return 'HIGH';
  return lightOfStats(stats) === (dir === 'up' ? 'green' : 'red') ? 'MEDIUM' : 'LOW';
}
export function convictionFor(activeFlags, rows, pass = passingSignals(rows)) {
  const { dir, k, families } = agreeing(activeFlags, pass);
  if (!dir) return { dir: null, k: 0, families: [], label: 'LOW', stats: null };
  const stats = convictionStats(rows, pass)[convictionKey(dir, k)] || null;
  return { dir, k, families, label: convictionLabel(dir, stats), stats };
}

// Light for a stats object (test period), most bullish to most bearish: green, blue, yellow, orange, red.
// n < MIN_CASES = "not enough data" = yellow. Only green and red are strong enough to send a Telegram message.
export function lightOfStats(stats) {
  if (!stats || stats.n < MIN_CASES) return 'yellow';
  if (stats.up5 >= GREEN.up5 && stats.avg5 >= GREEN.avg5) return 'green';
  if (stats.up5 <= RED.up5 || stats.avg5 <= RED.avg5) return 'red';
  if (stats.up5 >= BLUE.up5 && stats.avg5 > 0) return 'blue';
  if (stats.up5 <= ORANGE.up5 || stats.avg5 < 0) return 'orange';
  return 'yellow';
}

// Meter for today's active signals: the biggest set of counted signals that still has MIN_CASES test cases.
// The combination is chosen from the TRAIN years only (biggest set of active signals with 40+ train cases); the light then comes from that
// combination's TEST years (40+ cases, else "not enough data"). Test-year results never take part in choosing.
export function meterFor(activeFlags, rows, pass = passingSignals(rows)) {
  const groups = groupByFlag(rows);
  const trainRows = rows.filter((r) => r.date <= TRAIN_END), testRows = rows.filter((r) => r.date > TRAIN_END);
  // many signals can be active now: passing ones first, then the ones with the most train cases
  const usable = activeFlags.filter((name) => groups[name] && groups[name].train.length >= MIN_CASES)
    .sort((a, b) => (pass[b] ? 1 : 0) - (pass[a] ? 1 : 0) || groups[b].train.length - groups[a].train.length).slice(0, 8);
  if (!usable.length) return { light: 'yellow', used: [], stats: null, why: 'no tested signal is active' };
  let best = null;
  for (let mask = 1; mask < 1 << usable.length; mask++) {
    const names = usable.filter((_, k) => mask & (1 << k));
    const hit = trainRows.filter((r) => names.every((name) => r.flags.includes(name)));
    if (hit.length < MIN_CASES) continue;
    if (!best || names.length > best.names.length || (names.length === best.names.length && hit.length > best.n)) best = { names, n: hit.length };
  }
  if (!best) return { light: 'yellow', used: [], stats: null, why: 'not enough data' };
  const inCombo = (r) => best.names.every((name) => r.flags.includes(name));
  const stats = statsOf(testRows.filter(inCombo)), trainStats = statsOf(trainRows.filter(inCombo));
  if (stats.n < MIN_CASES) return { light: 'yellow', used: best.names, stats: null, trainStats, why: 'not enough data' };
  return { light: lightOfStats(stats), used: best.names, stats, trainStats, why: '' };
}

export const meterPos = (stats) => (stats ? Math.round(Math.max(0, Math.min(1, stats.up5 / 100)) * 100) : 50);

const signed = (x, digits = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(digits)}`;

// Bearish things worth a look when the light is yellow, orange or red. `extras` = {badHeadlines}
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
export function whyOf(f, usedNames = []) {
  const bits = [];
  if (f.move6 !== null && f.move6 <= -10) bits.push(`down ${Math.abs(f.move6).toFixed(0)}% in 6d`);
  if (f.rsi !== null && f.rsi < 40) bits.push(`RSI ${f.rsi.toFixed(0)}`);
  if (f.oil5 !== null && Math.abs(f.oil5) > 5) bits.push(`oil ${signed(f.oil5, 0)}%`);
  if (f.sector5 !== null && Math.abs(f.sector5) >= 3) bits.push(`sector ${signed(f.sector5, 0)}%`);
  if (f.d200 !== null && f.d200 < 0) bits.push('below 200-day');
  if (f.vix !== null && f.vix >= 25) bits.push(`VIX ${f.vix.toFixed(0)}`);
  // candle / sequence / Single Pattern signals that count toward the meter
  for (const name of usedNames) if (/^(N_|X_|Q_|P_|SZ_)/.test(name) && SIGNALS[name]) bits.push(SIGNALS[name][0].toLowerCase() + SIGNALS[name].slice(1));
  return bits.slice(0, 5).join(', ');
}

export const LIGHT_ICON = { green: '🟢', blue: '🔵', yellow: '🟡', orange: '🟠', red: '🔴' };

// Telegram text. `etf` = ETF names, `reachUsd` = median bounce in $
export function telegramText({ sym, light, stats, reachUsd, why, etf, conviction = '' }) {
  const arrow = light === 'green' ? '↑' : '↓';
  const lines = [
    `${LIGHT_ICON[light]} ${sym} ${arrow} next 3–5 days — ${Math.round(stats.up5)}% (n=${stats.n})${conviction ? ` · ${conviction}` : ''}`,
  ];
  const second = [];
  if (reachUsd !== null && reachUsd !== undefined) second.push(`bounce reach +$${Math.round(reachUsd)}`);
  if (why) second.push(`why: ${why}`);
  if (second.length) lines.push(second.join(' | '));
  if (etf) lines.push(`ETF: ${etf}`);
  return lines.join('\n');
}

// What to send now. The meter turning green/red and conviction turning HIGH both count; one message per direction (a stock that is
// green AND HIGH in the same direction gets ONE message). lastLight / lastConv = what the previous check saw ('' / 'up' / 'down' for conviction).
export function decideMessages({ light, lastLight, convLabel, convDir, lastConv, meterAllowed = true }) {
  const out = [];
  const meterDir = light === 'green' ? 'up' : light === 'red' ? 'down' : null;
  const meterNew = meterAllowed && meterDir && shouldSend({ light, lastSent: lastLight, sentToday: [] });
  const convNew = convLabel === 'HIGH' && convDir && lastConv !== convDir;
  if (meterNew) out.push({ dir: meterDir, kind: 'meter', withConviction: convLabel === 'HIGH' && convDir === meterDir });
  if (convNew && !(meterNew && meterDir === convDir)) out.push({ dir: convDir, kind: 'conviction' });
  return out;
}

// "🔥 NVDA ↑ HIGH — 3 agree: setup, oil, candle — 76% up in 5d (n=108)" (for down: "72% down in 5d")
export function convictionText({ sym, dir, k, families, stats, reachUsd, why, etf }) {
  const odds = dir === 'up' ? `${Math.round(stats.up5)}% up` : `${Math.round(100 - stats.up5)}% down`;
  const lines = [`\uD83D\uDD25 ${sym} ${dir === 'up' ? '\u2191' : '\u2193'} HIGH \u2014 ${k} agree: ${families.join(', ')} \u2014 ${odds} in 5d (n=${stats.n})`];
  const second = [];
  if (dir === 'up' && reachUsd !== null && reachUsd !== undefined) second.push(`bounce reach +$${Math.round(reachUsd)}`);
  if (why) second.push(`why: ${why}`);
  if (second.length) lines.push(second.join(' | '));
  if (etf) lines.push(`ETF: ${etf}`);
  return lines.join('\n');
}

// Which ET check windows exist (minutes after midnight: 4:05 premarket, 9:45 and 15:45; each lasts 15 minutes)
export const PREMARKET_SLOT = { name: '4:05 AM', at: 4 * 60 + 5, premarket: true };
export const CHECK_SLOTS = [PREMARKET_SLOT, { name: '9:45 AM', at: 9 * 60 + 45 }, { name: '3:45 PM', at: 15 * 60 + 45 }];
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

// labels of the STEP 170 signals
for (const bucket of ['small', 'normal', 'large', 'vlarge']) for (const color of ['green', 'red']) SIGNALS[`SZ_${bucket}_${color}`] = `${{ small: 'Small', normal: 'Normal', large: 'Large', vlarge: 'Very large' }[bucket]} ${color} body`;
SIGNALS.RNG_wide = 'Range over 1.5x ATR'; SIGNALS.RNG_narrow = 'Range under 0.7x ATR'; SIGNALS.CP_top = 'Closed in the top 20% of the range'; SIGNALS.CP_bottom = 'Closed in the bottom 20% of the range';
Object.assign(SIGNALS, { P_large: 'Single Pattern (large)', P_near: 'Single Pattern (near)', P_penny: 'Single Pattern (penny)' });
for (const [key, label] of [['fullGreen', 'Full green candle'], ['fullRed', 'Full red candle'], ['upperWick', 'Long upper wick'], ['lowerWick', 'Long lower wick'], ['spinning', '50/50 candle']]) SIGNALS[`N_${key}`] = label;
for (const [key, label] of [['upperWick', 'Long upper wick'], ['spinning', '50/50 candle'], ['doji', 'Doji'], ['fullGreen', 'Full green'], ['fullRed', 'Full red']]) for (const [tag, text] of Object.entries(CTX_LABEL)) SIGNALS[`X_${key}__${tag}`] = `${label} ${text}`;
for (const [key, label] of Object.entries(SEQ_LABEL)) SIGNALS[`Q_${key}`] = label[0].toUpperCase() + label.slice(1);


// The pop-up's "Pattern | Candle | Last 3 days" line. tone: green = bullish, red = bearish, grey = not conclusive, '' = nothing to say.
export function describeToday(f, activeFlags, pass) {
  const toneOf = (name) => (pass[name] === 'up' ? 'green' : pass[name] === 'down' ? 'red' : 'grey');
  const pattern = f.pattern ? { text: PATTERN_LABEL[f.pattern], tone: toneOf(`P_${f.pattern}`) } : { text: 'none', tone: '' };
  const named = f.named || [];
  let candle = { text: 'plain candle', tone: '' };
  if (named.length) {
    const type = named.find((t) => CONTEXT_TYPES.includes(t)) || named[0];
    const context = CONTEXT_TYPES.includes(type) ? activeFlags.find((name) => name.startsWith(`X_${type}__`) && pass[name]) : null;
    if (context) candle = { text: `${NAMED_LABEL[type]} ${CTX_LABEL[context.split('__')[1]]}`, tone: toneOf(context) };
    else candle = { text: NAMED_LABEL[type], tone: CONTEXT_TYPES.includes(type) && type !== 'fullGreen' && type !== 'fullRed' ? 'grey' : toneOf(`N_${type}`) === 'grey' ? '' : toneOf(`N_${type}`) };
  }
  const seqs = (f.seq || []).map((key) => ({ key, tone: toneOf(`Q_${key}`) }));
  const last3 = seqs.length ? { text: seqs.map((x) => SEQ_LABEL[x.key]).join(', '), tone: seqs.find((x) => x.tone === 'green' || x.tone === 'red')?.tone || 'grey' } : { text: 'nothing special', tone: '' };
  return { pattern, candle, last3 };
}

// STEP 177. Before the open there is a price but no candle, so candle shapes, named candles, sequences and Single Pattern are left out
// (a flat made-up candle would read as a doji). Everything that only needs "today's price" stays.
export const premarketFlags = (flags) => flags.filter((name) => !['candle', 'sequence', 'Single Pattern'].includes(familyOf(name)));

export const asPremarket = (text) => {
  const [first, ...rest] = String(text).split('\n');
  return [`🌅 PRE 4:05 — ${first} · premarket estimate`, ...rest].join('\n');
};

// Leverage of the Direxion single-stock ETFs (bull 2x, bear 1x). A name that is not listed gets no label.
// The same map is in index.html (ND_LEVERAGE); a test checks they match.
export const ETF_LEVERAGE = {
  TSLL: '2x', NVDU: '2x', AAPU: '2x', AMZU: '2x', MSFU: '2x', GGLL: '2x', METU: '2x', AMUU: '2x', MUU: '2x', TSMX: '2x', AVL: '2x',
  TSLS: '1x', NVDD: '1x', AAPD: '1x', AMZD: '1x', MSFD: '1x', GGLS: '1x', METD: '1x', AMDD: '1x', MUD: '1x', TSMZ: '1x', AVS: '1x',
};

// "Bull: NVDU 2x $X (+Y% pre) · Bear: NVDD 1x $X (−Y% pre)". `quotes` = price_live rows by symbol: before the open / after the close the extended price
// and its % are shown, during the session the price alone. The same rules are in index.html (_nd35Etfs).
export function etfLine(longEtf, inverseEtf, quotes = {}) {
  const one = (label, symbol) => {
    if (!symbol) return `${label}: none`;
    const name = ETF_LEVERAGE[symbol] ? `${symbol} ${ETF_LEVERAGE[symbol]}` : symbol;
    const q = quotes[symbol], extended = q && ['PRE', 'POST', 'POSTPOST'].includes(q.market_state) && Number(q.ext_price) > 0;
    const price = extended ? Number(q.ext_price) : Number(q?.price);
    if (!(price > 0)) return `${label}: ${name} (no price yet)`;
    const move = extended && q.ext_change_pct != null ? Number(q.ext_change_pct) : null;
    const tail = move === null ? '' : ` (${move >= 0 ? '+' : '−'}${Math.abs(move).toFixed(1)}% ${q.market_state === 'PRE' ? 'pre' : 'after'})`;
    return `${label}: ${name} $${price.toFixed(2)}${tail}`;
  };
  return `${one('Bull', longEtf)} · ${one('Bear', inverseEtf)}`;
}

// STEP 178. A 🟢 / 🔴 meter message needs at least one signal about the STOCK itself: oil, sector and market move every stock at once.
export const STOCK_FAMILIES = ['setup', 'candle', 'sequence', 'Single Pattern', 'moving averages'];
export const stockSpecific = (used) => (used || []).some((name) => STOCK_FAMILIES.includes(familyOf(name)));

// The messages of one stock plus the colour to remember. At 4:05 AM only HIGH conviction sends. A held-back 🟢 / 🔴 is NOT
// remembered as seen, so a later check that is allowed to send it still does.
export function messagesFor({ light, used, premarket, lastLight, convLabel, convDir, lastConv }) {
  const meterAllowed = !premarket && stockSpecific(used);
  const heldBack = (light === 'green' || light === 'red') && !meterAllowed;
  return { messages: decideMessages({ light, lastLight, convLabel, convDir, lastConv, meterAllowed }), stateLight: heldBack ? lastLight || '' : light };
}
