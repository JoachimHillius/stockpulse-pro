import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { guard } from '../_shared/guard.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

async function fromYahoo(): Promise<any> {
  try {
    const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?range=1d&interval=1m', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!r.ok) return null;
    const d = await r.json();
    const result = d?.chart?.result?.[0];
    const m = result?.meta;
    if (!m?.regularMarketPrice) return null;
    return {
      value: Number(m.regularMarketPrice.toFixed(2)),
      change: Number((m.regularMarketPrice - m.previousClose).toFixed(2)),
      percent_change: Number((((m.regularMarketPrice - m.previousClose) / m.previousClose) * 100).toFixed(2)),
      timestamp: m.regularMarketTime || Math.floor(Date.now() / 1000),
      market_state: m.marketState || null,
      source: 'yahoo',
    };
  } catch (_e) { return null; }
}

async function fromCNBC(): Promise<any> {
  try {
    const r = await fetch('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=.VIX&requestMethod=quick&output=json', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!r.ok) return null;
    const d = await r.json();
    const q = d?.FormattedQuoteResult?.FormattedQuote?.[0];
    if (!q?.last) return null;
    return {
      value: parseFloat(q.last),
      change: parseFloat(q.change || 0),
      percent_change: parseFloat(q.change_pct || 0),
      timestamp: Math.floor(Date.now() / 1000),
      source: 'cnbc',
    };
  } catch (_e) { return null; }
}

Deno.serve(guard(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  
  // Try Yahoo first (most reliable), then CNBC as backup
  let quote = await fromYahoo();
  if (!quote) quote = await fromCNBC();
  
  if (!quote) {
    return new Response(JSON.stringify({ error: 'all_sources_failed' }), {
      status: 502,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
  
  return new Response(JSON.stringify(quote), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}));
