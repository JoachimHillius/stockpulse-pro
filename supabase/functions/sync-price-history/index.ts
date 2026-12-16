import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isUsTradingDay, etDateOfTimestamp } from "../_shared/market-days.ts";
import { expectedSession, sessionOver } from "../_shared/sync-today.ts";
import { guard } from '../_shared/guard.ts';
import { sessionOHL, liveDayBar, writeLiveBar, finalizeBar } from '../_shared/day-bar.ts';
import { orderSyncQueue, type SyncState } from '../_shared/sync-queue.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

const MIN_BARS = 20;

const YAHOO_ALIAS: Record<string, string> = {
  VIX:'^VIX', VVIX:'^VVIX', SPX:'^GSPC', NDX:'^NDX', DJI:'^DJI', DJX:'^DJI',
  RUT:'^RUT', TNX:'^TNX', XAU:'^XAU', BRKB:'BRK-B', BFB:'BF-B',
};

function dedupeByDate(rows: any[]): any[] {
  const byDate = new Map<string, any>();
  for (const row of rows) byDate.set(row.trading_date, row);
  return [...byDate.values()].sort((a, b) => a.trading_date < b.trading_date ? -1 : 1);
}

function parseChart(result: any, symbol: string): any[] {
  const ts = result?.timestamp;
  const q = result?.indicators?.quote?.[0];
  if (!ts || !ts.length || !q) return [];
  const rows: any[] = [];
  for (let i = 0; i < ts.length; i++) {
    if (q.close[i] == null) continue;
    // STEP 294: the session is the New York date of the bar's timestamp, and only real trading days are kept.
    // Yahoo stamps a copy of the last session with "now" on holidays (that wrote Thanksgiving 2026) — never store that.
    const sessionDate = etDateOfTimestamp(ts[i]);
    if (!isUsTradingDay(sessionDate)) continue;
    rows.push({
      symbol,
      trading_date: sessionDate,
      open: q.open[i] != null ? Number(q.open[i].toFixed(4)) : null,
      high: q.high[i] != null ? Number(q.high[i].toFixed(4)) : null,
      low: q.low[i] != null ? Number(q.low[i].toFixed(4)) : null,
      close: q.close[i] != null ? Number(q.close[i].toFixed(4)) : null,
      volume: q.volume[i] != null ? Number(q.volume[i]) : null,
    });
  }
  return rows;
}

