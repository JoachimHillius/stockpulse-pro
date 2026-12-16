import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { yahooSession, YAHOO_UA, type YahooSession } from "../_shared/yahoo.ts";
import { guard } from '../_shared/guard.ts';

// STEP 287 — price of the exact option contract for every open Journal option trade (jr_trades: kind 'option', exit is null).
// Called by pg_cron every 15 min in market hours and by the Journal page on load. It takes NO input: the contracts always come
// from the database, so nothing a visitor sends can reach Yahoo or the table. Price = mid of bid/ask, else the last trade.
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};
const SYMBOL_RE = /^[A-Z][A-Z.\-]{0,5}$/;
const MIN_GAP_MS = 120_000;      // page loads can't hammer Yahoo: a run within 2 minutes of the last one is skipped
const MAX_CONTRACTS = 200;
const FETCH_TIMEOUT_MS = 10_000;

const num = (v: unknown): number | null => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) ? n : null; };

Deno.serve(guard(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  try {
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

    const { data: last } = await supa.from('option_quotes').select('updated_at').order('updated_at', { ascending: false }).limit(1);
    if (last?.[0] && Date.now() - new Date(last[0].updated_at).getTime() < MIN_GAP_MS) return json({ ran: false, skipped: 'fresh' });

    // STEP 282: deleted trades (deleted_at set) are skipped. Until the soft-delete migration has run the column does not exist, so retry without the filter.
    let { data: trades, error } = await supa.from('jr_trades')
      .select('symbol, opt_type, strike, expiry').eq('kind', 'option').is('exit', null).is('deleted_at', null).gte('expiry', today).limit(2000);
    if (error && /deleted_at/.test(error.message)) {
      ({ data: trades, error } = await supa.from('jr_trades')
        .select('symbol, opt_type, strike, expiry').eq('kind', 'option').is('exit', null).gte('expiry', today).limit(2000));
    }
    if (error) throw new Error('jr_trades read failed: ' + error.message);

    // one contract per symbol + expiry + type + strike; one Yahoo request per symbol + expiry
    const contracts = new Map<string, { symbol: string; expiry: string; type: string; strike: number }>();
    for (const t of trades || []) {
      const symbol = String(t.symbol || '').trim().toUpperCase(), type = t.opt_type === 'put' ? 'put' : t.opt_type === 'call' ? 'call' : '';
      const strike = num(String(t.strike ?? '').replace(/[$\s]/g, ''));
      if (!SYMBOL_RE.test(symbol) || !type || strike == null || !t.expiry) continue;
      contracts.set(`${symbol}|${t.expiry}|${type}|${strike}`, { symbol, expiry: t.expiry, type, strike });
    }
    const list = [...contracts.values()].slice(0, MAX_CONTRACTS);
    if (!list.length) return json({ ran: true, contracts: 0, ok: 0 });

    let session: YahooSession | null = await yahooSession(FETCH_TIMEOUT_MS);
    if (!session) return json({ ran: true, contracts: list.length, ok: 0, error: 'yahoo_handshake_failed' }, 502);

    const chains = new Map<string, any>();
    const chainFor = async (symbol: string, expiry: string) => {
      const key = `${symbol}|${expiry}`;
      if (chains.has(key)) return chains.get(key);
      const [y, m, d] = expiry.split('-').map(Number), stamp = Date.UTC(y, m - 1, d) / 1000;
      const url = `https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(symbol.replace('.', '-'))}?date=${stamp}&crumb=${encodeURIComponent(session!.crumb)}`;
      let chain: any = null;
      try {
        const res = await fetch(url, { headers: { 'User-Agent': YAHOO_UA, Cookie: session!.cookie }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (res.ok) {
          const opt = (await res.json())?.optionChain?.result?.[0]?.options?.[0];
          if (opt && Math.abs(Number(opt.expirationDate) - stamp) < 86400) chain = opt;   // Yahoo falls back to the nearest expiry if the date is unknown: never use that
        } else { try { await res.body?.cancel(); } catch (_) { /* ignore */ } }
      } catch (_) { /* leave null: the old quote stays */ }
      chains.set(key, chain); return chain;
    };

    const nowIso = new Date().toISOString(), rows: any[] = [];
    for (const c of list) {
      const chain = await chainFor(c.symbol, c.expiry);
      const hit = (c.type === 'put' ? chain?.puts : chain?.calls)?.find((o: any) => Math.abs(Number(o.strike) - c.strike) < 0.0005);
      if (!hit) continue;
      const bid = num(hit.bid), ask = num(hit.ask), lastPrice = num(hit.lastPrice);
      const mid = bid && ask && bid > 0 && ask > 0 ? Math.round((bid + ask) / 2 * 10000) / 10000 : null;
      const price = mid ?? (lastPrice && lastPrice > 0 ? lastPrice : null);
      if (price == null) continue;   // nothing usable: the previous quote stays
      rows.push({ symbol: c.symbol, expiry: c.expiry, opt_type: c.type, strike: c.strike, bid, ask, last: lastPrice, price, price_source: mid != null ? 'mid' : 'last',
        quote_time: hit.lastTradeDate ? new Date(Number(hit.lastTradeDate) * 1000).toISOString() : null, updated_at: nowIso });
    }
    if (rows.length) {
      const { error: upErr } = await supa.from('option_quotes').upsert(rows, { onConflict: 'symbol,expiry,opt_type,strike' });
      if (upErr) throw new Error('option_quotes upsert failed: ' + upErr.message);
    }
    console.log(`[option-quotes] contracts=${list.length} ok=${rows.length} chains=${chains.size}`);
    return json({ ran: true, contracts: list.length, ok: rows.length });
  } catch (e) {
    console.error('[option-quotes]', String(e).slice(0, 200));
    return json({ error: String(e) }, 500);
  }
}, { admin: true }));
