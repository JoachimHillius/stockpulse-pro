import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { yahooSession, YAHOO_UA, type YahooSession } from "../_shared/yahoo.ts";
import { loadMag7 } from "../_shared/mag7.js";
import { guard } from '../_shared/guard.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

// Keep in sync with WATCHLIST in index.html (same list rsi-scan uses)
const BUILT_IN_WATCHLIST = [
'A', 'AA', 'AAL', 'AAPL', 'ADBE', 'AEP', 'AMD', 'AMZN', 'APD', 'APLD', 'AVGO', 'AXP', 'B', 'BABA', 'BAC',
  'BE', 'BMNR', 'BTDR', 'C', 'CAR', 'CCJ', 'CEG', 'CELH', 'CENX', 'CIFR', 'CL', 'CLF', 'CLSK', 'CMG', 'COIN',
  'COP', 'COST', 'CRCL', 'CRH', 'CRM', 'CSTM', 'CTVA', 'CVS', 'CVX', 'D', 'DAL', 'DUK', 'EEM', 'ET', 'EXC',
  'FANG', 'FCX', 'FLNC', 'FMC', 'FNMA', 'FSLR', 'GDX', 'GLD', 'GOOGL', 'HL', 'HOOD', 'HUM', 'HYG', 'IBIT',
  'INTC', 'IREN', 'IWM', 'JPM', 'KALU', 'KMI', 'KO', 'LEVI', 'LIN', 'MARA', 'MDLZ', 'META', 'MLM', 'MNST',
  'MO', 'MRNA', 'MRVL', 'MSFT', 'MSTR', 'MU', 'NEE', 'NEM', 'NFLX', 'NKE', 'NUE', 'NVDA', 'ONDS', 'ORCL',
  'OXY', 'PEP', 'PFE', 'PG', 'PL', 'PLTR', 'PM', 'PSX', 'PTON', 'PYPL', 'QBTS', 'QCOM', 'QQQ', 'R', 'RIG',
  'RIO', 'RIVN', 'RR', 'RS', 'SCHW', 'SHEL', 'SLB', 'SLV', 'SMCI', 'SOFI', 'SOXL', 'SPY', 'SRE', 'T', 'TMUS',
  'TSLA', 'TTD', 'TTE', 'UNF', 'UNH', 'V', 'VST', 'VZ', 'WFC', 'WMB', 'WMT', 'WULF', 'XEL', 'XLE', 'XOM',
];

const BATCH_SIZE = 100;
const CONCURRENCY = 4;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REHANDSHAKES = 3;
// Gate: ET weekdays, 04:00 through the 20:05 final run (minutes after midnight).
const WINDOW_START_MIN = 4 * 60;
const WINDOW_END_MIN = 20 * 60 + 5;
const SYMBOL_RE = /^[A-Z][A-Z.\-]{0,5}$/;
const QUOTE_FIELDS = ['symbol', 'regularMarketPrice', 'regularMarketChange', 'regularMarketChangePercent', 'regularMarketPreviousClose',
  'regularMarketVolume', 'regularMarketTime', 'marketState', 'preMarketPrice', 'preMarketChange', 'preMarketChangePercent',
  'postMarketPrice', 'postMarketChange', 'postMarketChangePercent', 'regularMarketOpen', 'regularMarketDayHigh', 'regularMarketDayLow'].join(',');

const etFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
function insideWindow(): boolean {
  const parts = etFormatter.formatToParts(new Date());
  const pick = (type: string) => parts.find(p => p.type === type)?.value || '';
  const weekday = pick('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const minutes = (Number(pick('hour')) % 24) * 60 + Number(pick('minute')); // hour12:false can render midnight as "24"
  return minutes >= WINDOW_START_MIN && minutes <= WINDOW_END_MIN;
}

async function pagedSymbols(supa: any, table: string): Promise<string[]> {
  const PAGE = 1000; const out: string[] = []; let from = 0;
  while (true) {
    const { data, error } = await supa.from(table).select('symbol').order('symbol').range(from, from + PAGE - 1);
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    (data || []).forEach((r: any) => out.push(r.symbol));
    if (!data || data.length < PAGE) break;
    from += PAGE; if (from > 100000) break;
  }
  return out;
}

async function loadUniverse(supa: any): Promise<{ all: string[]; watch: Set<string>; etfs: Map<string, string | null>; legacy: Set<string> }> {
  const all = new Set<string>(BUILT_IN_WATCHLIST);
  const watch = new Set<string>(BUILT_IN_WATCHLIST);   // STEP 257: the Watchlist page = the built-in list + user_watchlist (priced right after the movers' lists)
  for (const table of ['user_watchlist', 'rsi_universe']) {
    for (const raw of await pagedSymbols(supa, table)) {
      const sym = String(raw ?? '').trim().toUpperCase();
      if (SYMBOL_RE.test(sym)) { all.add(sym); if (table === 'user_watchlist') watch.add(sym); }
    }
  }
  // STEP 179: scanned whatever the watchlist says — the MAG 7+ stocks, the index / sector ETFs their alerts use,
  // and (below) their bull / bear ETFs.
  for (const sym of ['QQQ', 'SPY', 'SQQQ', 'PSQ', 'SMH', 'XLK', 'XLC', 'XLY']) all.add(sym);
  try { for (const sym of await loadMag7(supa)) all.add(sym); }
  catch (e) { console.error('[price-scan]', String(e).slice(0, 120)); }   // the rest of the scan still runs
  const { data: etfs, error: etfError } = await supa.from('nextday_etf').select('long_etf, inverse_etf');
  if (etfError) console.error('[price-scan] nextday_etf read failed:', etfError.message);   // the rest of the scan still runs
  for (const row of etfs || []) {
    for (const raw of [row.long_etf, row.inverse_etf]) {
      const sym = String(raw ?? '').trim().toUpperCase();
      if (SYMBOL_RE.test(sym)) all.add(sym);
    }
  }
  // The ETFs tab: the priced leveraged / inverse ETFs (etf_priced_symbols). Their quotes go to etf_live, never to price_live (see the write below).
  const etfMap = new Map<string, string | null>();   // ETF → its underlying ticker
  const legacy = new Set(all);   // already priced for other features (the nextday ETFs such as SQQQ): these keep going to price_live too
  try {
    const { data: priced, error: pricedError } = await supa.rpc('etf_priced_symbols');
    if (pricedError) throw new Error(pricedError.message);
    const wanted = new Set<string>((priced || []).map((r: any) => String(r.symbol)));
    for (const raw of await pagedSymbols(supa, 'etf_symbols')) { const sym = String(raw ?? '').trim().toUpperCase(); if (wanted.has(sym)) etfMap.set(sym, null); }
    const { data: under } = await supa.from('etf_symbols').select('symbol, underlying').eq('active', true).in('symbol', [...etfMap.keys()].slice(0, 1000));
    for (const row of under || []) etfMap.set(String(row.symbol), row.underlying ? String(row.underlying).toUpperCase() : null);
  } catch (e) { console.error('[price-scan] etf list failed:', String(e).slice(0, 120)); }   // the rest of the scan still runs
  for (const sym of etfMap.keys()) if (!all.has(sym)) all.add(sym);
  return { all: [...all].sort(), watch, etfs: etfMap, legacy };
}

const num = (value: unknown, decimals = 4): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10 ** decimals) / 10 ** decimals : null;
};

// STEP 286: New York trading date of a Yahoo quote time (epoch seconds). Charts draw a live candle only when this is today's date.
const etDateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const etDate = (epochSeconds: unknown): string | null => epochSeconds ? etDateFormatter.format(new Date(Number(epochSeconds) * 1000)) : null;

// Extended-hours values are only meaningful for the current session: Yahoo keeps yesterday's post-market fields during PRE.
function quoteToRow(q: any, symbol: string, nowIso: string): any | null {
  const price = num(q.regularMarketPrice);
  if (price === null) return null; // nothing usable: leave the previous row in place
  const state = typeof q.marketState === 'string' ? q.marketState : null;
  let ext: { p: unknown, c: unknown, pct: unknown } = { p: null, c: null, pct: null };
  if (state === 'PRE') ext = { p: q.preMarketPrice, c: q.preMarketChange, pct: q.preMarketChangePercent };
  else if (state === 'POST' || state === 'POSTPOST') ext = { p: q.postMarketPrice, c: q.postMarketChange, pct: q.postMarketChangePercent };
  return {
    symbol, price,
    change: num(q.regularMarketChange), change_pct: num(q.regularMarketChangePercent), prev_close: num(q.regularMarketPreviousClose),
    volume: q.regularMarketVolume != null && Number.isFinite(Number(q.regularMarketVolume)) ? Math.round(Number(q.regularMarketVolume)) : null,
    market_state: state,
    ext_price: num(ext.p), ext_change: num(ext.c), ext_change_pct: num(ext.pct),
    day_open: num(q.regularMarketOpen), day_high: num(q.regularMarketDayHigh), day_low: num(q.regularMarketDayLow), quote_date: etDate(q.regularMarketTime),
    quote_time: q.regularMarketTime ? new Date(Number(q.regularMarketTime) * 1000).toISOString() : null,
    updated_at: nowIso,
  };
}