async function yahooFetch(fetchSymbol: string, range: string): Promise<{result: any, httpError?: string}> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(fetchSymbol)}?range=${range}&interval=1d`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StockPulseSync/1.0)' } });
  if (!r.ok) return { result: null, httpError: `HTTP ${r.status}` };
  const data = await r.json();
  return { result: data?.chart?.result?.[0] || null };
}

async function fromYahooChart(symbol: string): Promise<{rows: any[], error?: string}> {
  const fetchSymbol = YAHOO_ALIAS[symbol] || symbol;
  try {
    let { result, httpError } = await yahooFetch(fetchSymbol, '10y');
    if (httpError) return { rows: [], error: `${httpError}` };
    if (!result) return { rows: [], error: 'no_result' };
    let rows = parseChart(result, symbol);
    if (rows.length >= MIN_BARS) return { rows };
    const valid: string[] = result?.meta?.validRanges || [];
    // Younger stocks: take whatever history exists, longest range first.
    for (const range of ['max','5y','2y','1y'].filter(r => valid.includes(r))) {
      const attempt = await yahooFetch(fetchSymbol, range);
      if (attempt.httpError || !attempt.result) continue;
      rows = parseChart(attempt.result, symbol);
      if (rows.length >= MIN_BARS) return { rows };
      await new Promise(r => setTimeout(r, 100));
    }
    return { rows: [], error: `chart_thin (bars=${rows.length}, valid=${valid.join('|')||'none'})` };
  } catch (e) {
    return { rows: [], error: 'chart_' + String(e).slice(0,40) };
  }
}

// Incremental path: last month only. Any non-empty result is valid (no MIN_BARS).
async function fromYahooRecent(symbol: string): Promise<{rows: any[], error?: string}> {
  const fetchSymbol = YAHOO_ALIAS[symbol] || symbol;
  try {
    const { result, httpError } = await yahooFetch(fetchSymbol, '1mo');
    if (httpError) return { rows: [], error: httpError };
    if (!result) return { rows: [], error: 'no_result' };
    const rows = parseChart(result, symbol);
    return rows.length >= 1 ? { rows } : { rows: [], error: 'recent_empty' };
  } catch (e) {
    return { rows: [], error: 'recent_' + String(e).slice(0,40) };
  }
}

async function fromYahooCsv(symbol: string): Promise<{rows: any[], error?: string}> {
  const fetchSymbol = YAHOO_ALIAS[symbol] || symbol;
  try {
    const p2 = Math.floor(Date.now() / 1000);
    const p1 = p2 - 10 * 365 * 24 * 60 * 60;
    const url = `https://query2.finance.yahoo.com/v7/finance/download/${encodeURIComponent(fetchSymbol)}?period1=${p1}&period2=${p2}&interval=1d&events=history`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) return { rows: [], error: `csv_HTTP_${r.status}` };
    const text = await r.text();
    if (!text || text.startsWith('{') || text.startsWith('<') || !text.includes(',')) return { rows: [], error: 'csv_no_data' };
    const lines = text.trim().split('\n');
    if (lines.length < 2) return { rows: [], error: 'csv_empty' };
    const rows: any[] = [];
    for (const line of lines.slice(1)) {
      const p = line.split(',');
      if (p.length < 7) continue;
      const close = parseFloat(p[4]);
      if (!isFinite(close)) continue;
      if (!isUsTradingDay(p[0])) continue;   // STEP 294: no rows for holidays / weekends
      rows.push({
        symbol, trading_date: p[0],
        open:  isFinite(parseFloat(p[1])) ? Number(parseFloat(p[1]).toFixed(4)) : null,
        high:  isFinite(parseFloat(p[2])) ? Number(parseFloat(p[2]).toFixed(4)) : null,
        low:   isFinite(parseFloat(p[3])) ? Number(parseFloat(p[3]).toFixed(4)) : null,
        close: Number(close.toFixed(4)),
        volume: isFinite(parseFloat(p[6])) ? Number(parseFloat(p[6])) : null,
      });
    }
    return rows.length >= MIN_BARS ? { rows } : { rows: [], error: `csv_thin (bars=${rows.length})` };
  } catch (e) {
    return { rows: [], error: 'csv_' + String(e).slice(0,40) };
  }
}

async function fetchHistory(symbol: string): Promise<{rows: any[], error?: string, source?: string}> {
  const a = await fromYahooChart(symbol);
  if (a.rows.length >= MIN_BARS) return { rows: a.rows, source: 'chart' };
  const b = await fromYahooCsv(symbol);
  if (b.rows.length >= MIN_BARS) return { rows: b.rows, source: 'csv' };
  return { rows: [], error: `chart[${a.error}] csv[${b.error}]` };
}

