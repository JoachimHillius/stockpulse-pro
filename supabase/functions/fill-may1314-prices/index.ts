import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { guard } from '../_shared/guard.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

const SUPA_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const TARGET_DATES = ['2026-05-13', '2026-05-14'];

async function fetchYahoo(symbol: string): Promise<any[]> {
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=7d&interval=1d`, {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!r.ok) return [];
    const d = await r.json();
    const result = d?.chart?.result?.[0];
    if (!result) return [];
    const ts: number[] = result.timestamp || [];
    const q = result.indicators?.quote?.[0] || {};
    const opens = q.open || [];
    const closes = q.close || [];
    const highs = q.high || [];
    const lows = q.low || [];
    const vols = q.volume || [];
    const out: any[] = [];
    for (let i = 0; i < ts.length; i++) {
      const date = new Date(ts[i] * 1000).toISOString().slice(0, 10);
      if (opens[i] != null && closes[i] != null && TARGET_DATES.includes(date)) {
        out.push({
          symbol,
          trading_date: date,
          open: Number(opens[i]),
          high: Number(highs[i] || opens[i]),
          low: Number(lows[i] || opens[i]),
          close: Number(closes[i]),
          volume: Math.floor(Number(vols[i] || 0)),
          source: 'yahoo'
        });
      }
    }
    return out;
  } catch { return []; }
}

Deno.serve(guard(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const headers = {
    'apikey': SERVICE_KEY,
    'Authorization': `Bearer ${SERVICE_KEY}`,
    'Content-Type': 'application/json',
  };
  const tickersResp = await fetch(`${SUPA_URL}/rest/v1/omen_daily_summary?trading_date=in.(2026-05-13,2026-05-14)&select=symbol`, { headers });
  const rows = await tickersResp.json();
  const tickers = [...new Set(rows.map((r: any) => r.symbol))];
  const allPrices: any[] = [];
  const BATCH = 8;
  for (let i = 0; i < tickers.length; i += BATCH) {
    const batch = tickers.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((t: string) => fetchYahoo(t)));
    for (const r of results) allPrices.push(...r);
    await new Promise(r => setTimeout(r, 100));
  }
  let priceInserted = 0;
  if (allPrices.length) {
    const insResp = await fetch(`${SUPA_URL}/rest/v1/price_history`, {
      method: 'POST',
      headers: { ...headers, 'Prefer': 'return=minimal' },
      body: JSON.stringify(allPrices),
    });
    if (insResp.ok) priceInserted = allPrices.length;
  }
  let updated = 0;
  for (const p of allPrices) {
    const upd = await fetch(`${SUPA_URL}/rest/v1/omen_daily_summary?symbol=eq.${encodeURIComponent(p.symbol)}&trading_date=eq.${p.trading_date}`, {
      method: 'PATCH',
      headers: { ...headers, 'Prefer': 'return=minimal' },
      body: JSON.stringify({ open_price: p.open, close_price: p.close, updated_at: new Date().toISOString() }),
    });
    if (upd.ok) updated++;
  }
  return new Response(JSON.stringify({
    ok: true,
    tickers_processed: tickers.length,
    prices_fetched: allPrices.length,
    price_history_inserted: priceInserted,
    omen_summaries_updated: updated,
  }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}));
