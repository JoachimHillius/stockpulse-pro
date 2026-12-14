// bars-15m-sync — saves the 15-minute bars (4:00 AM - 8:00 PM New York, premarket + regular + after-hours) of every stock on the
// bars_15m_state list, from Yahoo's chart data, into bars_15m. For later backtests of intraday rules.
//  Started every minute from 21:00 to 00:59 New York by bars_15m_kick(); each run takes up to 30 stocks from bars_15m_list()
//  (which claims them), 5 at a time. First night per stock: the 60 days Yahoo has; after that the last 5 days. Rows already saved
//  are never changed (insert, duplicates ignored). A day still running is never saved.
//  A 429 (or no Yahoo session) stops the run at once and puts the stocks that are not done back in the queue.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';
import { barsFromChart, rangeFor } from './rules.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const PARALLEL = 5, CHUNK = 1000;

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

// one stock's bars: the memory held is this stock's response only
async function fetchBars(symbol: string, range: string, cookie: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace('.', '-'))}?interval=15m&range=${range}&includePrePost=true`;
  const response = await fetch(url, { headers: { 'User-Agent': UA, cookie }, signal: AbortSignal.timeout(15000) });
  if (response.status === 429) { try { await response.body?.cancel(); } catch (_) { /**/ } throw new RateLimit('HTTP 429'); }
  if (!response.ok) { try { await response.body?.cancel(); } catch (_) { /**/ } throw new Error('HTTP ' + response.status); }
  const json = await response.json();
  if (json?.chart?.error) throw new Error(String(json.chart.error.description || json.chart.error.code || 'chart error').slice(0, 80));
  return barsFromChart(symbol, json);
}

Deno.serve(guard(async (_req: Request) => {
  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  let claimed: string[] = [];
  const finished = new Set<string>();   // done or failed: these keep their last_try; the rest go back in the queue
  try {
    const { data: list, error } = await supa.rpc('bars_15m_list', { p_n: 30 });
    if (error) throw new Error(error.message);
    const todo: { symbol: string; last_ts: string | null }[] = list || [];
    claimed = todo.map(r => r.symbol);
    if (!todo.length) return Response.json({ ok: true, asked: 0, saved_symbols: 0, bars: 0, failed: 0 });

    let saved_symbols = 0, barsSaved = 0, failed = 0, stopped: string | null = null;
    const releaseUnfinished = async (reason: string) => {
      const back = claimed.filter(s => !finished.has(s));
      if (back.length) await supa.from('bars_15m_state').update({ last_try: null }).in('symbol', back);
      return Response.json({ ok: false, reason, asked: todo.length, saved_symbols, bars: barsSaved, failed });
    };

    const session = await yahooSession();
    if (!session) { stopped = 'session'; return await releaseUnfinished(stopped); }

    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < todo.length && !stopped) {
        const { symbol, last_ts } = todo[next++];
        try {
          const rows = await fetchBars(symbol, rangeFor(last_ts), session.cookie);
          for (let i = 0; i < rows.length; i += CHUNK) {
            const { error: saveError } = await supa.from('bars_15m').upsert(rows.slice(i, i + CHUNK), { onConflict: 'symbol,ts', ignoreDuplicates: true });
            if (saveError) throw new Error(saveError.message);
          }
          const newest = rows.reduce((m: string | null, r: any) => (!m || r.ts > m ? r.ts : m), last_ts);
          await supa.from('bars_15m_state').update({ last_ts: newest, last_ok: new Date().toISOString(), error: null }).eq('symbol', symbol);
          finished.add(symbol); saved_symbols++; barsSaved += rows.length;
        } catch (e) {
          if (e instanceof RateLimit) { stopped = 'rate limit'; continue; }   // this stock was not done: it goes back in the queue
          finished.add(symbol); failed++;
          await supa.from('bars_15m_state').update({ error: String(e?.message || e).slice(0, 80) }).eq('symbol', symbol);   // last_ok stays; tried again after 10 minutes
        }
      }
    }));
    if (stopped) return await releaseUnfinished(stopped);
    return Response.json({ ok: true, asked: todo.length, saved_symbols, bars: barsSaved, failed });
  } catch (e) {
    const back = claimed.filter(s => !finished.has(s));
    if (back.length) await supa.from('bars_15m_state').update({ last_try: null }).in('symbol', back);
    return Response.json({ error: String(e) }, { status: 500 });
  }
}));