async function fetchLiveQuote(symbol: string): Promise<{row: any, error?: string, used?: string}> {
  const fetchSymbol = YAHOO_ALIAS[symbol] || symbol;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(fetchSymbol)}?range=1d&interval=1m&includePrePost=true`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StockPulseSync/1.0)' } });
    if (!r.ok) return { row: null, error: `HTTP ${r.status}` };
    const data = await r.json();
    const res0 = data?.chart?.result?.[0];
    const meta = res0?.meta;
    if (!meta) return { row: null, error: 'no_meta' };
    // The 1m chart meta has no regularMarketOpen, so today's open / high / low come from the regular-session 1m bars (STEP 254: never from the price)
    const session = sessionOHL(res0);
    const pre = meta.preMarketPrice;
    const reg = meta.regularMarketPrice;
    const prev = meta.previousClose ?? meta.chartPreviousClose;
    let price: number | null = null; let used = '';
    if (pre != null) { price = Number(pre); used = 'pre'; }
    else if (reg != null) { price = Number(reg); used = 'regular'; }
    else if (prev != null) { price = Number(prev); used = 'prev_close'; }
    if (price == null || !isFinite(price)) return { row: null, error: 'no_price_in_meta' };
    const etNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
    const trading_date = etNow.toISOString().slice(0, 10);
    if (!isUsTradingDay(trading_date)) return { row: null, error: 'market_closed' };   // STEP 294: a holiday gets no daily row
    const row = liveDayBar(symbol, trading_date, meta, session, price);
    return { row, used };
  } catch (e) {
    return { row: null, error: 'live_' + String(e).slice(0,40) };
  }
}

// Yahoo's daily chart often returns TODAY's bar with open = close while the market is open, which makes every intraday
// candle look like a doji. Today's open / high / low from the regular-session 1-minute bars; null if not available.
async function todayOHL(symbol: string): Promise<{ open: number; high: number; low: number } | null> {
  const fetchSymbol = YAHOO_ALIAS[symbol] || symbol;
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(fetchSymbol)}?range=1d&interval=1m`,
      { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StockPulseSync/1.0)' } });
    if (!r.ok) { try { await r.body?.cancel(); } catch (_) { /**/ } return null; }
    const res = (await r.json())?.chart?.result?.[0];
    const reg = res?.meta?.currentTradingPeriod?.regular, ts: number[] = res?.timestamp || [], q = res?.indicators?.quote?.[0] || {};
    if (!reg) return null;
    let open: number | null = null, high = -Infinity, low = Infinity;
    for (let i = 0; i < ts.length; i++) {
      if (ts[i] < reg.start || ts[i] >= reg.end) continue;
      if (open == null && q.open?.[i] != null) open = Number(q.open[i]);
      if (q.high?.[i] != null) high = Math.max(high, Number(q.high[i]));
      if (q.low?.[i] != null) low = Math.min(low, Number(q.low[i]));
    }
    return open != null && isFinite(high) && isFinite(low) ? { open: Number(open.toFixed(4)), high: Number(high.toFixed(4)), low: Number(low.toFixed(4)) } : null;
  } catch (_) { return null; }
}

async function getAllUniqueSymbols(supa: any): Promise<string[]> {
  // PostgREST caps a single response at 1,000 rows, so page through the RPC.
  const PAGE = 1000;
  const uniq = new Set<string>();
  let from = 0;
  while (true) {
    const { data, error } = await supa.rpc('get_sync_universe').range(from, from + PAGE - 1);
    if (error) throw new Error('get_sync_universe failed: ' + error.message);
    (data || []).forEach((r: any) => { if (r.symbol) uniq.add(r.symbol); });
    if (!data || data.length < PAGE) break;
    from += PAGE; if (from > 100000) break;
  }
  return [...uniq].sort();
}

// STEP 286: all values of one column, paged (PostgREST caps a response at 1,000 rows). Optional equality filter.
async function pagedColumn(supa: any, table: string, column: string, filter?: [string, string]): Promise<string[]> {
  const PAGE = 1000; const out: string[] = []; let from = 0;
  while (true) {
    let query = supa.from(table).select(column);
    if (filter) query = query.eq(filter[0], filter[1]);
    const { data, error } = await query.order(column).range(from, from + PAGE - 1);
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    (data || []).forEach((r: any) => { if (r[column]) out.push(r[column]); });
    if (!data || data.length < PAGE) break;
    from += PAGE; if (from > 100000) break;
  }
  return out;
}

// STEP 286 + STEP 261: the cron path's order — watch-list pending first, then the symbol synced longest ago, "partial" symbols last (see sync-queue.ts).
async function watchlistFirst(supa: any, tickers: string[]): Promise<string[]> {
  try {
    const [watch, status] = await Promise.all([
      pagedColumn(supa, 'scanner_watchlist', 'symbol'),
      pagedStatus(supa),
    ]);
    return orderSyncQueue(tickers, status, new Set(watch.map(s => String(s).toUpperCase())));
  } catch (e) {
    console.error('[watchlistFirst] fallback to alphabetical:', String(e).slice(0, 120));   // never block a sync over the ordering
    return tickers;
  }
}

