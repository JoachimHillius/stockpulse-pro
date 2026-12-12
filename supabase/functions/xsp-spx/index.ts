// xsp-spx (STEP 136): records SPX / XSP / SPY at 2:00, 3:55 and 4:00 PM ET into public.xsp_spx_days (the owner's rows) and
// sends the 2:00 PM strikes to Telegram through telegram_outbox.
//  mode "auto" (default, pg_cron): 2 PM hour → record + alert once, then the 2:00 spread quotes; 3:55 PM → the 3:55 spread quotes;
//    4 PM hour → record 3:55 and 4:00 prices. Any other time: nothing.
//  Spread quotes (STEP 141) are Yahoo option bid/ask of the row's own strikes, 0DTE: may be ~15 min delayed. A leg Yahoo does not return leaves the quote empty.
//    pg_cron runs in UTC, so both daylight-saving variants are scheduled and this New York time check drops the wrong one.
//  2 PM risk score (STEP 142): from the 10:00–14:00 SPX and ^VIX 5-minute bars, saved with the 2:00 row; rules.js holds the math.
//  mode "backfill": every trading day Yahoo's 5-minute data still holds. Never overwrites an existing row.
//  mode "quarter" (STEP 145): the 15-minute snapshots 2:15 … 3:45 PM into xsp_spx_15min + one Telegram message each.
//  mode "event_lights" (STEP 151): sets the stored light of past event days to red.
//  mode "risk": fills the risk score of stored days that have none.
//  The fixed 2:00 PM light: worked out once from the same 10:00–2:00 bars, stored in its own columns (risk_*_1400 …), never overwritten (the database also locks it).
//    The light is LEARNED per product from every finished past day (logistic regression, rules.js): win chance → 🟢 85+ 🟡 75–84 🟠 60–74 🔴 <60. It goes into the 2:00 PM Telegram message.
//  mode "light1400": fills the 2:00 PM light of stored days that have none, from the stored values (no Yahoo).
// Strikes, entries and notes the user typed are never overwritten.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { etToday, isUsTradingDay } from '../_shared/market-days.ts';
import { alertText, eventOn, eventResult, light1400Columns, quarterText, riskLight, riskResult, slotAt, spreadQuote, spxStrikes, xspStrikes } from './rules.js';
import { yahooSession, YAHOO_UA } from '../_shared/yahoo.ts';
import { guard } from '../_shared/guard.ts';

const TABLE = 'xsp_spx_days';
const QUARTER_TABLE = 'xsp_spx_15min';
const YAHOO = { spx: '^GSPC', xsp: '^XSP', spy: 'SPY' } as const;
type Name = keyof typeof YAHOO;
type Bar = { o: number | null; h: number | null; l: number | null; c: number | null };

const round2 = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100) / 100);
// One formatter each, built once: creating one per bar (tens of thousands of bars) used up the function's compute limit
const etTimeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const etTime = (seconds: number) => etTimeFormat.format(new Date(seconds * 1000));
const etDateOfTimestamp = (seconds: number) => etDayFormat.format(new Date(seconds * 1000));

