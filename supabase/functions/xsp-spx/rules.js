// STEP 136: the strike rules of the 2:00 PM bull call debit spread. Plain JS so the edge function and the tests share it.
// The small nudge stops a price like 750.9999999 (floating point) from landing one strike low.
const floorTo = (price, step) => Math.floor(price / step + 1e-9) * step;

export function xspStrikes(price) {   // strikes $1 apart: long = base − 5, short = long + 1
  const long = floorTo(price, 1) - 5;
  return { long, short: long + 1 };
}

export function spxStrikes(price) {   // strikes $5 apart: long = base − 30 (6 strikes in, STEP 139), short = long + 5
  const long = floorTo(price, 5) - 30;
  return { long, short: long + 5 };
}

// ===== STEP 151: event days are red =====
// Dates and times (ET) copied ONLY from the official calendars, read on 2026-12-06:
//   Fed decisions = 2nd day of each FOMC meeting, and FOMC minutes releases: https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
//   CPI releases: https://www.bls.gov/schedule/news_release/cpi.htm and https://www.bls.gov/schedule/2026/home.htm
// Not on those pages yet, so NOT listed: FOMC minutes of the 2027 meetings (2027-02 … 2027-06). 2026-12-30 minutes was given by the user.
// Covers 2026-09-01 (the backfilled days) through 2027-06-30. Add the next ones here when the calendars publish them.
export const EVENTS = [
  { d: '2026-09-11', time: '8:30 AM', name: 'CPI' },
  { d: '2026-09-16', time: '2:00 PM', name: 'Fed decision' },
  { d: '2026-10-07', time: '2:00 PM', name: 'FOMC minutes' },
  { d: '2026-10-14', time: '8:30 AM', name: 'CPI' },
  { d: '2026-10-28', time: '2:00 PM', name: 'Fed decision' },
  { d: '2026-11-10', time: '8:30 AM', name: 'CPI' },
  { d: '2026-11-18', time: '2:00 PM', name: 'FOMC minutes' },
  { d: '2026-12-09', time: '2:00 PM', name: 'Fed decision' },
  { d: '2026-12-10', time: '8:30 AM', name: 'CPI' },
  { d: '2026-12-30', time: '2:00 PM', name: 'FOMC minutes' },
  { d: '2027-01-13', time: '8:30 AM', name: 'CPI' },
  { d: '2027-01-27', time: '2:00 PM', name: 'Fed decision' },
  { d: '2027-02-11', time: '8:30 AM', name: 'CPI' },
  { d: '2027-03-10', time: '8:30 AM', name: 'CPI' },
  { d: '2027-03-17', time: '2:00 PM', name: 'Fed decision' },
  { d: '2027-04-13', time: '8:30 AM', name: 'CPI' },
  { d: '2027-04-28', time: '2:00 PM', name: 'Fed decision' },
  { d: '2027-05-12', time: '8:30 AM', name: 'CPI' },
  { d: '2027-06-09', time: '2:00 PM', name: 'Fed decision' },
  { d: '2027-06-10', time: '8:30 AM', name: 'CPI' },
];
export const eventOn = d => EVENTS.find(e => e.d === d) || null;
export const eventNote = event => `${event.name} today ${event.time}`;   // "Fed decision today 2:00 PM"
// STEP 152: a Fed decision forces red ("too risky to trade"); CPI and FOMC minutes force at least orange ("trade smaller or skip")
export const eventLevel = event => (event.name === 'Fed decision' ? 'red' : 'orange');
const eventWarning = event => (event ? `⚠ ${eventNote(event)} — ${eventLevel(event) === 'red' ? 'too risky to trade' : 'trade smaller or skip'}\n` : '');

