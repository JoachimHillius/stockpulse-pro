// mag-1m-sync — saves the 1-minute candles (pre-market, regular and after-hours) of the MAG 7+ list (sp_compare list 'mag7', read each run, not hard-coded)
// from Yahoo's chart data into bars_1m. Started by the database (mag_1m_kick) weekdays 4:10 PM and 8:10 PM New York time.
//  body {} or {"range":"1d"}: today's candles (normal run).  {"range":"7d"}: the last 7 days (Yahoo keeps about 7 days of 1-minute data) = the backfill.
//  One request per stock (14 at the moment), one after the other, 250 ms apart; one retry per stock. A 429 stops the run at once (no more calls) and says so.
//  Rows are upserted by (symbol, ts), so a second run only replaces the same candles with their final values.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';
import { candles, rangeOf } from './rules.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const CHUNK = 1000, PAUSE_MS = 250;

async function yahooSession(): Promise<{ cookie: string } | null> {
  try {
    const first = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
    const cookie = (typeof (first.headers as any).getSetCookie === 'function' ? (first.headers as any).getSetCookie() : [first.headers.get('set-cookie') || ''])
      .map((c: string) => c.split(';')[0].trim()).filter(Boolean).join('; ');
    try { await first.body?.cancel(); } catch (_) { /**/ }
    return { cookie };
  } catch (_) { return null; }
}

class RateLimit extends Error {}

async function fetchCandles(symbol: string, range: string, cookie: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace('.', '-'))}?interval=1m&range=${range}&includePrePost=true`;
  const response = await fetch(url, { headers: { 'User-Agent': UA, cookie }, signal: AbortSignal.timeout(20000) });
  if (response.status === 429) { try { await response.body?.cancel(); } catch (_) { /**/ } throw new RateLimit('HTTP 429'); }
  if (!response.ok) { try { await response.body?.cancel(); } catch (_) { /**/ } throw new Error('HTTP ' + response.status); }
  const json = await response.json();
  if (json?.chart?.error) throw new Error(String(json.chart.error.description || json.chart.error.code || 'chart error').slice(0, 80));
  return candles(symbol, json);
}

const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

Deno.serve(guard(async (req: Request) => {
  let body: any = null; try { body = await req.json(); } catch (_) { /* no body = normal run */ }
  const range = rangeOf(body);
  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  try {
    const { data: list, error } = await supa.from('sp_compare').select('symbol').eq('list', 'mag7');
    if (error) throw new Error(error.message);
    const symbols = [...new Set((list || []).map((r: any) => String(r.symbol || '').toUpperCase()).filter((s: string) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)))] as string[];
    if (!symbols.length) return Response.json({ ok: true, range, symbols: 0, candles: {}, failed: [] });
    const session = await yahooSession();
    if (!session) return Response.json({ ok: false, reason: 'no Yahoo session', range, symbols: symbols.length, candles: {}, failed: [] });

    const saved: Record<string, number> = {}, failed: string[] = [];
    let stopped: string | null = null;
    for (const symbol of symbols) {
      if (stopped) break;
      for (let attempt = 1; attempt <= 2; attempt++) {   // one retry per stock
        try {
          const rows = await fetchCandles(symbol, range, session.cookie);
          for (let i = 0; i < rows.length; i += CHUNK) {
            const { error: saveError } = await supa.from('bars_1m').upsert(rows.slice(i, i + CHUNK), { onConflict: 'symbol,ts' });
            if (saveError) throw new Error(saveError.message);
          }
          saved[symbol] = rows.length;
          break;
        } catch (e) {
          if (e instanceof RateLimit) { stopped = 'rate limit'; break; }   // never retry a 429
          if (attempt === 2) failed.push(symbol); else await pause(1000);
        }
      }
      await pause(PAUSE_MS);
    }
    return Response.json({ ok: !stopped && !failed.length, reason: stopped, range, symbols: symbols.length, candles: saved, failed });
  } catch (e) {
    return Response.json({ error: String(e?.message || e) }, { status: 500 });
  }
}));
