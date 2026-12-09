// STEP 162: coverage gap — enroll hot movers for daily prices, and load history for the older backlog slowly. Used by the coverage-sync function and the tests.
// "Enrolled" = a row in coverage_symbols (get_sync_universe() reads it, so sync-price-history keeps the symbol's daily prices up to date)
// plus a 'pending' row in price_sync_status (so its first load goes out at once). Nothing here talks to Yahoo.

export const PRICE_MIN = 0.10, PRICE_MAX = 20;
export const TRADED_MIN = 250000;            // $ traded today that enrolls a stock
export const BACKFILL_TRADED_MIN = 100000;   // $ traded that puts an old stock in the backfill queue
export const ENROLL_PER_RUN = 25;            // new hot movers enrolled per 10-minute run
export const BACKFILL_PER_RUN = 3;           // backfill symbols per run: small on purpose
export const BACKFILL_IN_FLIGHT_MAX = 6;     // no new backfill symbols while this many earlier ones are still waiting for their history
export const BACKOFF_FIRST_MIN = 30, BACKOFF_MAX_MIN = 360;
export const RECENT_429_MIN = 30;            // a 429 in the price sync within this many minutes pauses the backfill
export const SYMBOL_RE = /^[A-Z]{1,6}$/;

export const inRange = price => Number(price) >= PRICE_MIN && Number(price) <= PRICE_MAX;
const etDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const etClock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
export const etDate = ms => etDay.format(new Date(ms));
// weekdays 4:00 AM – 8:00 PM New York time
export function inWindow(ms) {
  const parts = Object.fromEntries(etClock.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  const minutes = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  return parts.weekday !== 'Sat' && parts.weekday !== 'Sun' && minutes >= 240 && minutes <= 1200;
}

// the newest quote of each symbol from market_live / price_live rows, with its dollars traded
export function latestQuotes(rows) {
  const best = new Map();
  for (const row of rows) {
    const price = Number(row.price), volume = Number(row.volume) || 0;
    if (!row.symbol || !(price > 0)) continue;
    const old = best.get(row.symbol);
    if (!old || String(row.updated_at) > String(old.updated_at)) best.set(row.symbol, { symbol: row.symbol, price, dollars: price * volume, updated_at: row.updated_at });
  }
  return best;
}

// Who gets enrolled now: $0.10–$20, and (promoted to hot_list today, or on fast_watch, or $250K+ traded today). Never blocklisted, never twice.
// A symbol waiting in the backfill queue is left to the queue unless it is hot or on fast_watch.
export function pickEnrollments({ hot, fast, live, today, blocked, enrolled, queued, limit = ENROLL_PER_RUN }) {
  const quotes = latestQuotes(live), hotSet = new Set(hot), fastSet = new Set(fast), picks = [];
  for (const quote of quotes.values()) {
    const { symbol } = quote;
    if (!SYMBOL_RE.test(symbol) || !inRange(quote.price) || blocked.has(symbol) || enrolled.has(symbol)) continue;
    const tradedToday = etDate(Date.parse(quote.updated_at)) === today && quote.dollars >= TRADED_MIN && !queued.has(symbol);
    const reason = hotSet.has(symbol) ? 'hot_list' : fastSet.has(symbol) ? 'fast_watch' : tradedToday ? 'traded_250k' : null;
    if (reason) picks.push({ symbol, reason, price: quote.price, dollars: quote.dollars });
  }
  return picks.sort((a, b) => b.dollars - a.dollars || (a.symbol < b.symbol ? -1 : 1)).slice(0, limit);
}

// ---- database steps (supa = supabase-js client) ----
async function paged(query) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}
const symbolsOf = async (supa, table, filter) => new Set((await paged((a, b) => (filter ? filter(supa.from(table).select('symbol')) : supa.from(table).select('symbol')).order('symbol').range(a, b))).map(r => r.symbol));
const liveRows = (supa, sinceIso) => Promise.all(['market_live', 'price_live'].map(table =>
  paged((a, b) => supa.from(table).select('symbol,price,volume,updated_at').gte('updated_at', sinceIso).order('symbol').range(a, b)))).then(([a, b]) => [...a, ...b]);

async function enroll(supa, picks, reason, nowIso) {
  for (const pick of picks) {
    const symbol = pick.symbol ?? pick, why = reason || pick.reason;
    const first = await supa.from('coverage_symbols').upsert({ symbol, reason: why, enrolled_at: nowIso, last_trigger_at: nowIso }, { onConflict: 'symbol', ignoreDuplicates: true });
    if (first.error) throw new Error('coverage_symbols: ' + first.error.message);
    const status = await supa.from('price_sync_status').upsert({ symbol, last_status: 'pending' }, { onConflict: 'symbol', ignoreDuplicates: true });
    if (status.error) throw new Error('price_sync_status: ' + status.error.message);
  }
}

export async function enrollRun(supa, nowMs = Date.now()) {
  if (!inWindow(nowMs)) return { status: 'outside_window' };
  const today = etDate(nowMs), nowIso = new Date(nowMs).toISOString();
  const [hot, fast, live, blocked, enrolled, queued] = await Promise.all([
    symbolsOf(supa, 'hot_list', q => q.eq('hot_date', today)), symbolsOf(supa, 'fast_watch'),
    liveRows(supa, new Date(nowMs - 36 * 36e5).toISOString()), symbolsOf(supa, 'sync_blocklist'), symbolsOf(supa, 'coverage_symbols'),
    symbolsOf(supa, 'coverage_backfill', q => q.is('enrolled_at', null))]);
  const picks = pickEnrollments({ hot, fast, live, today, blocked, enrolled, queued });
  await enroll(supa, picks, null, nowIso);
  return { status: 'ok', enrolled: picks.length, symbols: picks.map(p => p.symbol) };
}