const price2 = v => (v == null ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export function alertText({ xsp, spx, spy, xspFromSpx, event, light1400 }) {
  const a = xspStrikes(xsp), b = spxStrikes(spx), light = light1400 ? lightText(light1400) : '';
  return `${eventWarning(event)}XSP/SPX 2:00 PM — XSP ${price2(xsp)} → ${a.long} / ${a.short} · SPX ${price2(spx)} → ${b.long} / ${b.short} · SPY ${price2(spy)}${xspFromSpx ? ' (XSP calculated from SPX)' : ''}${light ? `\n2:00 PM light: ${light}` : ''}`;
}

const round2 = v => Math.round(v * 100) / 100;
const quoted = leg => leg && Number.isFinite(leg.bid) && Number.isFinite(leg.ask) && leg.ask > 0;   // 0 / 0 = no live market

// STEP 141: bull call debit spread = buy the long call, sell the short call.
//   ask = what it costs to buy now = long ask − short bid;  bid = what it sells for = long bid − short ask;  mark = their average
export function spreadQuote(long, short) {
  if (!quoted(long) || !quoted(short)) return null;
  const bid = round2(long.bid - short.ask), ask = round2(long.ask - short.bid);
  return { bid, ask, mark: round2((bid + ask) / 2) };
}

// ===== STEP 142: 2 PM risk score and light =====
// Inputs come from SPX (^GSPC) and ^VIX 5-minute bars between 10:00 and 14:00 ET: 48 bars 10:00–13:55, plus the 14:00 print.
//   bars: [{ o, h, l, c } × 48]   price14: open of the 14:00 bar   vix10 / vix14: ^VIX at 10:00 and 14:00 (null when Yahoo has none)
// "5-minute sd" = standard deviation of the 5-minute log returns; the VIX-implied one is VIX/100 ÷ √(252 × 78 bars a day).
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const BARS_BEFORE_2PM = 48, BARS_AFTER_2PM = 24;   // 10:00–14:00 and 14:00–16:00

export function riskInputs({ bars, price14, vix10, vix14, spxShort, xspShort, xspPrice14 }) {
  if (!Array.isArray(bars) || bars.length !== BARS_BEFORE_2PM || !Number.isFinite(price14)) return null;
  if (bars.some(bar => !bar || ![bar.o, bar.h, bar.l, bar.c].every(Number.isFinite))) return null;
  const points = [bars[0].o, ...bars.slice(0, -1).map(bar => bar.c), price14];   // 49 prices, 10:00 … 14:00
  const returns = points.slice(1).map((price, i) => Math.log(price / points[i]));
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const sd = Math.sqrt(returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1));
  // R² of a straight-line fit through the 49 prices; negative when the line points down
  const n = points.length, xMean = (n - 1) / 2, yMean = points.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  points.forEach((y, x) => { sxy += (x - xMean) * (y - yMean); sxx += (x - xMean) ** 2; syy += (y - yMean) ** 2; });
  const r2 = syy > 0 ? (sxy * sxy) / (sxx * syy) * (sxy < 0 ? -1 : 1) : 0;
  const high = Math.max(...bars.map(bar => bar.h), price14), low = Math.min(...bars.map(bar => bar.l), price14);
  let runningHigh = bars[0].o, largestDrop = 0;   // biggest fall from any earlier high
  for (const bar of bars) { runningHigh = Math.max(runningHigh, bar.h); largestDrop = Math.max(largestDrop, runningHigh - bar.l); }
  largestDrop = Math.max(largestDrop, runningHigh - price14);
  const haveVix = Number.isFinite(vix10) && Number.isFinite(vix14) && vix10 > 0 && vix14 > 0;
  const impliedSd = haveVix ? vix14 / 100 / Math.sqrt(252 * 78) : null;
  const expectedMove = sd * Math.sqrt(BARS_AFTER_2PM) * price14;   // points SPX is expected to move in the last 2 hours
  const xspExpected = expectedMove / 10;
  return {
    trend_pct: (price14 / points[0] - 1) * 100,
    up_share: returns.filter(r => r > 0).length / returns.length,
    r2,
    chop_ratio: impliedSd ? sd / impliedSd : null,
    wick_pct: bars.reduce((a, bar) => a + (bar.h - bar.l) / bar.o, 0) / bars.length * 100,
    drop_pts: largestDrop,
    range_pos: high > low ? (price14 - low) / (high - low) : 0.5,
    vix_chg_pct: haveVix ? (vix14 / vix10 - 1) * 100 : null,
    expected_move: expectedMove,
    cushion_spx_em: expectedMove > 0 && Number.isFinite(spxShort) ? (price14 - spxShort) / expectedMove : null,
    cushion_xsp_em: xspExpected > 0 && Number.isFinite(xspShort) && Number.isFinite(xspPrice14) ? (xspPrice14 - xspShort) / xspExpected : null,
    price14,
  };
}

// Each of the 5 parts is worth 0–20 (20 = safest); the score is their sum. `lin` runs from 0 at `bad` to 20 at `good`.
const lin = (value, bad, good) => 20 * clamp((value - bad) / (good - bad), 0, 1);
const NEUTRAL = { chopRatio: 0.6, vix: 16, cushion: 14 };   // a missing input (no VIX bars) must not make a day look safe or dangerous

