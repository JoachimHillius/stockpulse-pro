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
