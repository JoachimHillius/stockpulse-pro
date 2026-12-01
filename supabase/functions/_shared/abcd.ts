// STEP 299: the A-B-C-D setup detector (pure functions, no network) — used by the abcd-scan edge function and by the backtest.
//   A = a fast, high-volume run up from a quiet base · B = a pullback after the A high · C = a tight, flat base above the B low on lighter
//   volume, riding the 21-bar EMA · D = the breakout above the C base on volume.
// Bars: { t: unix seconds, o, h, l, c, v }, oldest first, 1-minute or 5-minute (build 5-minute bars from the 1-minute ones with toBars()).
export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };

export const RULES = {
  runPct: 0.15,            // A: price up at least 15% from the lowest low of the run window ...
  runMinutes: { 1: 30, 5: 60 } as Record<number, number>,   // ... within 30 min (1-minute bars) / 60 min (5-minute bars)
  runVolX: 3,              // ... on average bar volume >= 3x the average of the prior 30 minutes
  priorMinutes: 30,
  minPriorBars: 5,         // not enough history before the run (the first minutes of the day) → no A
  minRunDollars: 100_000,  // guard: the A run must trade at least $100K (Yahoo shows tiny volume for many pre-market bars)
  pullbackMin: 0.20, pullbackMax: 0.60,   // B: drop of 20%–60% of the A move, never below the A start
  pullbackBars: 3,         // B lasts at least 3 bars after the A high
  baseBars: { 1: 10, 5: 6 } as Record<number, number>,      // C: at least this many bars after the B low
  baseRange: 0.35,         // C: range <= 35% of the A move
  emaBars: 21,             // C: closes holding above the 21-bar EMA
  triggerVolX: { 1: 2, 5: 1.5 } as Record<number, number>,   // D: a close above the C high on bar volume >= 2x the C average (1.5x on 5-minute bars: a breakout often fills one 5-minute bar only — calibrated on JEM and the backtest)
};

export type Setup = {
  tf: 1 | 5;
  volumeless: boolean;   // true when the bars carry no volume (pre-market on Yahoo): only the price pattern was checked
  a: { startT: number; startPx: number; highT: number; highPx: number; pct: number; volX: number };
  b: { lowT: number; lowPx: number; dropPct: number };
  c: { doneT: number; low: number; high: number; bars: number; minutes: number } | null;   // set when C is complete (alert 1)
  d: { t: number; px: number; high: number; volX: number } | null;                          // set when D triggers (alert 2)
  failed: null | 'broke_c_low' | 'broke_b_low' | 'broke_a_start';
};

// 5-minute (or any) bars from 1-minute bars; a bucket starts on a multiple of `minutes` in New York time (all offsets are whole hours/half hours, so UTC alignment works).
export function toBars(bars1: Bar[], minutes: number): Bar[] {
  if (minutes === 1) return bars1;
  const out: Bar[] = []; const sec = minutes * 60;
  for (const b of bars1) {
    const k = Math.floor(b.t / sec) * sec, last = out[out.length - 1];
    if (last && last.t === k) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; last.v += b.v; }
    else out.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  }
  return out;
}

// Average bar volume without the single largest bar: the 9:30 opening print is one huge bar that would hide every later run.
const trimmedAvg = (a: Bar[], from: number, to: number) => { const n = to - from + 1; if (n < 1) return 0; let s = 0, mx = 0; for (let i = from; i <= to; i++) { s += a[i].v; mx = Math.max(mx, a[i].v); } return n >= 6 ? (s - mx) / (n - 1) : s / n; };

function ema(bars: Bar[], n: number): number[] {
  const k = 2 / (n + 1), out: number[] = []; let e = bars[0]?.c ?? 0;
  for (let i = 0; i < bars.length; i++) { e = i === 0 ? bars[0].c : bars[i].c * k + e * (1 - k); out.push(e); }
  return out;
}