async function pagedStatus(supa: any): Promise<Map<string, SyncState>> {
  const PAGE = 1000; const out = new Map<string, SyncState>(); let from = 0;
  while (true) {
    const { data, error } = await supa.from('price_sync_status').select('symbol,last_status,last_synced_at').order('symbol').range(from, from + PAGE - 1);
    if (error) throw new Error('price_sync_status read failed: ' + error.message);
    (data || []).forEach((r: any) => { if (r.symbol) out.set(r.symbol, { last_status: r.last_status, last_synced_at: r.last_synced_at }); });
    if (!data || data.length < PAGE) break;
    from += PAGE; if (from > 100000) break;
  }
  return out;
}

Deno.serve(guard(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    const body = await req.json().catch(() => ({}));
    const requestedTickers: string[] = body.tickers || [];
    const forceRefresh: boolean = !!body.force_refresh;
    const liveMode: boolean = !!body.live;
    const maxBatch: number = Math.min(body.max_batch || 30, 60);
    const staleDays: number = Number(body.stale_days ?? 1);
    const deadAfter: number = Number(body.dead_after ?? 5);

    let tickers = requestedTickers.filter(t => typeof t === 'string' && t.length > 0 && t.length <= 6);
    let universeSize = tickers.length;

    if (tickers.length === 0) {
      tickers = await getAllUniqueSymbols(supa);
      universeSize = tickers.length;
    }

    // ===== LIVE MODE =====
    if (liveMode) {
      const todo = tickers.slice(0, maxBatch);
      const results: any[] = [];
      const nowIso = new Date().toISOString();
      for (const symbol of todo) {
        const { row, error, used } = await fetchLiveQuote(symbol);
        if (error || !row) { results.push({ symbol, status: 'error', error }); continue; }
        const writeErr = await writeLiveBar(supa, row, nowIso);
        if (writeErr === 'no_open') { results.push({ symbol, status: 'skipped', error: 'no_real_open' }); continue; }   // no real open yet: the row waits
        if (writeErr) { results.push({ symbol, status: 'error', error: writeErr }); continue; }
        const wrote = 1;
        const { error: liveStatusErr } = await supa.from('price_sync_status').upsert(
          { symbol: row.symbol, last_synced_at: nowIso, last_status: 'success',
            rows_loaded: 1, latest_date: row.trading_date, error_message: 'live_quote', fail_streak: 0 },
          { onConflict: 'symbol' }
        );
        if (liveStatusErr) console.error('[sync_status live]', symbol, liveStatusErr.message);
        results.push({ symbol, status: 'success', price: row.close, used, wrote });
      }
      const ok = results.filter(r => r.status === 'success').length;
      return new Response(JSON.stringify({
        version: 'v11-live', mode: 'live', requested: todo.length,
        succeeded: ok, failed: todo.length - ok, results,
      }), { headers: { ...corsHeaders, 'Content-Type':'application/json' } });
    }
    // ===== END LIVE MODE =====

    if (!forceRefresh) {
      const skipSet = new Set<string>();
      const PAGE = 1000;
      const cutoff = new Date(Date.now() - staleDays * 864e5).toISOString();
      let from = 0;
      while (true) {
        const { data } = await supa.from('price_sync_status')
          .select('symbol').eq('last_status','success').gte('last_synced_at',cutoff)
          .order('symbol').range(from, from+PAGE-1);
        if (!data || !data.length) break;
        data.forEach((s:any)=>skipSet.add(s.symbol));
        if (data.length < PAGE) break;
        from += PAGE; if (from > 100000) break;
      }
      if (deadAfter > 0) {
        from = 0;
        while (true) {
          const { data } = await supa.from('price_sync_status')
            .select('symbol, fail_streak').eq('last_status','error').gte('fail_streak',deadAfter)
            .order('symbol').range(from, from+PAGE-1);
          if (!data || !data.length) break;
          data.forEach((s:any)=>skipSet.add(s.symbol));
          if (data.length < PAGE) break;
          from += PAGE; if (from > 100000) break;
        }
      }
      tickers = tickers.filter(t => !skipSet.has(t));
    }
    if (requestedTickers.length === 0 && !liveMode) tickers = await watchlistFirst(supa, tickers);   // the cron path only; explicit ticker lists keep their order

    const todo = tickers.slice(0, maxBatch);
    const remaining = tickers.length - todo.length;
    const results: any[] = [];

    for (const symbol of todo) {
      const { data: statusRow } = await supa.from('price_sync_status')
        .select('full_history_loaded, earliest_date').eq('symbol', symbol).maybeSingle();
      const incremental = !forceRefresh && statusRow?.full_history_loaded === true;

      let fetched: {rows: any[], error?: string, source?: string} = incremental
        ? { ...(await fromYahooRecent(symbol)), source: 'chart_1mo' }
        : await fetchHistory(symbol);
      // 1mo failed or came back empty: fall back to the full 10y fetch before recording an error.
      if (incremental && (fetched.error || fetched.rows.length < 1)) fetched = await fetchHistory(symbol);
      const { rows: rawRows, error, source } = fetched;

      if (error || rawRows.length < (source === 'chart_1mo' ? 1 : MIN_BARS)) {
        const { data: prev } = await supa.from('price_sync_status')
          .select('fail_streak').eq('symbol', symbol).maybeSingle();
        const streak = (prev?.fail_streak || 0) + 1;
        const { error: errStatusErr } = await supa.from('price_sync_status').upsert(
          { symbol, last_synced_at: new Date().toISOString(), last_status: 'error',
            rows_loaded: 0, error_message: error || 'thin', fail_streak: streak },
          { onConflict: 'symbol' }
        );
        if (errStatusErr) console.error('[sync_status error]', symbol, errStatusErr.message);
        results.push({ symbol, status:'error', error, fail_streak: streak });
        continue;
      }

      const rows = dedupeByDate(rawRows);
      let dailyOnlyRow: any = null;
      { // today's bar from the daily chart: repair open = close (Yahoo quirk during the session) from the 1-minute bars.
        // STEP 173: if the 1-minute lookup fails, KEEP today's daily bar (labelled source 'yahoo_daily') instead of dropping the day —
        // dropping it left SPY/QQQ stuck on an old date while the run still said "success". The next run repairs it.
        const etToday = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
        const last = rows[rows.length - 1];
        // STEP 281: after 16:05 New York the day is over and Yahoo's daily bar is final: take it as it is (a "real open" wait would leave the symbol partial for good)
        if (last && last.trading_date === etToday && sessionOver()) finalizeBar(last);
        else if (last && last.trading_date === etToday && last.open != null && last.open === last.close && last.high > last.low) {
          const fix = await todayOHL(symbol);
          if (fix && fix.open !== last.close) { last.open = fix.open; last.high = Math.max(last.high, fix.high); last.low = Math.min(last.low, fix.low); }
          else if (!fix) dailyOnlyRow = rows.pop();
        }
      }

      // STEP 261: a day before today is FINAL on Yahoo: its open / high / low / close / volume replace whatever an intraday write left
      // (mover-scan stored the price as the close). The one exception is a past bar with NO open at all: that bar must not wipe a stored open,
      // so it only moves the other values of an existing row.
      const etTodayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const pastNoOpen = rows.filter(r => r.trading_date < etTodayStr && r.open == null);
      const upsertRows = rows.filter(r => !pastNoOpen.includes(r));
      let { error: insErr } = upsertRows.length
        ? await supa.from('price_history').upsert(upsertRows, { onConflict: 'symbol,trading_date', ignoreDuplicates: false })
        : { error: null };
      for (const bar of pastNoOpen.slice(-10)) {   // the last 10 sessions are enough; older bars were settled long ago
        if (insErr) break;
        const { error: keepErr } = await supa.from('price_history')
          .update({ high: bar.high, low: bar.low, close: bar.close, volume: bar.volume }).eq('symbol', bar.symbol).eq('trading_date', bar.trading_date);
        insErr = keepErr;
      }
      if (!insErr && dailyOnlyRow) {
        // STEP 254: this bar has open = close (Yahoo's partial daily bar) and the 1-minute lookup failed, so there is NO real open.
        // A row that already exists keeps its stored open (only close / high / low / volume move); a missing row is left out until a real open exists.
        const { data: kept, error: keepErr } = await supa.from('price_history')
          .update({ high: dailyOnlyRow.high, low: dailyOnlyRow.low, close: dailyOnlyRow.close, volume: dailyOnlyRow.volume, fetched_at: new Date().toISOString() })
          .eq('symbol', dailyOnlyRow.symbol).eq('trading_date', dailyOnlyRow.trading_date).select('id');
        insErr = keepErr;
        if (!keepErr && kept && kept.length) rows.push(dailyOnlyRow);
      }
      if (insErr) {
        const { error: dbStatusErr } = await supa.from('price_sync_status').upsert(
          { symbol, last_synced_at: new Date().toISOString(), last_status: 'error',
            rows_loaded: 0, error_message: insErr.message, fail_streak: 1 },
          { onConflict: 'symbol' }
        );
        if (dbStatusErr) console.error('[sync_status db_error]', symbol, dbStatusErr.message);
        results.push({ symbol, status:'db_error', error: insErr.message });
        continue;
      }

      if (!rows.length) {   // STEP 261: only today's bar existed and it had no real open yet (a brand-new listing): wait for the next try instead of crashing the whole batch
        await supa.from('price_sync_status').upsert({ symbol, last_synced_at: new Date().toISOString(), last_status: 'partial', rows_loaded: 0, error_message: 'no_real_open_yet', fail_streak: 0 }, { onConflict: 'symbol' });
        results.push({ symbol, status: 'partial', count: 0, missing: expectedSession() });
        continue;
      }
      const latest = rows[rows.length-1].trading_date;
      // earliest_date must stay the true oldest date; an incremental run only sees ~1 month.
      const earliest = statusRow?.earliest_date && statusRow.earliest_date < rows[0].trading_date
        ? statusRow.earliest_date : rows[0].trading_date;

      // STEP 173: a symbol with no bar for the newest session is NOT a success — "partial" (and it is retried next run, because
      // only 'success' rows are skipped). Before this, a run could say "success" while latest_date was days old.
      const needed = expectedSession();
      const missingToday = latest < needed;

      // Always set last_status='success' — never leave a completed sync as 'pending'.
      // onConflict:'symbol' is explicit so the upsert always updates the existing row.
      const { error: syncStatusErr } = await supa.from('price_sync_status').upsert(
        {
          symbol, last_synced_at: new Date().toISOString(), last_status: missingToday ? 'partial' : 'success',
          rows_loaded: rows.length, earliest_date: earliest, latest_date: latest,
          error_message: missingToday ? `missing_${needed}` : source === 'csv' ? 'via_csv_fallback' : null, fail_streak: 0,
          ...(source === 'chart_1mo' ? {} : { full_history_loaded: true }),
        },
        { onConflict: 'symbol' }
      );
      if (syncStatusErr) {
        // upsert failed — log it and flag the result as an error so the client
        // knows this symbol needs to be retried despite the data write succeeding.
        console.error('[sync_status success]', symbol, syncStatusErr.message);
        results.push({ symbol, status: 'error', error: 'sync_status_write: ' + syncStatusErr.message,
          count: rows.length, earliest, latest, source });
        continue;
      }

      results.push({ symbol, status: missingToday ? 'partial' : 'success', count: rows.length, earliest, latest, source, ...(missingToday ? { missing: needed } : {}) });
      await new Promise(r => setTimeout(r, 150));
    }

    const succeeded = results.filter(r=>r.status==='success').length;
    const viaCsv = results.filter(r=>r.source==='csv').length;
    const partial = results.filter(r=>r.status==='partial');
    const failed = results.length - succeeded - partial.length;
    const totalRows = results.reduce((s,r)=>s+(r.count||0),0);

    return new Response(JSON.stringify({
      version:'v13', min_bars:MIN_BARS, universe_size:universeSize, processed:results.length,
      run_status: partial.length || failed ? 'partial' : 'success', succeeded, failed, partial: partial.length, missing_today: partial.map(r=>r.symbol), via_csv: viaCsv, total_rows_inserted: totalRows,
      remaining, results,
    }), { headers: { ...corsHeaders, 'Content-Type':'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status:500, headers: { ...corsHeaders, 'Content-Type':'application/json' }
    });
  }
}, { admin: true }));
