// STEP 156: float / shares-out change rules and the alert text. Used by the float-sync function and by the tests.
// The stock pop-up in index.html has the same number formats and stale rule.

export const CHANGE_LIMIT = 0.25;
// the price range the penny / small-cap scanners use (runner alerts and the small-cap Scan tab)
export const PRICE_MIN = 0.10, PRICE_MAX = 20;
// Yahoo's small-cap float often stays old after offerings: a float this small next to shares out is not trusted
export const STALE_SHARE = 0.05;

export const inUniverse = price => Number(price) >= PRICE_MIN && Number(price) <= PRICE_MAX;
export const staleFloat = (floatShares, sharesOut) => Number(floatShares) > 0 && Number(sharesOut) > 0 && Number(floatShares) < Number(sharesOut) * STALE_SHARE;

export const shares = n => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(Math.round(n));
export const percent = ratio => (ratio > 0 ? '+' : ratio < 0 ? '−' : '') + Math.abs(Math.round(ratio * 100)).toLocaleString('en-US') + '%';
const day = when => new Date(when).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });

// shares out is checked first: it is the number offerings and reverse splits move
export function bigChange(previous, current) {
  for (const [field, label] of [['shares_out', 'shares out'], ['float_shares', 'float']]) {
    const from = Number(previous?.[field]), to = Number(current?.[field]);
    if (!(from > 0 && to > 0)) continue;
    const ratio = (to - from) / from;
    if (Math.abs(ratio) >= CHANGE_LIMIT) return { field, label, from, to, ratio };
  }
  return null;
}

// "last offering 424B5 12/1" from sp_dilution.items; empty when there is no filing
export function filingText(items) {
  const latest = (Array.isArray(items) ? items : []).filter(i => i && i.form && /^\d{4}-\d{2}-\d{2}/.test(i.d || '')).sort((a, b) => (a.d < b.d ? 1 : -1))[0];
  if (!latest) return '';
  const kind = latest.kind === 'buyback' ? 'buyback' : latest.kind === 'shelf' ? 'shelf' : /^424B/.test(latest.form) ? 'offering' : 'filing';
  const [, month, date] = latest.d.slice(0, 10).split('-').map(Number);
  return `last ${kind} ${latest.form} ${month}/${date}`;
}

export function alertText(symbol, previous, current, items) {
  const change = bigChange(previous, current);
  if (!change) return null;
  const up = change.ratio > 0;
  const parts = [`${up ? '⚠' : '🔥'} ${symbol} ${change.label} ${shares(change.from)} → ${shares(change.to)} (${percent(change.ratio)}) since ${day(previous.seen_at)} — ${up ? 'dilution' : 'smaller float, squeeze risk'}`];
  if (!up) parts.push('reverse split / buyback?');
  const filing = filingText(items);
  if (filing) parts.push(filing);
  if (staleFloat(current.float_shares, current.shares_out)) parts.push(`float may be outdated (${shares(Number(current.float_shares))} vs ${shares(Number(current.shares_out))} shares out)`);
  return parts.join(' · ');
}
