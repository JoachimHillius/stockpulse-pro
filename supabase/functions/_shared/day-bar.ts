// STEP 254: today's daily bar must never get the close (or the market price) as its open.
// Yahoo's 1-minute chart meta has no regularMarketOpen, and the old code then used the current price as the open, which made a fake doji.
// Rule: a value is either REAL (Yahoo meta or a regular-session 1-minute bar) or missing (null). Missing values are never filled with the price.

export type SessionOHL = { open: number | null; high: number | null; low: number | null };
export type LiveBar = { symbol: string; trading_date: string; open: number | null; high: number | null; low: number | null; close: number; volume: number | null };

const num = (v: unknown): number | null => (v != null && v !== '' && isFinite(Number(v)) ? Number(v) : null);
const r4 = (v: number | null): number | null => (v == null ? null : Number(v.toFixed(4)));

// Open / high / low of the regular session (9:30-16:00 ET) from the 1-minute chart result. Nulls when the chart has no such bar.
export function sessionOHL(chartResult: any): SessionOHL {
  const regular = chartResult?.meta?.currentTradingPeriod?.regular;
  const stamps: number[] = chartResult?.timestamp || [];
  const quote = chartResult?.indicators?.quote?.[0] || {};
  let open: number | null = null, high: number | null = null, low: number | null = null;
  if (!regular) return { open, high, low };
  for (let i = 0; i < stamps.length; i++) {
    if (stamps[i] < regular.start || stamps[i] >= regular.end) continue;
    const o = num(quote.open?.[i]), h = num(quote.high?.[i]), l = num(quote.low?.[i]);
    if (open == null && o != null) open = o;
    if (h != null) high = high == null ? h : Math.max(high, h);
    if (l != null) low = low == null ? l : Math.min(low, l);
  }
  return { open, high, low };
}

// Today's bar from the quote meta plus the session bars. open / high / low stay null when no real value exists.
export function liveDayBar(symbol: string, tradingDate: string, meta: any, session: SessionOHL, price: number): LiveBar {
  const metaHigh = num(meta?.regularMarketDayHigh), metaLow = num(meta?.regularMarketDayLow);
  const highs = [metaHigh, session.high].filter((v): v is number => v != null);
  const lows = [metaLow, session.low].filter((v): v is number => v != null);
  return {
    symbol, trading_date: tradingDate,
    open: r4(num(meta?.regularMarketOpen) ?? session.open),
    high: highs.length ? r4(Math.max(...highs)) : null,
    low: lows.length ? r4(Math.min(...lows)) : null,
    close: Number(price.toFixed(4)),
    volume: num(meta?.regularMarketVolume),
  };
}

// Writes today's bar. An existing row keeps every value we have no real replacement for (the stored open stays untouched when open is null);
// a NEW row is only created when a real open exists, otherwise it is left out until one does. Returns an error text, 'no_open', or null on success.
export async function writeLiveBar(supa: any, bar: LiveBar, nowIso: string): Promise<string | null> {
  const patch: Record<string, unknown> = { close: bar.close, volume: bar.volume, fetched_at: nowIso };
  if (bar.open != null) patch.open = bar.open;
  if (bar.high != null) patch.high = bar.high;
  if (bar.low != null) patch.low = bar.low;
  const { data: upd, error: updErr } = await supa.from('price_history')
    .update(patch).eq('symbol', bar.symbol).eq('trading_date', bar.trading_date).select('id');
  if (updErr) return 'update_' + updErr.message;
  if (upd && upd.length) return null;
  if (bar.open == null) return 'no_open';
  // high / low are only derived from real values here (the real open and the close), never from a guess
  const row = { ...bar, high: bar.high ?? Math.max(bar.open, bar.close), low: bar.low ?? Math.min(bar.open, bar.close) };
  const { error: insErr } = await supa.from('price_history').insert(row);
  return insErr ? 'insert_' + insErr.message : null;
}

// STEP 281: a finished day's high / low must contain its final close (and open). Only ever widens; never moves the open.
export function finalizeBar<T extends { open: number | null; high: number | null; low: number | null; close: number | null }>(bar: T): T {
  const vals = [bar.open, bar.close].filter((v): v is number => v != null && isFinite(v));
  if (bar.high != null && vals.length) bar.high = Math.max(bar.high, ...vals);
  if (bar.low != null && vals.length) bar.low = Math.min(bar.low, ...vals);
  return bar;
}