export function riskParts(i) {
  const falling = i.trend_pct < 0;
  return {
    // trend: 20 from +0.3 % up, 0 at −1 %; a steady fall (high R²) counts fully, a choppy fall only half
    trend: lin(falling ? i.trend_pct * (0.5 + 0.5 * Math.abs(i.r2)) : i.trend_pct, -1, 0.3),
    // choppiness: 70 % the 5-minute swings vs what the VIX implies (0.4× = calm, 1.2× = wild), 30 % the average bar range (wicks)
    chop: 0.7 * lin(i.chop_ratio ?? NEUTRAL.chopRatio, 1.2, 0.4) + 0.3 * lin(i.wick_pct, 0.3, 0.06),
    // drops: 60 % the biggest fall from a high (1 % of price = 0, 0.1 % = full), 40 % where 2 PM sits in the day's range (low = 0, mid or above = full)
    drop: 0.6 * lin(i.drop_pts / i.price14 * 100, 1, 0.1) + 0.4 * lin(i.range_pos, 0, 0.5),
    // VIX: 20 when flat or falling, 0 when up 15 % or more since 10:00
    vix: i.vix_chg_pct == null ? NEUTRAL.vix : lin(i.vix_chg_pct, 15, 0),
    // cushion: how many "expected moves" the 2 PM price is above the short strike (1.5 = full, 0.3 = none)
    cushion: i.cushion_spx_em == null ? NEUTRAL.cushion : lin(i.cushion_spx_em, 0.3, 1.5),
  };
}

// 3 cut-offs, tuned on the 59 backfilled days (STEP 142): green ≥ 75, yellow ≥ 60, orange ≥ 25, else red
export const RISK_CUTOFFS = { green: 75, yellow: 60, orange: 25 };
export const RISK_ICON = { green: '🟢', yellow: '🟡', orange: '🟠', red: '🔴' };

export function riskLight(score) {
  return score >= RISK_CUTOFFS.green ? 'green' : score >= RISK_CUTOFFS.yellow ? 'yellow' : score >= RISK_CUTOFFS.orange ? 'orange' : 'red';
}

// one short line naming the (up to two) weakest parts, e.g. "choppy 1.8× normal, VIX +6%"
export function riskReason(i, parts) {
  const words = {
    trend: () => `${i.trend_pct < 0 ? 'falling' : 'drifting'} ${Math.abs(i.trend_pct).toFixed(1)}% since 10:00`,
    chop: () => i.chop_ratio == null ? 'wide bars' : `choppy ${i.chop_ratio.toFixed(1)}× normal`,
    drop: () => `dropped ${Math.round(i.drop_pts)} pts from the high${i.range_pos < 0.25 ? ', near the low' : ''}`,
    vix: () => `VIX ${i.vix_chg_pct >= 0 ? '+' : ''}${Math.round(i.vix_chg_pct)}%`,
    cushion: () => `cushion only ${i.cushion_spx_em.toFixed(1)}× expected move`,
  };
  const weak = Object.entries(parts).filter(([key, value]) => value < 12 && !(key === 'vix' && i.vix_chg_pct == null) && !(key === 'cushion' && i.cushion_spx_em == null))
    .sort((a, b) => a[1] - b[1]).slice(0, 2);
  if (!weak.length) return 'calm and steady';
  return weak.map(([key]) => words[key]()).join(', ');
}

// On an event day (STEP 151/152) the light is forced (Fed decision red, CPI / minutes at least orange); the calculated score is kept and the reason starts with the event.
// light and reason of an event day from the calculated light: red stays red, otherwise the event's own level
export function eventResult(event, score, calculatedLight) {
  const light = eventLevel(event) === 'red' || calculatedLight === 'red' ? 'red' : 'orange';
  return { light, reason: `${eventNote(event)} — ${RISK_ICON[light]} (score ${score})` };
}
export function riskResult(inputs, date) {
  const i = riskInputs(inputs);
  if (!i) return null;
  const parts = riskParts(i);
  const score = Math.round(Object.values(parts).reduce((a, b) => a + b, 0));
  const event = date ? eventOn(date) : null;
  const calculated = riskLight(score), forced = event ? eventResult(event, score, calculated) : null;
  return { inputs: i, score, light: forced ? forced.light : calculated, reason: forced ? forced.reason : riskReason(i, parts) };
}

// ===== The fixed 2:00 PM light =====
// The score and light above are worked out once from the 10:00–2:00 bars. The 2:00 PM light is stored apart from them and never changed later.
// New rule, per product: cushion = (2:00 PM price − LONG strike) ÷ the expected move for the rest of the day. Under 1.5× → red "skip".
// All other rules are the ones above (score cut-offs, event days). XSP's expected move is SPX's ÷ 10.
export const MIN_CUSHION_EM = 1.5;
const round4 = v => Math.round(v * 10000) / 10000;
// one decimal, cut down (1.46 must not read "1.5× … skip")
const oneDecimal = v => (Math.floor(v * 10 + 1e-9) / 10).toFixed(1);

export function longCushion(price, longStrike, expectedMovePoints) {
  return Number.isFinite(price) && Number.isFinite(longStrike) && expectedMovePoints > 0 ? round4((price - longStrike) / expectedMovePoints) : null;
}

