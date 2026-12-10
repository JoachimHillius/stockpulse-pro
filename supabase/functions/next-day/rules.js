// STEP 168: next-day outlook for the 14 MAG 7+ stocks (one pooled model) + thinkorswim option-quote upload. Plain JS so the edge function and the tests share it.
// Nothing here talks to a database or the network.
import { EVENTS } from '../xsp-spx/rules.js';

// ===== thinkorswim "Stock quote and option quote" CSV =====
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const pad2 = n => String(n).padStart(2, '0');

function splitCsvLine(line) {   // quotes keep a comma inside a value ("113,345,020")
  const cells = []; let cur = '', quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { cells.push(cur); cur = ''; } else cur += ch;
  }
  cells.push(cur);
  return cells;
}
function num(value) {   // "<empty>", "--" and blanks are "no value"; thousands commas and a % sign are dropped
  const text = String(value ?? '').replace(/[,%\s]/g, '');
  if (!text || text === '<empty>' || text === '--') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

// → { symbol, fileTime: '12/9/26 19:37:32', underlying: { last, volume, … }, expirations: [{ exp: '2026-12-09', dte, strikes: [{ strike, c: {vol, oi, bid, ask}, p: {…} }] }] }
// Throws a readable Error when the text is not a thinkorswim quote export of `symbol`.
export function parseThinkorswim(text, symbol = 'TSLA') {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  const head = /^Stock quote and option quote for ([A-Z.]+) on (.+)$/.exec((lines[0] || '').trim());
  if (!head) throw new Error('This is not a thinkorswim "StockAndOptionQuote" export.');
  if (head[1] !== symbol) throw new Error(`This file is for ${head[1]}, not ${symbol}.`);
  const out = { symbol: head[1], fileTime: head[2].trim(), underlying: {}, expirations: [] };
  const underlyingAt = lines.findIndex(l => l.trim() === 'UNDERLYING');
  if (underlyingAt >= 0) {
    const names = splitCsvLine(lines[underlyingAt + 1] || ''), values = splitCsvLine(lines[underlyingAt + 2] || '');
    names.forEach((name, i) => { if (name) out.underlying[name] = num(values[i]); });
  }
  let exp = null, cols = null;
  for (const line of lines) {
    const header = /^(\d{1,2}) ([A-Z]{3}) (\d{2})\s+\((\d+)\)/.exec(line.trim());
    if (header && MONTHS[header[2]]) {
      exp = { exp: `20${header[3]}-${pad2(MONTHS[header[2]])}-${pad2(header[1])}`, dte: Number(header[4]), strikes: [] };
      out.expirations.push(exp); cols = null; continue;
    }
    if (!exp) continue;
    const cells = splitCsvLine(line);
    const strikeAt = cells.indexOf('Strike');
    if (strikeAt >= 0) {   // the column header of this block: calls are left of "Strike", puts right of it (the columns differ between files: Gamma is not always there)
      const find = (name, from, to) => { for (let i = from; i < to; i++) if (cells[i] === name) return i; return -1; };
      const side = (from, to) => ({ vol: find('Volume', from, to), oi: find('Open.Int', from, to), bid: find('BID', from, to), ask: find('ASK', from, to) });
      cols = { strike: strikeAt, c: side(0, strikeAt), p: side(strikeAt + 1, cells.length) };
      continue;
    }
    if (!cols) continue;
    const strike = num(cells[cols.strike]);
    if (strike == null) continue;
    const read = c => ({ vol: num(cells[c.vol]) ?? 0, oi: num(cells[c.oi]) ?? 0, bid: num(cells[c.bid]), ask: num(cells[c.ask]) });
    exp.strikes.push({ strike, c: read(cols.c), p: read(cols.p) });
  }
  out.expirations = out.expirations.filter(e => e.strikes.length);
  if (!out.expirations.length) throw new Error('No option rows found in this file.');
  return out;
}

// the upload slot from the New York time of the upload ("HH:MM"): midday 11:30–12:30, afternoon 14:00–15:30, close 16:00 and later; anything else → null
export function slotOf(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number), minutes = h * 60 + m;
  if (!Number.isFinite(minutes)) return null;
  if (minutes >= 690 && minutes <= 750) return 'midday';
  if (minutes >= 840 && minutes <= 930) return 'afternoon';
  if (minutes >= 960) return 'close';
  return null;
}