async function yahoo(symbol: string, query: string) {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`,
      { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StockPulse/1.0)' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) { await res.body?.cancel(); return []; }
    const r = (await res.json())?.chart?.result?.[0];
    const q = r?.indicators?.quote?.[0] || {};
    return (r?.timestamp || []).map((t: number, i: number) => ({ t, o: q.open?.[i] ?? null, h: q.high?.[i] ?? null, l: q.low?.[i] ?? null, c: q.close?.[i] ?? null }));
  } catch (e) {
    console.error(`[xsp-spx] Yahoo ${symbol}: ${String(e).slice(0, 120)}`);
    return [];
  }
}

// { 'YYYY-MM-DD': { '14:00': bar, … } } from 5-minute bars, plus the daily closes
async function load(name: Name, range: string) {
  const [five, daily] = await Promise.all([yahoo(YAHOO[name], `interval=5m&range=${range}`), yahoo(YAHOO[name], 'interval=1d&range=6mo')]);
  const bars: Record<string, Record<string, Bar>> = {}, closes: Record<string, number> = {};
  for (const b of five) (bars[etDateOfTimestamp(b.t)] ||= {})[etTime(b.t)] = b;
  for (const b of daily) if (b.c != null) closes[etDateOfTimestamp(b.t)] = b.c;
  return { bars, closes };
}
type Series = Record<Name, Awaited<ReturnType<typeof load>>>;
async function loadAll(range: string): Promise<Series> {
  const [spx, xsp, spy] = await Promise.all([load('spx', range), load('xsp', range), load('spy', range)]);
  return { spx, xsp, spy };
}

// STEP 142: ^VIX 5-minute bars by day and time, like load() but without the daily closes
async function loadVix(range: string) {
  const bars: Record<string, Record<string, Bar>> = {};
  for (const b of await yahoo('^VIX', `interval=5m&range=${range}`)) (bars[etDateOfTimestamp(b.t)] ||= {})[etTime(b.t)] = b;
  return bars;
}

// The 2 PM risk columns for day d from the 10:00–14:00 bars (nothing after 2 PM is used). Null when a bar is missing; no VIX bars still scores.
// `strikes` = the row's own short strikes and 2:00 XSP price, so a strike you edited is what the cushion is measured against.
function riskResultFor(s: Series, vix: Record<string, Record<string, Bar>>, d: string,
  strikes: { spx_short: number | null; xsp_short: number | null; xsp_1400: number | null }) {
  const day = s.spx.bars[d];
  const bars = [10, 11, 12, 13].flatMap(h => [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map(m => day?.[`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`]));
  if (!day?.['14:00']?.o || bars.some(b => !b || b.o == null || b.h == null || b.l == null || b.c == null)) return null;
  return riskResult({ bars: bars.map(b => ({ o: b!.o, h: b!.h, l: b!.l, c: b!.c })), price14: day['14:00'].o,
    vix10: vix[d]?.['10:00']?.o ?? null, vix14: vix[d]?.['14:00']?.o ?? null,
    spxShort: strikes.spx_short, xspShort: strikes.xsp_short, xspPrice14: strikes.xsp_1400 }, d);
}
function riskColumns(s: Series, vix: Record<string, Record<string, Bar>>, d: string,
  strikes: { spx_short: number | null; xsp_short: number | null; xsp_1400: number | null }) {
  const result = riskResultFor(s, vix, d, strikes);
  if (!result) return null;
  const i = result.inputs, n = (v: number | null) => (v == null ? null : Math.round(v * 10000) / 10000);
  return { risk_trend_pct: n(i.trend_pct), risk_up_share: n(i.up_share), risk_r2: n(i.r2), risk_chop_ratio: n(i.chop_ratio), risk_wick_pct: n(i.wick_pct),
    risk_drop_pts: n(i.drop_pts), risk_range_pos: n(i.range_pos), risk_vix_chg_pct: n(i.vix_chg_pct), risk_expected_move: n(i.expected_move),
    risk_cushion_spx_em: n(i.cushion_spx_em), risk_cushion_xsp_em: n(i.cushion_xsp_em),
    risk_score: result.score, risk_light: result.light, risk_reason: result.reason };
}

// the 2:00 PM light of one day, from the risk result and the row's own prices and strikes (a null price counts as missing, not 0)
const num = (v: unknown) => (v == null ? NaN : Number(v));
// deno-lint-ignore no-explicit-any
function light1400From(result: any, row: Record<string, unknown>, past: Record<string, unknown>[], source: string) {
  const i = result.inputs, n = (v: number | null) => (v == null ? null : Math.round(v * 10000) / 10000);   // rounded like the stored columns, so a later backfill sees the same numbers
  const today = { d: row.d, spx_1400: row.spx_1400, spx_long: row.spx_long, xsp_1400: row.xsp_1400, xsp_long: row.xsp_long,
    risk_expected_move: n(i.expected_move), risk_trend_pct: n(i.trend_pct), risk_up_share: n(i.up_share), risk_r2: n(i.r2), risk_wick_pct: n(i.wick_pct),
    risk_range_pos: n(i.range_pos), risk_drop_pts: n(i.drop_pts), risk_vix_chg_pct: n(i.vix_chg_pct) };
  return light1400Columns({ score: result.score, light: result.light, reason: result.reason, today, past, source, at: new Date().toISOString() });
}
// every finished day before `d` (the 4 PM price is stored): what the 2:00 PM light learns from
async function pastDays(supa: any, owner: string, d: string) {
  const { data, error } = await supa.from(TABLE).select('*').eq('user_id', owner).lt('d', d).limit(2000);
  if (error) throw new Error(error.message);
  return (data || []).filter((r: Record<string, unknown>) => r.spx_1600 != null);
}

// 14:00 = open of the 14:00 bar; 15:55 = close of the 15:50 bar. XSP falls back to SPX ÷ 10 and says so.
function dayPrices(s: Series, d: string) {
  let calculated = false;
  const pick = (name: Name, time: string, field: 'o' | 'c') => round2(s[name].bars[d]?.[time]?.[field]);
  const withXsp = (own: number | null, spx: number | null) => {
    if (own != null || spx == null) return own;
    calculated = true;
    return round2(spx / 10);
  };
  const spx1400 = pick('spx', '14:00', 'o'), spx1555 = pick('spx', '15:50', 'c');
  const prices = {
    spx_1400: spx1400, spy_1400: pick('spy', '14:00', 'o'), xsp_1400: withXsp(pick('xsp', '14:00', 'o'), spx1400),
    spx_1555: spx1555, spy_1555: pick('spy', '15:50', 'c'), xsp_1555: withXsp(pick('xsp', '15:50', 'c'), spx1555),
  };
  return { prices, calculated };
}

// 4:00 = official close: price_history for SPX / SPY when given, else Yahoo's daily close
function closePrices(s: Series, d: string, history: Record<string, number>) {
  const spx = round2(history[`SPX ${d}`] ?? s.spx.closes[d]);
  const xsp = round2(s.xsp.closes[d] ?? (spx == null ? null : spx / 10));
  return { spx_1600: spx, spy_1600: round2(history[`SPY ${d}`] ?? s.spy.closes[d]), xsp_1600: xsp };
}

function strikes(prices: { spx_1400: number | null; xsp_1400: number | null }) {
  const x = xspStrikes(prices.xsp_1400!), s = spxStrikes(prices.spx_1400!);
  return { xsp_long: x.long, xsp_short: x.short, spx_long: s.long, spx_short: s.short };
}

// Yahoo's 0DTE chain (expiry = today) for the index; null when Yahoo has none for that date (it falls back to the nearest expiry, never use that)
// deno-lint-ignore no-explicit-any
async function todaysCalls(session: { cookie: string; crumb: string }, symbol: string, today: string): Promise<any[] | null> {
  const [y, m, d] = today.split('-').map(Number), stamp = Date.UTC(y, m - 1, d) / 1000;
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(symbol)}?date=${stamp}&crumb=${encodeURIComponent(session.crumb)}`,
      { headers: { 'User-Agent': YAHOO_UA, Cookie: session.cookie }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const chain = (await res.json())?.optionChain?.result?.[0]?.options?.[0];
    return chain && Math.abs(Number(chain.expirationDate) - stamp) < 86400 ? chain.calls || [] : null;
  } catch (e) {
    console.error(`[xsp-spx] chain ${symbol}: ${String(e).slice(0, 120)}`);
    return null;
  }
}

