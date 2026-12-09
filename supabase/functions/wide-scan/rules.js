// STEP 162: how long a symbol stays in market_symbols after the exchange directory stops listing it. Used by wide-scan and the tests.
// updated_at on a market_symbols row means "last seen in the directory", so a row that is not listed keeps its old date.

export const MISSING_DAYS = 7;      // gone from the directory this many days in a row → removed
export const HOT_KEEP_DAYS = 30;    // a stock promoted to hot_list in the last 30 days stays, whatever the directory says

const etDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
export const etDate = ms => etDay.format(new Date(ms));

// the directory is refreshed once per New York calendar day (the first run of the day, which is before 4 AM ET)
export const needsRefresh = (newestUpdatedAt, nowMs = Date.now()) => !newestUpdatedAt || etDate(Date.parse(newestUpdatedAt)) !== etDate(nowMs);

async function paged(query) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

// Removes symbols missing for MISSING_DAYS days, except recent hot_list ones. Returns the removed symbols.
export async function pruneMarketSymbols(supa, nowMs = Date.now()) {
  const cutoff = new Date(nowMs - MISSING_DAYS * 864e5).toISOString();
  const old = await paged((a, b) => supa.from('market_symbols').select('symbol').lt('updated_at', cutoff).order('symbol').range(a, b));
  if (!old.length) return [];
  const hotSince = etDate(nowMs - HOT_KEEP_DAYS * 864e5);
  const hot = new Set((await paged((a, b) => supa.from('hot_list').select('symbol').gte('hot_date', hotSince).order('symbol').range(a, b))).map(r => r.symbol));
  const remove = old.map(r => r.symbol).filter(symbol => !hot.has(symbol));
  for (let i = 0; i < remove.length; i += 200) {
    const { error } = await supa.from('market_symbols').delete().in('symbol', remove.slice(i, i + 200)).lt('updated_at', cutoff);
    if (error) throw new Error(error.message);
  }
  return remove;
}