const sum = (list, pick) => list.reduce((total, item) => total + (pick(item) || 0), 0);
const ratio = (top, bottom) => bottom > 0 ? Math.round(top / bottom * 1000) / 1000 : null;

export function putCall(strikes) {   // volume and open interest of one expiration (or any list of strikes)
  const callVol = sum(strikes, s => s.c.vol), putVol = sum(strikes, s => s.p.vol), callOi = sum(strikes, s => s.c.oi), putOi = sum(strikes, s => s.p.oi);
  return { callVol, putVol, callOi, putOi, pcVol: ratio(putVol, callVol), pcOi: ratio(putOi, callOi) };
}

export function topStrikes(strikes, n = 5) {   // the n strikes with the most call volume and the most put volume
  const top = side => strikes.filter(s => s[side].vol > 0).sort((a, b) => b[side].vol - a[side].vol || a.strike - b.strike).slice(0, n).map(s => ({ strike: s.strike, vol: s[side].vol, oi: s[side].oi }));
  return { calls: top('c'), puts: top('p') };
}

// The strike where option holders lose the most (= writers pay the least) if the stock settles exactly there. Ties → the lower strike.
export function maxPain(strikes) {
  let best = null;
  for (const candidate of strikes) {
    const pain = sum(strikes, s => s.c.oi * Math.max(0, candidate.strike - s.strike) + s.p.oi * Math.max(0, s.strike - candidate.strike));
    if (best == null || pain < best.pain || (pain === best.pain && candidate.strike < best.strike)) best = { strike: candidate.strike, pain };
  }
  return best ? best.strike : null;
}

// Open-interest change by strike against an earlier upload, for the expirations both files hold. `limit` biggest moves per expiration.
export function oiChange(current, previous, limit = 6) {
  const result = {};
  const before = new Map(previous.map(e => [e.exp, new Map(e.strikes.map(s => [s.strike, s]))]));
  for (const e of current) {
    const old = before.get(e.exp);
    if (!old) continue;
    const moves = [];
    for (const s of e.strikes) {
      const o = old.get(s.strike);
      if (!o) continue;
      if (s.c.oi !== o.c.oi) moves.push({ strike: s.strike, side: 'call', from: o.c.oi, to: s.c.oi, change: s.c.oi - o.c.oi });
      if (s.p.oi !== o.p.oi) moves.push({ strike: s.strike, side: 'put', from: o.p.oi, to: s.p.oi, change: s.p.oi - o.p.oi });
    }
    result[e.exp] = moves.sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.strike - b.strike).slice(0, limit);
  }
  return result;
}

// Options that expire today (the file marks them "(0)") swing the put/call volume on their own, so the headline ratio leaves them out.
const notToday = parsed => parsed.expirations.filter(e => e.dte > 0);
// What the pop-up shows per upload (small: the full strike list is stored separately). `previous` = expirations of the earlier upload, or null.
//   totalExToday: all expirations except the one expiring today · next: the next expiration after today's — its max pain and its strikes with the most volume
export function summarize(parsed, previous = null) {
  const perExp = parsed.expirations.map(e => ({ exp: e.exp, dte: e.dte, ...putCall(e.strikes), maxPain: maxPain(e.strikes) }));
  const later = notToday(parsed), next = later[0] || null, biggest = next ? topStrikes(next.strikes, 1) : { calls: [], puts: [] };
  return { last: parsed.underlying.LAST ?? parsed.underlying.Last ?? null, totalExToday: putCall(later.flatMap(e => e.strikes)), total: putCall(parsed.expirations.flatMap(e => e.strikes)), perExp,
    next: next ? { exp: next.exp, dte: next.dte, maxPain: maxPain(next.strikes), bigCall: biggest.calls[0] || null, bigPut: biggest.puts[0] || null } : null,
    oiChange: previous ? oiChange(parsed.expirations.slice(0, 2), previous) : null };
}

