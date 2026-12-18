// Breakout setup: the LIVE messages (B volume up, C get ready, D breakout). The setups themselves are found by the database after the close
// (public.breakout_detect / breakout_scan, message A at 8:05 PM). Here: what a stock's price and volume do to an ACTIVE setup, minute by minute.
// Pure functions + one runner with everything it needs passed in, so tests can replay a day without a network.

export type Setup = { id: number; symbol: string; top: number; base_low: number; detected_d: string; run_day: string; c_done: boolean; d_done: boolean; b_today: boolean; boxes?: number | null; flag?: boolean; flag_text?: string | null };
export type Quote = { px: number; vol: number; sk: string };   // sk: 'pre' | 'post' | 'reg' | ''
export type Bar = { t: number; v: number };                     // t = start of the 15-minute bar (epoch seconds), regular session only

export const NEAR = 0.12;        // GET READY: within 12% below the top
export const FAILED = 0.65;      // the setup ends when the price falls below 65% of the top
export const CHASE = 0.05;       // do not chase more than 5% above the top
export const VOL_PASS = 1_000_000;
export const BAR_X = 2.5;        // a finished 15-minute bar at least 2.5x the average of the 12 bars before it
export const BAR_BASE = 12;

const money = (v: number) => '$' + (v < 1 ? v.toFixed(4) : v.toFixed(2));
// "Boxes 3 of 5" and a red flag when there is one (boxes are worked out in the evening; none yet = n/a)
const boxesBit = (s: Setup) => (s.boxes == null ? 'Boxes n/a' : `Boxes ${s.boxes} of 5`) + (s.flag ? ' · 🚩' : '');
const mmdd = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}`;
export const fvol = (v: number) => v >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? Math.round(v / 1e3) + 'K' : String(Math.round(v));

// C and D: the price relative to the top. 'below' = fell below 65% of the top (the setup ends).
export function where(px: number, top: number): 'below' | 'above' | 'near' | 'far' {
  if (px < FAILED * top) return 'below';
  if (px > top) return 'above';
  return top / px - 1 <= NEAR ? 'near' : 'far';
}

export function textGetReady(s: Setup, px: number): string {
  return `⭐⭐⭐ GET READY ${s.symbol} · ${money(px)} · ${Math.round((s.top / px - 1) * 100)}% to the breakout at ${money(s.top)}\n`
    + `${boxesBit(s)}\nHistory: 60% broke out within 3 days, 33% fell 10%+\nSTOP ${s.symbol} to mute`;
}

export function textBreakout(s: Setup, px: number): string {
  const over = px / s.top - 1;
  const line2 = over > CHASE ? `Setup from ${mmdd(s.detected_d)} · ${boxesBit(s)} · already +${Math.round(over * 100)}% above, do not chase`
    : `Setup from ${mmdd(s.detected_d)} · ${boxesBit(s)} · don't chase above ${money(s.top * (1 + CHASE))} (+${Math.round(CHASE * 100)}%)`;
  return `⭐⭐⭐ BREAKOUT ${s.symbol} · ${money(px)} · above ${money(s.top)}\n${line2}\nBack below ${money(s.top)} = failed breakout\nSTOP ${s.symbol} to mute`;
}

// why: 'bar' (ratio = how many times normal) or 'volume' (passed 1M shares). Volume outside regular hours is unknown: "volume n/a", never 0.
export function textVolume(s: Setup, px: number, why: { bar?: number; volume?: boolean }, volToday: number | null): string {
  const head = why.bar != null ? `${(Math.round(why.bar * 10) / 10).toFixed(1)}x normal in 15 min` : 'volume passed 1M shares today';
  const level = px >= s.top ? `above the breakout level ${money(s.top)}` : `breakout above ${money(s.top)} (+${Math.round((s.top / px - 1) * 100)}%)`;
  return `⭐⭐⭐ VOLUME UP ${s.symbol} · ${money(px)} · ${head}\nSetup from ${mmdd(s.detected_d)} · ${level} · ${boxesBit(s)}\n`
    + `${volToday != null && volToday > 0 ? `Volume today ${fvol(volToday)}` : 'Volume n/a'}\nSTOP ${s.symbol} to mute`;
}

// The latest FINISHED 15-minute bar against the average of the 12 bars before it. The 9:30 bar (the opening bar) never counts.
export function barSurge(bars: Bar[], nowS: number, openBarStart: (t: number) => boolean): { ratio: number; t: number } | null {
  const done = bars.filter(b => b.t + 900 <= nowS && Number.isFinite(b.v)).sort((a, b) => a.t - b.t);
  if (done.length < BAR_BASE + 1) return null;
  const last = done[done.length - 1];
  if (openBarStart(last.t) || last.v <= 0) return null;
  const base = done.slice(-1 - BAR_BASE, -1), avg = base.reduce((s, b) => s + b.v, 0) / BAR_BASE;
  if (!(avg > 0)) return null;
  const ratio = last.v / avg;
  return ratio >= BAR_X ? { ratio, t: last.t } : null;
}

export type Deps = {
  claim: (id: number, kind: 'B' | 'C' | 'D', px: number) => Promise<boolean>;   // true only for the first caller: nothing goes out twice
  end: (id: number) => Promise<void>;                                        // the setup is over (below 65% of the top)
  bars: (symbol: string) => Promise<Bar[]>;                                  // 15-minute regular-session bars (5 days)
  etMins: number;                                                            // minutes since midnight, New York
  nowS: number;
  isOpenBar: (t: number) => boolean;
};

// One pass over the active setups with this minute's quotes. Returns the texts to send (the caller puts them in the outbox).
export async function breakoutPass(setups: Setup[], quotes: Record<string, Quote>, d: Deps): Promise<string[]> {
  const out: string[] = [];
  const inWindow = d.etMins >= 4 * 60 && d.etMins < 20 * 60;   // 4 AM to 8 PM
  if (!inWindow) return out;
  for (const s of setups) {
    const q = quotes[s.symbol];
    if (!q || !(q.px > 0)) continue;
    const w = where(q.px, s.top);
    if (w === 'below') { await d.end(s.id); continue; }
    // D: the price is above the top. Once above, "get ready" is pointless, so C is taken as well without a message.
    if (w === 'above') {
      if (!s.d_done && await d.claim(s.id, 'D', q.px)) { out.push(textBreakout(s, q.px)); if (!s.c_done) await d.claim(s.id, 'C', q.px); }
    } else if (w === 'near') {
      if (!s.c_done && !s.d_done && await d.claim(s.id, 'C', q.px)) out.push(textGetReady(s, q.px));
    }
    // B: regular hours only, once per day
    if (q.sk === 'reg' && !s.b_today) {
      let why: { bar?: number; volume?: boolean } | null = null;
      // a finished bar exists only a minute or two after each quarter hour: look then, not every minute
      if (d.etMins % 15 <= 2 && d.etMins > 9 * 60 + 30) {
        const sg = barSurge(await d.bars(s.symbol).catch(() => []), d.nowS, d.isOpenBar);
        if (sg) why = { bar: sg.ratio };
      }
      if (!why && q.vol >= VOL_PASS) why = { volume: true };
      if (why && await d.claim(s.id, 'B', q.px)) out.push(textVolume(s, q.px, why, q.vol > 0 ? q.vol : null));
    }
  }
  return out;
}