Deno.serve(guard(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  const startedAt = Date.now();

  try {
    const body = await req.json().catch(() => ({}));
    if (!body.force && !insideWindow()) return json({ ran: false, skipped: 'outside window' });

    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { all: symbols, watch, etfs: leveraged, legacy } = await loadUniverse(supa);

    // One handshake per run; a 401 triggers a (serialised) re-handshake, at most MAX_REHANDSHAKES times.
    let session: YahooSession | null = await yahooSession(FETCH_TIMEOUT_MS);
    if (!session) return json({ ran: true, symbols: symbols.length, ok: 0, missing: symbols.length, requests: 0, error: 'yahoo_handshake_failed', ms: Date.now() - startedAt }, 502);
    let rehandshakes = 0; let refresh: Promise<void> | null = null;
    const rehandshake = async (stale: YahooSession) => {
      if (session !== stale) return; // another worker already refreshed it
      if (!refresh) refresh = (async () => { rehandshakes++; session = await yahooSession(FETCH_TIMEOUT_MS) || session; })().finally(() => { refresh = null; });
      await refresh;
    };

    // STEP 257: the quotes are fetched and WRITTEN in three groups, so the stocks that matter appear first (at 4:00 AM the whole list used to be written only at the end, ~4:10):
    //   1 = yesterday's after-hours movers + the runner / phase / fast lists (price_priority_symbols), 2 = the Watchlist page, 3 = everyone else.
    let priority: string[] = [];
    try {
      const { data, error } = await supa.rpc('price_priority_symbols');
      if (error) console.error('[price-scan] priority list:', error.message);   // without it the scan simply runs in the old order
      else priority = (data || []).map((r: any) => String(r.symbol));
    } catch (e) { console.error('[price-scan] priority list failed:', String(e).slice(0, 80)); }
    // An ETF is priced early (group 1) when its underlying is on the priority list — a mover's bull / bear ETFs move with it — and otherwise right after the Watchlist (group 2).
    const prioritySet = new Set(priority);
    const etfEarly = [...leveraged].filter(([sym, under]) => !prioritySet.has(sym) && under && prioritySet.has(under)).map(([sym]) => sym);
    const inUniverse = new Set(symbols), g1 = [...priority, ...etfEarly].filter(sym => inUniverse.has(sym)), seen = new Set(g1);
    const g2 = symbols.filter(sym => (watch.has(sym) || leveraged.has(sym)) && !seen.has(sym)); g2.forEach(sym => seen.add(sym));
    const g3 = symbols.filter(sym => !seen.has(sym));

    const nowIso = new Date().toISOString();
    let written = 0;
    const statuses: Record<string, number> = {};
    let requests = 0;

    const fetchGroup = async (list: string[]): Promise<any[]> => {
      const rows: any[] = [];
      const batches: string[][] = [];
      for (let i = 0; i < list.length; i += BATCH_SIZE) batches.push(list.slice(i, i + BATCH_SIZE));
      let cursor = 0;
      const worker = async () => {
        while (cursor < batches.length) {
          const batch = batches[cursor++];
          const yahooToOurs = new Map(batch.map(s => [s.replace('.', '-'), s]));
          for (let attempt = 0; attempt <= MAX_REHANDSHAKES; attempt++) {
            const used = session!;
            requests++;
            try {
              const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent([...yahooToOurs.keys()].join(','))}&fields=${QUOTE_FIELDS}&crumb=${encodeURIComponent(used.crumb)}`;
              const res = await fetch(url, { headers: { 'User-Agent': YAHOO_UA, Cookie: used.cookie }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
              statuses[res.status] = (statuses[res.status] || 0) + 1;
              if (res.status === 401 && rehandshakes < MAX_REHANDSHAKES) { try { await res.body?.cancel(); } catch (_) { /* ignore */ } await rehandshake(used); continue; }
              if (!res.ok) { try { await res.body?.cancel(); } catch (_) { /* ignore */ } console.error('[price-scan] batch HTTP', res.status); break; }
              const result = (await res.json())?.quoteResponse?.result || [];
              for (const q of result) {
                const symbol = yahooToOurs.get(String(q.symbol));
                const row = symbol ? quoteToRow(q, symbol, nowIso) : null;
                if (row) rows.push(row);
              }
              break;
            } catch (e) {
              statuses['exc'] = (statuses['exc'] || 0) + 1;
              console.error('[price-scan] batch failed:', String(e).slice(0, 80));
              break;
            }
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      return rows;
    };

    for (const group of [g1, g2, g3]) {
      if (!group.length) continue;
      const rows = await fetchGroup(group);
      // Symbols Yahoo didn't return (or returned without a price) are simply not written, so their previous row stays.
      // ETF quotes go to their own table so nothing that reads price_live (stock scans, alerts, meters, alarms) ever sees them
      for (const [table, part] of [['price_live', rows.filter(row => !leveraged.has(row.symbol) || legacy.has(row.symbol))], ['etf_live', rows.filter(row => leveraged.has(row.symbol))]] as const) {
        for (let i = 0; i < part.length; i += 500) {
          const { error } = await supa.from(table).upsert(part.slice(i, i + 500), { onConflict: 'symbol' });
          if (error) throw new Error(`${table} upsert failed: ` + error.message);
        }
      }
      written += rows.length;
    }
    const ms = Date.now() - startedAt;
    console.log(`[price-scan] symbols=${symbols.length} first=${g1.length}+${g2.length} ok=${written} missing=${symbols.length - written} requests=${requests} statuses=${JSON.stringify(statuses)} rehandshakes=${rehandshakes} ms=${ms}`);
    return json({ ran: true, symbols: symbols.length, ok: written, missing: symbols.length - written, requests, statuses, rehandshakes, ms });
  } catch (e) {
    console.error('[price-scan]', String(e).slice(0, 200));
    return json({ error: String(e) }, 500);
  }
}));