// ===== the prediction model =====
// One logistic model for all the stocks together. Features describe the day that just closed; the target is the night after it:
//   "open": the next open is above this close · "close": the next close is above this close.
export const FEATURES = ['bias', 'move', 'dropBig', 'dropMid', 'riseMid', 'riseBig', 'downStreak', 'upStreak', 'mon', 'tue', 'wed', 'thu', 'wk2', 'wk3', 'wk4', 'wk5', 'omenChg', 'afterHours', 'tosPc'];
export const AFTER_HOURS = 17, TOS = 18;   // columns whose weight stays 0 until there is data for them (after-hours has no history; thinkorswim needs 20 days of uploads)
export const BIG_DROP = -4;   // % — "down 4%+ → next open up 72% in 2 years" (TSLA)
const clip = (v, limit) => Math.max(-limit, Math.min(limit, v));
export const weekOfMonth = dateStr => Math.ceil(Number(dateStr.slice(8, 10)) / 7);   // days 1–7 = week 1 …
export const weekdayOf = dateStr => new Date(dateStr + 'T12:00:00Z').getUTCDay();   // 1 = Monday … 5 = Friday

// c: { move: today's % change, streakDir: 'down' | 'up' | null, streakN, weekday: 1–5, weekOfMonth: 1–5, omenChg: OMEN sentiment minus the day before (points) or null, afterHours: % or null, tosPc: or null }
export function featureVector(c) {
  const wd = c.weekday, wk = c.weekOfMonth, n = Math.min(c.streakN || 0, 6) / 3;
  return [1, clip(c.move / 3, 4), c.move <= BIG_DROP ? 1 : 0, c.move > BIG_DROP && c.move <= -2 ? 1 : 0, c.move >= 2 && c.move < 4 ? 1 : 0, c.move >= 4 ? 1 : 0,
    c.streakDir === 'down' ? n : 0, c.streakDir === 'up' ? n : 0, wd === 1 ? 1 : 0, wd === 2 ? 1 : 0, wd === 3 ? 1 : 0, wd === 4 ? 1 : 0,
    wk === 2 ? 1 : 0, wk === 3 ? 1 : 0, wk === 4 ? 1 : 0, wk >= 5 ? 1 : 0,
    c.omenChg == null ? 0 : clip(c.omenChg / 50, 2), c.afterHours == null ? 0 : clip(c.afterHours / 2, 3), c.tosPc == null ? 0 : clip(c.tosPc - 1, 2)];
}

// The run of days that ends today: 'down' = each close below the one before, 'up' = above. closes: oldest first.
export function streakOf(closes) {
  let n = 0, dir = null;
  for (let i = closes.length - 1; i > 0; i--) {
    const d = closes[i] < closes[i - 1] ? 'down' : closes[i] > closes[i - 1] ? 'up' : null;
    if (!d || (dir && d !== dir)) break;
    dir = d; n++;
  }
  return { dir, n };
}

function solve(matrix, vector) {   // Gaussian elimination with partial pivoting
  const n = vector.length, a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    if (Math.abs(a[col][col]) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col] / a[col][col];
      for (let k = col; k <= n; k++) a[r][k] -= f * a[col][k];
    }
  }
  return a.map((row, i) => Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]);
}
const sigmoid = z => 1 / (1 + Math.exp(-z));

// Ridge logistic regression by Newton steps. `off` = columns whose weight stays 0 (their data is shown but not used). The bias is not shrunk.
export function fitLogistic(X, y, { lambda = 20, off = [], iterations = 30 } = {}) {
  const p = X[0]?.length || 0, w = new Array(p).fill(0), skip = new Set(off);
  for (let it = 0; it < iterations; it++) {
    const grad = new Array(p).fill(0), hess = Array.from({ length: p }, () => new Array(p).fill(0));
    for (let i = 0; i < X.length; i++) {
      const prob = sigmoid(X[i].reduce((t, v, j) => t + v * w[j], 0)), err = prob - y[i], curv = Math.max(prob * (1 - prob), 1e-6);
      for (let j = 0; j < p; j++) {
        if (skip.has(j) || !X[i][j]) continue;
        grad[j] += err * X[i][j];
        for (let k = 0; k < p; k++) if (!skip.has(k) && X[i][k]) hess[j][k] += curv * X[i][j] * X[i][k];
      }
    }
    for (let j = 0; j < p; j++) {
      if (skip.has(j)) { hess[j][j] = 1; continue; }
      if (j > 0) { grad[j] += lambda * w[j]; hess[j][j] += lambda; }
    }
    const step = solve(hess, grad);
    let size = 0;
    for (let j = 0; j < p; j++) { if (skip.has(j)) continue; w[j] -= step[j]; size = Math.max(size, Math.abs(step[j])); }
    if (size < 1e-7) break;
  }
  return w;
}
export const predict = (w, x) => sigmoid(x.reduce((t, v, j) => t + v * w[j], 0));

