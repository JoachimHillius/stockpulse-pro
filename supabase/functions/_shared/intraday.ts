// Same-day pattern "jump, sideways, breakout" (TKLF 12/18). Pure functions, no network: used by fast-scan (live, from its own minute prices) and by the tests.
//   Jump:      the price climbs at least +30% from the day's low.
//   Sideways:  after the top of the jump, 10 minutes to 4 hours where the low keeps at least HALF of the jump. New highs of less than 3% only widen the box.
//   Breakout:  the price goes 3% above the sideways high (a clear break, not noise). One message for the setup, one for the breakout, each once.
// Points are 5-minute buckets: t = start (epoch seconds), hi / lo = highest / lowest price inside, low0 = the day's low as known at that time (optional).
export type Pt = { t: number; hi: number; lo: number; low0?: number };

export const JUMP = 0.30, KEEP = 0.5, MIN_SIDE_MIN = 10, MAX_SIDE_MIN = 240, BREAK_BUF = 0.03, CHASE = 0.05;
// How the same pattern did on past days (bars_15m, 9/18 to 12/17; see the test report). Used for the History line of the BREAKOUT message.
// Backtest on 15-minute bars 2026-09-18..2026-12-17 (64 days, price >= $0.30): 500 breakouts, 151 ran 20%+ more, 257 also fell below the sideways low.
export const HISTORY = { ran20: 30, stop: 51, cases: 500 };

export type Box = { Hs: number; Ls: number; minutes: number; T: number; L: number; t: number };
export type PState = { low0: boolean; phase: 'watch' | 'up' | 'side' | 'done'; L: number; T: number; tT: number; Hs: number; Ls: number; setup: Box | null; breakout: (Box & { px: number }) | null };

const mins = (a: number, b: number) => Math.round((b - a) / 60);

export function scan(points: Pt[]): PState {
  const st: PState = { low0: true, phase: 'watch', L: Infinity, T: 0, tT: 0, Hs: 0, Ls: Infinity, setup: null, breakout: null };
  for (const p of [...points].sort((a, b) => a.t - b.t)) {
    if (st.phase === 'done') break;
    st.L = Math.min(st.L, p.lo, st.low0 ? p.low0 ?? Infinity : Infinity);   // the day's low counts only until a pattern has ended
    if (st.phase === 'side') {
      const m = mins(st.tT, p.t);
      if (m > MAX_SIDE_MIN) { st.phase = 'watch'; st.setup = null; st.L = st.Ls; st.low0 = false; }   // too old: a new jump must start from here
      else {
        st.Ls = Math.min(st.Ls, p.lo);
        if (st.Ls < st.L + KEEP * (st.T - st.L)) { st.phase = 'watch'; st.setup = null; st.L = st.Ls; st.low0 = false; }   // the box fell through half of the jump: not a pattern any more; the new base is the new low
        else if (p.hi >= st.Hs * (1 + BREAK_BUF)) {
          if (m >= MIN_SIDE_MIN) { st.breakout = { Hs: st.Hs, Ls: st.Ls, minutes: m, T: st.T, L: st.L, t: p.t, px: p.hi }; st.phase = 'done'; continue; }
          st.phase = 'up'; st.T = p.hi; st.tT = p.t; st.setup = null; continue;           // still climbing: the jump goes on
        } else {
          st.Hs = Math.max(st.Hs, p.hi);
          if (m >= MIN_SIDE_MIN && !st.setup) st.setup = { Hs: st.Hs, Ls: st.Ls, minutes: m, T: st.T, L: st.L, t: p.t };
          continue;
        }
      }
    }
    if (st.phase === 'up') {
      if (p.hi > st.T) { st.T = p.hi; st.tT = p.t; continue; }
      st.phase = 'side'; st.Hs = st.T; st.Ls = p.lo;                                          // no new high: the sideways part starts at the top
      if (st.Ls < st.L + KEEP * (st.T - st.L)) { st.phase = 'watch'; st.L = st.Ls; st.low0 = false; }
      continue;
    }
    if (st.phase === 'watch' && p.hi >= (1 + JUMP) * st.L) { st.phase = 'up'; st.T = p.hi; st.tT = p.t; st.setup = null; }
  }
  return st;
}