// bid / ask / mark of the spread (long call − short call) for each kind's own strikes; a kind Yahoo has no full quote for is left out
// deno-lint-ignore no-explicit-any
async function spreadQuotes(session: { cookie: string; crumb: string }, today: string, row: any, kinds: readonly ('xsp' | 'spx')[]) {
  const found: Record<string, { bid: number; ask: number; mark: number }> = {};
  for (const kind of kinds) {
    const calls = await todaysCalls(session, kind === 'xsp' ? '^XSP' : '^SPX', today);
    // deno-lint-ignore no-explicit-any
    const leg = (strike: number) => { const c = (calls || []).find((x: any) => Math.abs(Number(x.strike) - strike) < 0.001); return c ? { bid: Number(c.bid), ask: Number(c.ask) } : null; };
    const q = spreadQuote(leg(Number(row[`${kind}_long`])), leg(Number(row[`${kind}_short`])));
    if (q) found[kind] = q;
  }
  return found;
}

// bid / ask / mark of today's row spreads at "1400" or "1555". Never overwrites a quote already stored.
// deno-lint-ignore no-explicit-any
async function recordQuotes(supa: any, owner: string, today: string, slot: '1400' | '1555') {
  const { data: row } = await supa.from(TABLE).select('*').eq('user_id', owner).eq('d', today).maybeSingle();
  if (!row) return 'no_row';
  const kinds = (['xsp', 'spx'] as const).filter(k => row[`${k}_sp_${slot}_mark`] == null && row[`${k}_long`] != null && row[`${k}_short`] != null);
  if (!kinds.length) return 'have_quotes';
  const session = await yahooSession(15000);
  if (!session) return 'no_yahoo_session';
  const update: Record<string, unknown> = {};
  for (const [kind, q] of Object.entries(await spreadQuotes(session, today, row, kinds))) Object.assign(update, { [`${kind}_sp_${slot}_bid`]: q.bid, [`${kind}_sp_${slot}_ask`]: q.ask, [`${kind}_sp_${slot}_mark`]: q.mark });
  if (!Object.keys(update).length) return 'no_quotes';
  const { error } = await supa.from(TABLE).update({ ...update, updated_at: new Date().toISOString() }).eq('user_id', owner).eq('d', today);
  if (error) throw new Error(error.message);
  return 'quotes_saved';
}