// Finds every setup in the series. A setup ends when D triggers or it fails; a new one can only start with a new A that begins after that.
// The last item may still be unfinished (c and / or d null).
// Yahoo reports NO volume for pre-market 1-minute bars: when the whole A run has zero volume the volume rules are skipped and the setup is marked volumeless.
export function findSetups(bars: Bar[], tf: 1 | 5, rules = RULES): Setup[] {
  const out: Setup[] = [], n = bars.length; if (n < 20) return out;
  const E = ema(bars, rules.emaBars), runBars = Math.round(rules.runMinutes[tf] / tf), priorBars = Math.round(rules.priorMinutes / tf), baseN = rules.baseBars[tf];
  const cum = new Float64Array(n + 1); for (let k = 0; k < n; k++) cum[k + 1] = cum[k] + bars[k].v;
  const avg = (from: number, to: number) => to < from ? 0 : (cum[to + 1] - cum[from]) / (to - from + 1);
  let i = 0, minStart = 0;
  while (i < n) {
    // ---- A: the run that ends at bar i
    const w0 = Math.max(minStart, i - runBars); let s = w0; for (let k = w0; k <= i; k++) if (bars[k].l < bars[s].l) s = k;
    if (s >= i) { i++; continue; }
    let h = s; for (let k = s; k <= i; k++) if (bars[k].h > bars[h].h) h = k;
    const lowA = bars[s].l, highA = bars[h].h;
    if (highA / lowA - 1 < rules.runPct || h === s) { i++; continue; }
    const p0 = Math.max(0, s - priorBars), prior = trimmedAvg(bars, p0, s - 1), run = avg(s, h);
    if (s - p0 < rules.minPriorBars) { i++; continue; }
    const volumeless = cum[h + 1] - cum[s] === 0 && prior === 0;
    if (!volumeless) {
      let dollars = 0; for (let k = s; k <= h; k++) dollars += bars[k].v * bars[k].c;
      if (dollars < rules.minRunDollars || run < rules.runVolX * Math.max(prior, 1e-9)) { i++; continue; }
    }
    // ---- B, C, D bar by bar after the A high
    let aHigh = highA, aH = h, bLow = Infinity, bIdx = -1, c: Setup['c'] = null, d: Setup['d'] = null, failed: Setup['failed'] = null, cHigh = 0, cLow = 0, cAvg = 0, j = h + 1;
    let hi = -Infinity, lo = Infinity;   // the base window (bars after the B low)
    for (; j < n; j++) {
      const b = bars[j];
      if (b.l < lowA) { failed = 'broke_a_start'; break; }
      if (!c) {
        if (b.h > aHigh) { aHigh = b.h; aH = j; bLow = Infinity; bIdx = -1; hi = -Infinity; lo = Infinity; continue; }   // the run goes on: the A high moves up, the pullback starts over
        if (b.l < bLow) { bLow = b.l; bIdx = j; hi = -Infinity; lo = Infinity; continue; }                              // lower low: the B low moves down, the base starts over
        hi = Math.max(hi, b.h); lo = Math.min(lo, b.l);
        const move = aHigh - lowA, drop = (aHigh - bLow) / move, nb = j - bIdx;
        if (drop > rules.pullbackMax) { failed = 'broke_a_start'; break; }                     // more than 60% of the move: not a pullback any more
        if (drop < rules.pullbackMin || bIdx - aH < rules.pullbackBars || nb < baseN) continue;
        if ((hi - lo) / move > rules.baseRange || b.c <= E[j] || (!volumeless && avg(bIdx + 1, j) >= run)) continue;
        c = { doneT: b.t, low: lo, high: hi, bars: nb, minutes: nb * tf }; cHigh = hi; cLow = lo; cAvg = trimmedAvg(bars, bIdx + 1, j);
        continue;
      }
      // ---- C is done: wait for D (the base's average volume leaves out its single biggest bar, the flush right after the B low)
      if (b.l < cLow) { failed = 'broke_c_low'; break; }
      if (b.c > cHigh && (volumeless || b.v >= rules.triggerVolX[tf] * cAvg)) { d = { t: b.t, px: b.c, high: cHigh, volX: cAvg ? b.v / cAvg : 0 }; break; }
      cHigh = Math.max(cHigh, b.h); cAvg = trimmedAvg(bars, bIdx + 1, j);                         // the base keeps building until D
    }
    out.push({ tf, volumeless, a: { startT: bars[s].t, startPx: lowA, highT: bars[aH].t, highPx: aHigh, pct: aHigh / lowA - 1, volX: prior ? run / prior : 0 },
      b: { lowT: bIdx >= 0 ? bars[bIdx].t : 0, lowPx: isFinite(bLow) ? bLow : 0, dropPct: isFinite(bLow) ? (aHigh - bLow) / (aHigh - lowA) : 0 }, c, d, failed });
    if (!d && !failed) break;                    // still forming at the end of the data
    minStart = j + 1; i = Math.max(i, j) + 1;    // a new A must start after this setup ended
  }
  return out;
}