// 🟢 ≥ 60% up · 🔴 ≤ 40% · 🟠 otherwise
export function lightOf(p) {
  if (p == null || !Number.isFinite(p)) return null;
  return p >= 0.6 ? 'green' : p <= 0.4 ? 'red' : 'orange';
}
export const LIGHT_ICON = { green: '🟢', red: '🔴', orange: '🟠' };
// where the needle stands on the meter (0 = far left red ↓, 50 = middle amber "undecided", 100 = far right green ↑)
export const meterPos = p => Math.round(Math.max(0, Math.min(1, p)) * 100);
const WEEKDAY_NAME = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday' };
const signed = (v, digits = 1) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(digits);

// A short reason: today's move first, then the after-hours move and the OMEN flow change whenever they are known (facts the reader wants to see,
// even while their weight is 0), then the inputs that pushed the probability the most (weight × value). Max `limit` phrases besides those facts.
export function reasonOf(w, c, limit = 3) {
  const x = featureVector(c), parts = [], facts = [];
  const push = (index, text) => { const pull = w[index] * x[index]; if (Math.abs(pull) > 0.005) parts.push({ pull: Math.abs(pull), text }); };
  const moveText = `${c.move >= 0 ? 'up' : 'down'} ${Math.abs(c.move).toFixed(1)}% today`;
  push(1, moveText);
  push(2, w[2] > 0 ? 'big drops tend to bounce' : 'big drops tend to follow through');
  push(3, `a drop of 2–4% tends to ${w[3] > 0 ? 'bounce' : 'follow through'}`);
  push(4, `a rise of 2–4% tends to ${w[4] > 0 ? 'continue' : 'fade'}`);
  push(5, `a rise of 4%+ tends to ${w[5] > 0 ? 'continue' : 'fade'}`);
  push(6, `${c.streakN} down days in a row ${w[6] > 0 ? 'tend to bounce' : 'tend to continue'}`);
  push(7, `${c.streakN} up days in a row ${w[7] > 0 ? 'tend to continue' : 'tend to fade'}`);
  [[8, 1], [9, 2], [10, 3], [11, 4]].forEach(([i, day]) => push(i, `${WEEKDAY_NAME[day]}s lean ${w[i] > 0 ? 'up' : 'down'}`));
  [[12, 2], [13, 3], [14, 4], [15, 5]].forEach(([i, wk]) => push(i, `week ${wk} of the month leans ${w[i] > 0 ? 'up' : 'down'}`));
  if (c.afterHours != null) facts.push(`after-hours ${signed(c.afterHours)}%`);
  if (c.omenChg != null) facts.push(`flow turned ${c.omenChg >= 0 ? 'bullish' : 'bearish'} (${signed(c.omenChg)})`);
  if (c.tosPc != null && w[TOS]) push(TOS, `put/call volume ${c.tosPc.toFixed(2)}`);
  const picked = parts.sort((a, b) => b.pull - a.pull).slice(0, limit).map(p => p.text);
  const ordered = [...picked.filter(t => t === moveText), ...facts, ...picked.filter(t => t !== moveText)];
  return ordered.length ? ordered.join(', ') : 'no strong signal';
}