// Fills the backfill queue once: $0.10–$20, $100K+ traded, seen live, no daily prices yet, not enrolled, not blocklisted.
export async function seedBackfill(supa, nowMs = Date.now(), since = '2026-11-01') {
  const [live, blocked, enrolled, queued, synced] = await Promise.all([
    liveRows(supa, since), symbolsOf(supa, 'sync_blocklist'), symbolsOf(supa, 'coverage_symbols'), symbolsOf(supa, 'coverage_backfill'),
    paged((a, b) => supa.from('price_sync_status').select('symbol,latest_date').order('symbol').range(a, b))]);
  const hasPrices = new Set(synced.filter(r => r.latest_date).map(r => r.symbol));
  const rows = [...latestQuotes(live).values()].filter(q => SYMBOL_RE.test(q.symbol) && inRange(q.price) && q.dollars >= BACKFILL_TRADED_MIN
    && !hasPrices.has(q.symbol) && !blocked.has(q.symbol) && !enrolled.has(q.symbol) && !queued.has(q.symbol))
    .map(q => ({ symbol: q.symbol, dollars: Math.round(q.dollars), queued_at: new Date(nowMs).toISOString() }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supa.from('coverage_backfill').upsert(rows.slice(i, i + 500), { onConflict: 'symbol', ignoreDuplicates: true });
    if (error) throw new Error('coverage_backfill: ' + error.message);
  }
  return { status: 'seeded', queued: rows.length };
}

export async function backfillProgress(supa) {
  const queue = await paged((a, b) => supa.from('coverage_backfill').select('symbol,enrolled_at').order('symbol').range(a, b));
  return { done: queue.filter(r => r.enrolled_at).length, left: queue.filter(r => !r.enrolled_at).length };
}

// One small step of the backfill. Pauses (and backs off 30 → 60 → … → 360 minutes) when the price sync met a Yahoo 429 lately.
export async function backfillRun(supa, nowMs = Date.now()) {
  if (!inWindow(nowMs)) return { status: 'outside_window', ...await backfillProgress(supa) };
  const nowIso = new Date(nowMs).toISOString();
  const { data: state, error: stateError } = await supa.from('coverage_state').select('*').eq('id', 1).maybeSingle();
  if (stateError) throw new Error('coverage_state: ' + stateError.message);
  const backoff = Number(state?.backoff_minutes) || 0;
  if (state?.paused_until && Date.parse(state.paused_until) > nowMs) return { status: 'paused', until: state.paused_until, ...await backfillProgress(supa) };
  const since = new Date(nowMs - RECENT_429_MIN * 6e4).toISOString();
  const failed = await paged((a, b) => supa.from('price_sync_status').select('symbol,error_message').eq('last_status', 'error').gte('last_synced_at', since).order('symbol').range(a, b));
  if (failed.some(r => /\b429\b/.test(r.error_message || ''))) {
    const minutes = Math.min(BACKOFF_MAX_MIN, backoff ? backoff * 2 : BACKOFF_FIRST_MIN), until = new Date(nowMs + minutes * 6e4).toISOString();
    await supa.from('coverage_state').update({ paused_until: until, backoff_minutes: minutes, updated_at: nowIso }).eq('id', 1);
    return { status: 'paused_429', minutes, until, ...await backfillProgress(supa) };
  }
  const queue = await paged((a, b) => supa.from('coverage_backfill').select('symbol,dollars,enrolled_at').order('symbol').range(a, b));
  const recent = queue.filter(r => r.enrolled_at && Date.parse(r.enrolled_at) > nowMs - 2 * 864e5).map(r => r.symbol);
  let waiting = 0;
  for (let i = 0; i < recent.length; i += 100) {
    const { data, error } = await supa.from('price_sync_status').select('symbol').eq('last_status', 'pending').in('symbol', recent.slice(i, i + 100));
    if (error) throw new Error('price_sync_status: ' + error.message);
    waiting += (data || []).length;
  }
  if (waiting >= BACKFILL_IN_FLIGHT_MAX) return { status: 'waiting', waiting, ...await backfillProgress(supa) };
  const blocked = await symbolsOf(supa, 'sync_blocklist');
  const todo = queue.filter(r => !r.enrolled_at).sort((a, b) => (b.dollars - a.dollars) || (a.symbol < b.symbol ? -1 : 1));
  const next = todo.filter(r => !blocked.has(r.symbol)).slice(0, BACKFILL_PER_RUN);
  for (const row of todo.filter(r => blocked.has(r.symbol))) await supa.from('coverage_backfill').delete().eq('symbol', row.symbol);   // blocklisted: never enrolled
  await enroll(supa, next, 'backfill', nowIso);
  for (const row of next) await supa.from('coverage_backfill').update({ enrolled_at: nowIso }).eq('symbol', row.symbol);
  if (backoff) await supa.from('coverage_state').update({ backoff_minutes: 0, updated_at: nowIso }).eq('id', 1);
  return { status: next.length ? 'enrolled' : 'done', enrolled: next.length, symbols: next.map(r => r.symbol), ...await backfillProgress(supa) };
}