// STEP 145: one 15-minute snapshot (2:15 … 3:45 PM) with its Telegram message. Each slot is stored and sent once; a re-run only fills quotes that were missing.
// deno-lint-ignore no-explicit-any
async function recordQuarter(supa: any, owner: string, today: string, slot: string, url: string, key: string) {
  const { data: row } = await supa.from(TABLE).select('*').eq('user_id', owner).eq('d', today).maybeSingle();
  if (!row) return 'no_2pm_row';
  const five = await Promise.all((['spx', 'xsp', 'spy'] as const).map(name => yahoo(YAHOO[name], 'interval=5m&range=1d')));
  const latest = (bars: { t: number; o: number | null; c: number | null }[]) => {   // the slot's own bar (its open), else the last finished bar
    const mine = bars.find(b => etDateOfTimestamp(b.t) === today && etTime(b.t) === slot && b.o != null);
    return round2(mine ? mine.o : [...bars].reverse().find(b => etDateOfTimestamp(b.t) === today && etTime(b.t) < slot && b.c != null)?.c);
  };
  const [spx, xspOwn, spy] = five.map(latest);
  if (spx == null) return 'no_price';
  const xsp = xspOwn ?? round2(spx / 10);
  const xspShort = Number(row.xsp_short), spxShort = Number(row.spx_short);
  let quotes: Record<string, { bid: number; ask: number; mark: number }> = {};
  try {
    const session = await yahooSession(15000);
    if (session) quotes = await spreadQuotes(session, today, row, ['xsp', 'spx']);
  } catch (e) { console.error('[xsp-spx] quarter quotes', String(e).slice(0, 120)); }
  const quoteColumns = Object.fromEntries(Object.entries(quotes).flatMap(([kind, q]) => [[`${kind}_bid`, q.bid], [`${kind}_ask`, q.ask], [`${kind}_mark`, q.mark]]));
  const snapshot = { user_id: owner, d: today, t: slot, spx, xsp, spy, xsp_dist: round2(xsp - xspShort), spx_dist: round2(spx - spxShort), ...quoteColumns };
  const { data: added, error } = await supa.from(QUARTER_TABLE).upsert([snapshot], { onConflict: 'user_id,d,t', ignoreDuplicates: true }).select('t');
  if (error) throw new Error(error.message);
  if (!added?.length) {   // second try: no second message, but a quote Yahoo has now is saved
    const { data: stored } = await supa.from(QUARTER_TABLE).select('*').eq('user_id', owner).eq('d', today).eq('t', slot).maybeSingle();
    const fill = Object.fromEntries(Object.entries(quoteColumns).filter(([k]) => stored && stored[k] == null));
    if (Object.keys(fill).length) await supa.from(QUARTER_TABLE).update(fill).eq('user_id', owner).eq('d', today).eq('t', slot);
    return 'already_recorded';
  }
  const text = quarterText({ slot, xsp, xspShort, spx, spxShort, xspMark: quotes.xsp?.mark, spxMark: quotes.spx?.mark, event: eventOn(today) });
  const { error: outboxError } = await supa.from('telegram_outbox').insert({ text });
  if (outboxError) {   // not queued: remove the row so the next try sends it
    await supa.from(QUARTER_TABLE).delete().eq('user_id', owner).eq('d', today).eq('t', slot);
    throw new Error('outbox: ' + outboxError.message);
  }
  await supa.from(QUARTER_TABLE).update({ sent_at: new Date().toISOString() }).eq('user_id', owner).eq('d', today).eq('t', slot);
  const sent = await fetch(url + '/functions/v1/telegram-outbox', { method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000) });
  await sent.body?.cancel();
  return 'recorded_and_sent';
}

