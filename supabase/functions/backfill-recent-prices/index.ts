import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

const TARGET_DATES = ['2026-05-13', '2026-05-14'];
const BATCH_SIZE = 12;       // parallel Yahoo fetches per wave
const BATCH_PAUSE_MS = 150;  // small breathing room between waves

async function fetchYahooRecent(symbol: string): Promise<Map<string, {open: number, close: number}>> {
  const map = new Map<string, {open: number, close: number}>();
  try {
    const yahooSym = symbol.replace('-', '.');
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=7d&interval=1d`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StockPulsePro/1.0)' } });
    if (!r.ok) return map;
    const d = await r.json();
    const result = d?.chart?.result?.[0];
    if (!result) return map;
    const timestamps: number[] = result.timestamp || [];
    const quote = result.indicators?.quote?.[0];
    if (!quote) return map;
    const opens: (number|null)[] = quote.open || [];
    const closes: (number|null)[] = quote.close || [];
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      if (!ts) continue;
      const dateStr = new Date(ts * 1000).toISOString().slice(0, 10);
      if (!TARGET_DATES.includes(dateStr)) continue;
      const o = opens[i];
      const c = closes[i];
      if (o == null || c == null) continue;
      map.set(dateStr, { open: Number(o), close: Number(c) });
    }
  } catch (_e) { /* swallow, return what we have */ }
  return map;
}

Deno.serve(guard(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supa = createClient(supabaseUrl, supabaseKey);

  // 1. Figure out which symbols need May 13/14 prices
  const { data: needRows, error: needErr } = await supa
    .from('omen_daily_summary')
    .select('symbol')
    .in('trading_date', TARGET_DATES);
  if (needErr) {
    return new Response(JSON.stringify({ error: needErr.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
  const symbols = [...new Set((needRows || []).map(r => r.symbol).filter(s => !!s && /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)))];

  let fetched = 0;
  let priceHistoryInserts = 0;
  let summaryUpdates = 0;
  const failures: string[] = [];
  const allRows: { symbol: string, trading_date: string, open: number, close: number }[] = [];

  // 2. Fetch Yahoo in parallel batches
  for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
    const batch = symbols.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(batch.map(async (sym) => {
      const m = await fetchYahooRecent(sym);
      return { sym, m };
    }));
    for (const { sym, m } of results) {
      fetched++;
      if (!m.size) { failures.push(sym); continue; }
      for (const [date, { open, close }] of m) {
        allRows.push({ symbol: sym, trading_date: date, open, close });
      }
    }
    if (i + BATCH_SIZE < symbols.length) {
      await new Promise(r => setTimeout(r, BATCH_PAUSE_MS));
    }
  }

  // 3. Upsert into price_history (chunked to keep payloads sane)
  for (let i = 0; i < allRows.length; i += 500) {
    const chunk = allRows.slice(i, i + 500).map(r => ({
      symbol: r.symbol,
      trading_date: r.trading_date,
      open: r.open,
      close: r.close,
      source: 'yahoo',
    }));
    const { error } = await supa.from('price_history').upsert(chunk, {
      onConflict: 'symbol,trading_date',
      ignoreDuplicates: false,
    });
    if (!error) priceHistoryInserts += chunk.length;
  }

  // 4. Update omen_daily_summary open_price / close_price
  for (const r of allRows) {
    const { error } = await supa
      .from('omen_daily_summary')
      .update({ open_price: r.open, close_price: r.close, updated_at: new Date().toISOString() })
      .eq('symbol', r.symbol)
      .eq('trading_date', r.trading_date);
    if (!error) summaryUpdates++;
  }

  return new Response(JSON.stringify({
    symbols_requested: symbols.length,
    symbols_fetched: fetched,
    rows_returned: allRows.length,
    price_history_upserted: priceHistoryInserts,
    summary_updates: summaryUpdates,
    failures_sample: failures.slice(0, 10),
  }), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}));