// ===== "What's unusual" — the only things that get coloured in the pop-up =====
//   green: RSI(14) under 30 · 4+ day down streak · OMEN sentiment change +30 or more · down 4%+ today (bounce setup) · news verdict good
//   red:   RSI(14) over 70 · OMEN sentiment change −30 or less · news verdict bad
// Any input may be null (not known): that rule is then skipped. → { green: [text…], red: [text…] }
export function unusualFlags({ rsi = null, streakDir = null, streakN = 0, omenChg = null, move = null, newsVerdict = null } = {}) {
  const green = [], red = [];
  if (rsi != null && rsi < 30) green.push(`RSI ${Math.round(rsi)} (under 30)`);
  if (streakDir === 'down' && streakN >= 4) green.push(`${streakN}↓ day down streak`);
  if (omenChg != null && omenChg >= 30) green.push(`flow ${signed(omenChg, 0)}`);
  if (move != null && move <= -4) green.push(`down ${Math.abs(move).toFixed(1)}% today (bounce setup)`);
  if (newsVerdict === 'good') green.push('good news');
  if (rsi != null && rsi > 70) red.push(`RSI ${Math.round(rsi)} (over 70)`);
  if (omenChg != null && omenChg <= -30) red.push(`flow ${signed(omenChg, 0)}`);
  if (newsVerdict === 'bad') red.push('bad news');
  return { green, red };
}

// ===== training data from daily bars =====
// bars: [{ d, o, c }] oldest first. omen: { 'YYYY-MM-DD': sentiment }. → one row per day that has a next day: { sym, d, ctx, openUp, closeUp }
export function buildRows(bars, omen = {}, sym = '') {
  const dates = Object.keys(omen).sort(), rows = [];
  let dir = null, n = 0;
  for (let i = 1; i < bars.length; i++) {
    const today = bars[i], prev = bars[i - 1], next = bars[i + 1];
    const d = today.c < prev.c ? 'down' : today.c > prev.c ? 'up' : null;
    if (!d) { dir = null; n = 0; } else if (d === dir) n++; else { dir = d; n = 1; }
    if (!next || !(prev.c > 0) || !(today.c > 0)) continue;
    const before = [...dates].reverse().find(x => x < today.d);
    const omenChg = omen[today.d] != null && before != null && omen[before] != null ? omen[today.d] - omen[before] : null;
    rows.push({ sym, d: today.d,
      ctx: { move: (today.c / prev.c - 1) * 100, streakDir: dir, streakN: n, weekday: weekdayOf(today.d), weekOfMonth: weekOfMonth(today.d), omenChg, afterHours: null, tosPc: null },
      openUp: next.o > today.c ? 1 : 0, closeUp: next.c > today.c ? 1 : 0 });
  }
  return rows;
}
export function fitBoth(rows, options = {}) {
  const X = rows.map(r => featureVector(r.ctx));
  const off = [AFTER_HOURS, TOS, ...(options.off || [])];
  const fit = target => fitLogistic(X, rows.map(r => r[target]), { ...options, off });
  return { open: fit('openUp'), close: fit('closeUp') };
}
export function predictBoth(model, ctx) {
  const x = featureVector(ctx);
  return { pOpen: predict(model.open, x), pClose: predict(model.close, x) };
}

// The last 10 days as ↑ / ↓ against the previous close.
export function lastTen(bars) {
  return bars.slice(-10).map((b, i, list) => { const prev = i ? list[i - 1].c : bars[bars.length - 11]?.c; return prev ? { d: b.d, up: b.c > prev, pct: Math.round((b.c / prev - 1) * 10000) / 100 } : null; }).filter(Boolean);
}
// After a streak like today's (same direction, same length; 5 or more counts together): how often was the next open above that close in the last `years` years?
export function afterStreak(bars, dir, n, years = 2) {
  if (!dir || !n) return { samples: 0, upPct: null, years };
  const last = bars.at(-1)?.d, cut = last ? new Date(Date.parse(last + 'T12:00:00Z') - years * 365 * 864e5).toISOString().slice(0, 10) : '';
  const want = Math.min(n, 5), rows = buildRows(bars, {}, '').filter(r => r.d >= cut && r.ctx.streakDir === dir && Math.min(r.ctx.streakN, 5) === want);
  return { samples: rows.length, upPct: rows.length ? Math.round(rows.reduce((t, r) => t + r.openUp, 0) / rows.length * 100) : null, years };
}

