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

const price2 = v => (v == null ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export function alertText({ xsp, spx, spy, xspFromSpx }) {
  const a = xspStrikes(xsp), b = spxStrikes(spx);
  return `XSP/SPX 2:00 PM — XSP ${price2(xsp)} → ${a.long} / ${a.short} · SPX ${price2(spx)} → ${b.long} / ${b.short} · SPY ${price2(spy)}${xspFromSpx ? ' (XSP calculated from SPX)' : ''}`;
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