// the light of one product: the base light, unless its own cushion is under 1.5× (then red, with the reason first)
export function productLight(base, cushion) {
  if (cushion == null || !(cushion < MIN_CUSHION_EM)) return { light: base.light, reason: base.reason };
  const skip = `skip: cushion only ${oneDecimal(cushion)}× expected move`;
  return { light: 'red', reason: base.light === 'red' && base.reason ? `${skip} · ${base.reason}` : skip };
}

// every 2:00 PM column for one day, from values that are stored anyway (so a past day gives the same answer as the live run)
export function light1400Columns({ score, light, reason, expectedMove, spx1400, spxLong, xsp1400, xspLong, source, at }) {
  if (!Number.isFinite(score) || !light) return null;
  const base = { light, reason: reason || '' };
  const cushionSpx = longCushion(spx1400, spxLong, expectedMove), cushionXsp = longCushion(xsp1400, xspLong, expectedMove / 10);
  const x = productLight(base, cushionXsp), s = productLight(base, cushionSpx);
  return { risk_light_1400: light, risk_score_1400: score, risk_reason_1400: base.reason, cushion_1400_xsp_em: cushionXsp, cushion_1400_spx_em: cushionSpx,
    light_1400_xsp: x.light, reason_1400_xsp: x.reason, light_1400_spx: s.light, reason_1400_spx: s.reason, light_1400_source: source, risk_at_1400: at };
}

// "XSP 🟢 · SPX 🔴 skip: cushion 0.9× expected move" — a reason is added for the cushion skip only
export function lightText(cols) {
  if (!cols || !cols.light_1400_xsp || !cols.light_1400_spx) return '';
  const part = (name, light, cushion) => `${name} ${RISK_ICON[light]}${cushion != null && cushion < MIN_CUSHION_EM ? ` skip: cushion ${oneDecimal(cushion)}× expected move` : ''}`;
  return `${part('XSP', cols.light_1400_xsp, cols.cushion_1400_xsp_em)} · ${part('SPX', cols.light_1400_spx, cols.cushion_1400_spx_em)}`;
}

// ===== STEP 145: 15-minute updates between 2:00 and 4:00 PM ET =====
export const QUARTER_SLOTS = ['14:15', '14:30', '14:45', '15:00', '15:15', '15:30', '15:45'];
const SLOT_WINDOW_MINUTES = 4;   // pg_cron fires at the slot and 2 minutes later; 2:20 is not a slot

// the slot ("14:15" …) that New York time hh:mm belongs to, or null
export function slotAt(hour, minute) {
  const now = hour * 60 + minute;
  return QUARTER_SLOTS.find(slot => { const start = Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3)); return now >= start && now - start <= SLOT_WINDOW_MINUTES; }) || null;
}
export const slotLabel = slot => `${Number(slot.slice(0, 2)) - 12}:${slot.slice(3)} PM`;   // all slots are after noon

const STRIKE_WIDTH = { xsp: 1, spx: 5 };
// same colours as the tab: below the short strike red, exactly on it white, up to one strike above orange, more than that green
export function distanceInfo(price, short, kind) {
  if (!Number.isFinite(price) || !Number.isFinite(short)) return null;
  const distance = round2(price - short);
  return { distance, color: distance < 0 ? 'red' : distance === 0 ? 'white' : distance <= STRIKE_WIDTH[kind] ? 'orange' : 'green' };
}
const DOT = { red: '🔴', white: '⚪', orange: '🟠', green: '🟢' };
const money = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const strikeText = v => String(v);

// "XSP/SPX 2:30 PM — XSP 748.20 · 🟢 +2.20 over 746 · SPX 7,512.40 · 🟢 +37.40 over 7475 · spread mark XSP 0.97 / SPX 4.85"
// marks missing → that part (or the whole "spread mark" part) is left out
export function quarterText({ slot, xsp, xspShort, spx, spxShort, xspMark, spxMark, event }) {
  const leg = (name, price, short, kind) => {
    const info = distanceInfo(price, short, kind);
    const side = !info ? '' : info.distance < 0 ? ` · ${DOT[info.color]} −${money(-info.distance)} under ${strikeText(short)}` : info.distance === 0 ? ` · ${DOT[info.color]} 0.00 on ${strikeText(short)}` : ` · ${DOT[info.color]} +${money(info.distance)} over ${strikeText(short)}`;
    return `${name} ${money(price)}${side}`;
  };
  const marks = [['XSP', xspMark], ['SPX', spxMark]].filter(([, v]) => Number.isFinite(v)).map(([name, v]) => `${name} ${money(v)}`);
  return `${eventWarning(event)}XSP/SPX ${slotLabel(slot)} — ${leg('XSP', xsp, xspShort, 'xsp')} · ${leg('SPX', spx, spxShort, 'spx')}${marks.length ? ` · spread mark ${marks.join(' / ')}` : ''}`;
}