// Fit on the rows before `testFrom`, test on the rows from it: per light the number of nights, how often the target went up, and the hit rate
// (green hit = went up, red hit = went down, orange makes no call).
export function backtest(rows, testFrom) {
  const train = rows.filter(r => r.d < testFrom), test = rows.filter(r => r.d >= testFrom);
  if (train.length < 100) throw new Error('Not enough older price history to fit the model.');
  const model = fitBoth(train), report = {};
  for (const [name, target, key] of [['open', 'openUp', 'pOpen'], ['close', 'closeUp', 'pClose']]) {
    const lights = { green: { nights: 0, up: 0, hits: 0 }, orange: { nights: 0, up: 0, hits: 0 }, red: { nights: 0, up: 0, hits: 0 } };
    for (const r of test) {
      const light = lightOf(predictBoth(model, r.ctx)[key]), bucket = lights[light];
      bucket.nights++; bucket.up += r[target];
      if ((light === 'green' && r[target] === 1) || (light === 'red' && r[target] === 0)) bucket.hits++;
    }
    report[name] = { train: train.length, test: test.length, upAll: test.length ? test.reduce((t, r) => t + r[target], 0) / test.length : null, lights };
  }
  return { model, report };
}

// ===== thinkorswim put/call as an input: weight 0 until 20 trading days of uploads exist, then it must beat 0 on held-out days =====
export const TOS_MIN_DAYS = 20;
// days: [{ pc: put/call volume ratio, offset: the model's own logit for that night, up: 0/1 }]. → { weight, days, ready, helps, note }
export function evaluateTos(days) {
  const n = days.length;
  if (n < TOS_MIN_DAYS) return { weight: 0, days: n, ready: false, helps: false, note: `thinkorswim put/call: weight 0 (${n}/${TOS_MIN_DAYS} trading days of uploads)` };
  const fitOne = set => { let b = 0; for (let it = 0; it < 30; it++) { let g = 0, h = 1; for (const d of set) { const pr = sigmoid(d.offset + b * clip(d.pc - 1, 2)), z = clip(d.pc - 1, 2); g += (pr - d.up) * z; h += Math.max(pr * (1 - pr), 1e-6) * z * z; } b -= g / h; } return b; };
  const loss = (set, b) => set.reduce((t, d) => { const pr = Math.min(Math.max(sigmoid(d.offset + b * clip(d.pc - 1, 2)), 1e-6), 1 - 1e-6); return t - (d.up ? Math.log(pr) : Math.log(1 - pr)); }, 0);
  let withTos = 0, without = 0;
  for (let i = 0; i < n; i++) {   // leave one day out
    const rest = days.filter((_, j) => j !== i), b = fitOne(rest);
    withTos += loss([days[i]], b); without += loss([days[i]], 0);
  }
  const helps = withTos < without - 1e-9, weight = helps ? Math.round(fitOne(days) * 1000) / 1000 : 0;
  return { weight, days: n, ready: true, helps, note: `thinkorswim put/call on ${n} days: ${helps ? 'helps' : 'does not help'} (log-loss ${(withTos / n).toFixed(3)} with vs ${(without / n).toFixed(3)} without)${helps ? '' : ' — weight stays 0'}` };
}

// ===== event days (STEP 151's list) =====
// "⚠ CPI today 8:30 AM — wait for the reaction" for an event on `today` or on the next trading day (`tomorrow`). null when there is none.
export function eventNote(today, tomorrow) {
  for (const [date, word] of [[today, 'today'], [tomorrow, 'tomorrow']]) {
    const e = date && EVENTS.find(x => x.d === date);
    if (e) return `⚠ ${e.name} ${word} ${e.time} — wait for the reaction`;
  }
  return null;
}

// ===== Telegram =====
// One message listing only the 🟢 / 🔴 stocks. items: [{ symbol, p, light, etf, reason }] (p = probability up by tomorrow's open); none → null (nothing is sent when all are 🟠).
export function telegramText({ at, items, note }) {
  const lines = items.filter(i => i.light === 'green' || i.light === 'red').map(i => {
    const green = i.light === 'green', pct = Math.round((green ? i.p : 1 - i.p) * 100);
    return `${LIGHT_ICON[i.light]} ${i.symbol} ${pct}% ${green ? '↑' : '↓'}${i.etf ? ' ' + i.etf : ''} (${i.reason})`;
  });
  if (!lines.length) return null;
  const out = [`Next day ${at}`, ...lines];   // the title has its own line so each stock line can end with its tier square
  if (note) out.push(note);
  return out.join('\n');
}