// deno-lint-ignore no-explicit-any
async function readHistory(supa: any, from: string) {
  const { data, error } = await supa.from('price_history').select('symbol, trading_date, close')
    .in('symbol', ['SPX', 'SPY']).gte('trading_date', from).limit(1000);
  if (error) throw new Error('price_history: ' + error.message);
  const map: Record<string, number> = {};
  for (const r of data || []) map[`${r.symbol} ${r.trading_date}`] = Number(r.close);
  return map;
}

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const url = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supa = createClient(url, key);
    const { data: owner, error: ownerError } = await supa.rpc('sp_owner');
    if (ownerError || !owner) throw new Error('no owner');
    const today = etToday();
    const hour = Number(etTime(Date.now() / 1000).slice(0, 2)), minute = Number(etTime(Date.now() / 1000).slice(3, 5));
    const insert = async (rows: Record<string, unknown>[]) => {   // only days that have no row yet
      const { data, error } = await supa.from(TABLE).upsert(rows, { onConflict: 'user_id,d', ignoreDuplicates: true }).select('d');
      if (error) throw new Error(error.message);
      return data || [];
    };
    const newRow = (s: Series, d: string, source: string, close: Record<string, number | null>, vix: Record<string, Record<string, Bar>> = {}) => {
      const { prices, calculated } = dayPrices(s, d);
      if (prices.spx_1400 == null) return null;   // no 2:00 PM bar (early close, or data not there yet)
      const strike = strikes(prices);
      return { user_id: owner, d, ...prices, ...close, ...strike, ...riskColumns(s, vix, d, { ...strike, xsp_1400: prices.xsp_1400 }), source, note: calculated ? 'XSP calculated from SPX' : null };
    };
    // fills the risk columns of one stored row when it has none yet (never overwrites a score)
    const fillRisk = async (s: Series, vix: Record<string, Record<string, Bar>>, row: Record<string, unknown>) => {
      if (row.risk_score != null) return false;
      const columns = riskColumns(s, vix, String(row.d), { spx_short: Number(row.spx_short), xsp_short: Number(row.xsp_short), xsp_1400: Number(row.xsp_1400) });
      if (!columns) return false;
      const { error } = await supa.from(TABLE).update({ ...columns, updated_at: new Date().toISOString() }).eq('user_id', owner).eq('d', row.d);
      if (error) throw new Error(error.message);
      return true;
    };

    // The 2:00 PM light is written only while risk_at_1400 is empty: stored once, never overwritten (the database trigger agrees).
    const storeLight = async (d: unknown, columns: Record<string, unknown> | null) => {
      if (!columns) return false;
      const { data, error } = await supa.from(TABLE).update(columns).eq('user_id', owner).eq('d', d).is('risk_at_1400', null).select('d');
      if (error) throw new Error(error.message);
      return (data || []).length > 0;
    };
    const fillLight = async (s: Series, vix: Record<string, Record<string, Bar>>, row: Record<string, unknown>, source: string) => {
      if (row.risk_at_1400 != null) return false;
      const result = riskResultFor(s, vix, String(row.d), { spx_short: num(row.spx_short), xsp_short: num(row.xsp_short), xsp_1400: num(row.xsp_1400) });
      return result ? await storeLight(row.d, light1400From(result, row, await pastDays(supa, owner, String(row.d)), source)) : false;
    };

    if (body.mode === 'light1400') {   // one-off: past days, each learned ONLY from the days before it (no look-ahead), from the stored numbers
      const { data: stored, error } = await supa.from(TABLE).select('*').eq('user_id', owner).limit(2000);
      if (error) throw new Error(error.message);
      const all = (stored || []).sort((a, b) => String(a.d).localeCompare(String(b.d)));
      let filled = 0;
      for (const row of all.filter(r => r.risk_at_1400 == null && r.risk_score != null)) {
        const before = all.filter(r => String(r.d) < String(row.d) && r.spx_1600 != null);
        const columns = light1400Columns({ score: num(row.risk_score), light: row.risk_light, reason: row.risk_reason, today: row, past: before, source: 'backfill', at: new Date().toISOString() });
        if (await storeLight(row.d, columns)) filled++;
      }
      return Response.json({ status: 'ok', checked: all.length, filled });
    }

    if (body.mode === 'backfill') {
      const [s, vix] = await Promise.all([loadAll('60d'), loadVix('60d')]);
      const days = Object.keys(s.spx.bars).filter(d => isUsTradingDay(d) && (d < today || (d === today && hour >= 16))).sort();
      if (!days.length) return Response.json({ status: 'no_data' }, { status: 502 });
      const history = await readHistory(supa, days[0]);
      const rows = days.map(d => newRow(s, d, 'backfill', closePrices(s, d, history), vix)).filter(r => r != null);
      const added = await insert(rows as Record<string, unknown>[]);
      return Response.json({ status: 'ok', days: rows.length, added: added.length, from: rows[0]?.d, to: rows.at(-1)?.d });
    }

    if (body.mode === 'event_lights') {   // one-off (STEP 151): stored days that fall on an event date → the forced light + the event as the reason; the score stays
      const { data: stored, error } = await supa.from(TABLE).select('d, risk_score').eq('user_id', owner).limit(1000);
      if (error) throw new Error(error.message);
      const changed: Record<string, string> = {};
      for (const row of stored || []) {
        const event = eventOn(row.d);
        if (!event || row.risk_score == null) continue;
        // the score decides the calculated light again (the stored light was already forced), then the event's level is applied
        const forced = eventResult(event, row.risk_score, riskLight(row.risk_score));
        const { error: updateError } = await supa.from(TABLE).update({ risk_light: forced.light, risk_reason: forced.reason, updated_at: new Date().toISOString() }).eq('user_id', owner).eq('d', row.d);
        if (updateError) throw new Error(updateError.message);
        changed[row.d] = forced.light;
      }
      return Response.json({ status: 'ok', changed });
    }

    if (body.mode === 'risk') {   // one-off: scores the days that are stored without a risk score (the 60 days Yahoo's 5-minute bars still hold)
      // only SPX and VIX are needed (XSP/SPY prices come from the stored row); loading all three hit the function's compute limit
      const [spx, vix] = await Promise.all([load('spx', '60d'), loadVix('60d')]);
      const s = { spx } as unknown as Series;
      const { data: stored, error } = await supa.from(TABLE).select('*').eq('user_id', owner).is('risk_score', null).limit(1000);
      if (error) throw new Error(error.message);
      let filled = 0;
      for (const row of stored || []) if (await fillRisk(s, vix, row)) filled++;
      return Response.json({ status: 'ok', checked: (stored || []).length, filled });
    }

    if (body.mode === 'quarter') {   // pg_cron fires at each slot and 2 minutes later; any other time does nothing
      const slot = slotAt(hour, minute);
      if (!isUsTradingDay(today) || !slot) return Response.json({ status: 'outside_window' });
      return Response.json({ status: await recordQuarter(supa, owner, today, slot, url, key) });
    }

    const quoteWindow = hour === 15 && minute >= 55;   // the 3:55 PM quotes
    if (!isUsTradingDay(today) || (hour !== 14 && hour !== 16 && !quoteWindow)) return Response.json({ status: 'outside_window' });
    if (quoteWindow) return Response.json({ status: await recordQuotes(supa, owner, today, '1555') });
    const [s, vix] = await Promise.all([loadAll('5d'), hour === 14 || hour === 16 ? loadVix('5d') : Promise.resolve({})]);

    if (hour === 14) {
      const { prices, calculated } = dayPrices(s, today);
      if (prices.spx_1400 == null) return Response.json({ status: 'no_2pm_bar' });
      // only the 2:00 prices: the 3:55 bar does not exist yet
      const added = await insert([{ user_id: owner, d: today, spx_1400: prices.spx_1400, xsp_1400: prices.xsp_1400, spy_1400: prices.spy_1400,
        ...strikes(prices), source: 'live', note: calculated ? 'XSP calculated from SPX' : null }]);
      const riskNow = async () => {   // the risk score is saved even if the quotes fail; a failure here must not stop the alert or the quotes
        try {
          const { data: stored } = await supa.from(TABLE).select('*').eq('user_id', owner).eq('d', today).maybeSingle();
          return stored ? ((await fillRisk(s, vix, stored)) ? 'risk_saved' : 'no_risk') : 'no_row';
        } catch (e) { console.error('[xsp-spx] risk', String(e).slice(0, 120)); return 'risk_error'; }
      };
      // the 2:00 PM light: a failure here must not stop the alert (it then goes out without the light line) or the quotes
      const lightNow = async (known: Record<string, unknown> | null) => {
        try {
          if (known) return (await storeLight(today, known)) ? 'light_saved' : 'light_kept';
          const { data: stored } = await supa.from(TABLE).select('*').eq('user_id', owner).eq('d', today).maybeSingle();
          return stored ? ((await fillLight(s, vix, stored, 'live')) ? 'light_saved' : 'no_light') : 'no_row';
        } catch (e) { console.error('[xsp-spx] light', String(e).slice(0, 120)); return 'light_error'; }
      };
      if (!added.length) return Response.json({ status: 'already_recorded', risk: await riskNow(), light: await lightNow(null), quotes: await recordQuotes(supa, owner, today, '1400') });   // so the alert goes out once
      let light1400: Record<string, unknown> | null = null;
      try {
        const result = riskResultFor(s, vix, today, { ...strikes(prices), xsp_1400: prices.xsp_1400 });
        if (result) light1400 = light1400From(result, { d: today, spx_1400: prices.spx_1400, xsp_1400: prices.xsp_1400, ...strikes(prices) }, await pastDays(supa, owner, today), 'live');
      } catch (e) { console.error('[xsp-spx] light calc', String(e).slice(0, 120)); }
      const text = alertText({ xsp: prices.xsp_1400!, spx: prices.spx_1400, spy: prices.spy_1400!, xspFromSpx: calculated, event: eventOn(today), light1400 });
      const { error } = await supa.from('telegram_outbox').insert({ text });
      if (error) throw new Error('outbox: ' + error.message);
      const sent = await fetch(url + '/functions/v1/telegram-outbox', { method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000) });
      await sent.body?.cancel();
      return Response.json({ status: 'recorded_2pm', risk: await riskNow(), light: await lightNow(light1400), quotes: await recordQuotes(supa, owner, today, '1400') });   // after the alert, so a slow Yahoo can't delay it
    }

    // 4 PM hour. price_history can still hold a part-day candle for today, so today uses Yahoo's close;
    // the days before are then corrected from price_history.
    const close = closePrices(s, today, {});
    const row = newRow(s, today, 'live', close, vix);   // covers a missed 2 PM run (no late alert)
    if (row) await insert([row]);
    try {   // a missed 2 PM run: the light is worked out now from the same 2:00 PM bars and marked "late"
      const { data: stored } = await supa.from(TABLE).select('*').eq('user_id', owner).eq('d', today).maybeSingle();
      if (stored) await fillLight(s, vix, stored, 'late');
    } catch (e) { console.error('[xsp-spx] late light', String(e).slice(0, 120)); }
    const { prices } = dayPrices(s, today);
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const [k, v] of Object.entries({ ...prices, ...close })) if (v != null && !k.endsWith('_1400')) update[k] = v;
    const { error } = await supa.from(TABLE).update(update).eq('user_id', owner).eq('d', today);
    if (error) throw new Error(error.message);

    const from = new Date(Date.parse(today) - 7 * 864e5).toISOString().slice(0, 10);
    const history = await readHistory(supa, from);
    for (const [k, v] of Object.entries(history)) {
      const [symbol, d] = k.split(' ');
      if (d >= today) continue;
      const { error: fixError } = await supa.from(TABLE).update({ [symbol === 'SPX' ? 'spx_1600' : 'spy_1600']: round2(v) }).eq('user_id', owner).eq('d', d);
      if (fixError) throw new Error(fixError.message);
    }
    return Response.json({ status: 'recorded_close' });
  } catch (e) {
    console.error('[xsp-spx]', String(e).slice(0, 200));
    return Response.json({ status: 'error', error: String(e).slice(0, 160) }, { status: 500 });
  }
}));