// One formatter for all calls: building a new Intl object per call was the CPU hog that exceeded the edge platform's CPU budget.
const ET_PARTS = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const ET_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const dateMemo = new Map<number, string>();
// The New York calendar date of a unix time (memoised by the hour: the offset from UTC is a whole number of hours, so the date never changes inside one).
export function etDateOf(t: number): string { const k = Math.floor(t / 3600); let v = dateMemo.get(k); if (!v) { v = ET_DATE.format(new Date(t * 1000)); dateMemo.set(k, v); } return v; }
function etMinutes(t: number): number { const p = ET_PARTS.formatToParts(new Date(t * 1000)); return Number(p[0].value) * 60 + Number(p[2].value); }

// Which session a New York time belongs to.
export function sessionOf(t: number): 'pre-market' | 'regular' | 'after-hours' {
  const m = etMinutes(t);
  return m < 570 ? 'pre-market' : m < 960 ? 'regular' : 'after-hours';
}

// ---------- Telegram texts (HTML, the existing telegram_outbox format; "STOP SYMBOL" mutes through tg_mute) ----------
// "history: N% reached D": backtest 12/2/2026 — 241 stocks with a +20% day in the last 60 days, 5-minute bars over 60 days (609 A-B-C setups, D reached 40%)
// and 1-minute bars over 7 days (209 setups, D reached 57%). Update these two numbers when the backtest is re-run.
export const HISTORY = { 1: { setups: 209, reachedD: 57 }, 5: { setups: 609, reachedD: 40 } } as Record<number, { setups: number; reachedD: number }>;

const px = (v: number) => '$' + (v < 1 ? v.toFixed(4) : v.toFixed(2));   // same as the database's sp_px()
const hhmm = (t: number) => { const m = etMinutes(t); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

export function msgForming(sym: string, s: Setup): string {
  const c = s.c!, h = HISTORY[s.tf];
  return `📐 <b>${sym}</b> — A-B-C-D setup forming (${s.tf} min, ${sessionOf(c.doneT)}).\n`
    + `A: ${px(s.a.startPx)} → ${px(s.a.highPx)} (+${Math.round(s.a.pct * 100)}% at ${hhmm(s.a.highT)}) · B: pullback to ${px(s.b.lowPx)} (−${Math.round((1 - s.b.lowPx / s.a.highPx) * 100)}%) · C: base ${px(c.low)}–${px(c.high)} for ${c.minutes} min.\n`
    + `Watch for D: break above ${px(c.high)} with volume · stop below ${px(c.low)}.\n`
    + `history: ${h.reachedD}% reached D${s.volumeless ? ' · no bar volume before 9:30 — price pattern only' : ''}\nSTOP ${sym} to mute`;
}

export function msgTrigger(sym: string, s: Setup): string {
  const d = s.d!;
  return `🚀 <b>${sym}</b> — D breakout above the C base ${px(d.high)} (${px(d.px)} at ${hhmm(d.t)}, ${s.volumeless ? 'volume not reported before 9:30' : `volume ${d.volX.toFixed(1)}× the base`}). `
    + `Don't chase more than +5% above ${px(d.high)} (${px(d.high * 1.05)}).\nSTOP ${sym} to mute`;
}