// ── texts ───────────────────────────────────────────────────────────────────────────────────────
const money = (v: number) => '$' + (v < 1 ? v.toFixed(4) : v.toFixed(2));
export const fshort = (v: number) => v >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? Math.round(v / 1e3) + 'K' : String(Math.round(v));
export type Boxes = { boxes: number | null; float_shares: number | null; flag_state: string | null; flag_text?: string | null } | null;

// "Boxes: 3 of 5 · Float 364K · 🚩". A flag shows 🚩; a source that did not answer says so (never "none").
export function boxesLine(b: Boxes): string {
  if (!b) return 'Boxes: n/a · Float n/a · share sale: not checked';
  const flag = b.flag_state === 'flag' ? ' · 🚩' : b.flag_state === 'none' ? '' : ' · share sale: not checked';
  return `Boxes: ${b.boxes ?? 'n/a'} of 5 · Float ${b.float_shares ? fshort(Number(b.float_shares)) : 'n/a'}${flag}`;
}

export function textSetup(sym: string, px: number, s: Box, b: Boxes, volTxt: string): string {
  return `⭐⭐⭐ SETUP TODAY ${sym} · ${money(px)} · breakout above ${money(s.Hs)}\n`
    + `Jumped +${Math.round((s.T / s.L - 1) * 100)}%, sideways for ${s.minutes} min between ${money(s.Ls)} and ${money(s.Hs)}\n`
    + `${boxesLine(b)}\nStop idea: below ${money(s.Ls)} · ${volTxt}\nSTOP ${sym} to mute`;
}

export function textBreakout(sym: string, px: number, s: Box, b: Boxes): string {
  const over = px / s.Hs - 1;
  const chase = over > CHASE ? `already +${Math.round(over * 100)}% above, do not chase` : `don't chase above ${money(s.Hs * (1 + CHASE))} (+${Math.round(CHASE * 100)}%)`;
  const hist = HISTORY.cases > 0 ? `History: ${HISTORY.ran20}% ran 20%+ more, ${HISTORY.stop}% also fell to the stop (${HISTORY.cases} cases)\n` : '';
  return `⭐⭐⭐ BREAKOUT TODAY ${sym} · ${money(px)} · above ${money(s.Hs)}\n${boxesLine(b)} · ${chase}\n${hist}STOP ${sym} to mute`;
}

// ── one pass over the stocks that have a price memory ──────────────────────────────────────────
export type Quote = { px: number; vol: number; sk: string };
export type Deps = {
  claim: (symbol: string, kind: 'S' | 'B', px: number) => Promise<boolean>;   // true only for the first caller: nothing goes out twice
  boxes: (symbol: string) => Promise<Boxes>;                                  // the 5 boxes + red flag (null = the source did not answer)
  nowS: number;
};
export const FRESH_S = 15 * 60;   // a breakout older than this was missed (e.g. the job was down): no late message

export async function intradayPass(series: Record<string, Pt[]>, quotes: Record<string, Quote>, d: Deps): Promise<string[]> {
  const out: string[] = [];
  for (const [sym, pts] of Object.entries(series)) {
    const q = quotes[sym]; if (!q || !(q.px > 0) || !pts.length) continue;
    const st = scan(pts), volTxt = q.sk === 'reg' && q.vol > 0 ? `volume ${fshort(q.vol)}` : 'volume n/a';
    if (st.breakout) {
      if (d.nowS - st.breakout.t > FRESH_S) continue;
      if (q.px < st.breakout.Hs) continue;   // fell back inside the box already
      if (await d.claim(sym, 'B', q.px)) { await d.claim(sym, 'S', q.px); out.push(textBreakout(sym, q.px, st.breakout, await d.boxes(sym).catch(() => null))); }
    } else if (st.setup && st.phase === 'side') {
      if (await d.claim(sym, 'S', q.px)) out.push(textSetup(sym, q.px, st.setup, await d.boxes(sym).catch(() => null), volTxt));
    }
  }
  return out;
}
