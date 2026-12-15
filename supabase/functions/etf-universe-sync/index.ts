// etf-universe-sync — keeps etf_symbols (the leveraged and inverse ETFs for the scanner's ETFs tab) up to date from the official Nasdaq Trader
// symbol directory (nasdaqlisted.txt + otherlisted.txt, both carry an ETF flag). Runs weekly (Monday 05:30 UTC, started by etf_universe_kick()) and once after deploy.
//  - Only leveraged / inverse ETFs are kept; income / covered-call / option-income funds are left out (see rules.js).
//  - Rows are never deleted: an ETF the directory no longer lists (or no longer reads as leveraged) gets active = false; it comes back if it returns.
//  - A directory that looks wrong (too few ETF rows, or nothing readable) changes nothing.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';
import { parseDirectory } from './rules.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const BASE = Deno.env.get('NASDAQ_DIRECTORY_BASE') || 'https://www.nasdaqtrader.com/dynamic/SymDir';
const CHUNK = 500;

async function getText(file: string): Promise<string> {
  const response = await fetch(`${BASE}/${file}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) { try { await response.body?.cancel(); } catch (_) { /**/ } throw new Error(`${file} HTTP ${response.status}`); }
  return await response.text();
}

async function pagedExisting(supa: any): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  for (let from = 0; from < 100000; from += 1000) {
    const { data, error } = await supa.from('etf_symbols').select('symbol,active').order('symbol').range(from, from + 999);
    if (error) throw new Error('etf_symbols read failed: ' + error.message);
    (data || []).forEach((row: any) => out.set(row.symbol, !!row.active));
    if (!data || data.length < 1000) break;
  }
  return out;
}

Deno.serve(guard(async (_req: Request) => {
  try {
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const [nasdaq, other] = await Promise.all([getText('nasdaqlisted.txt'), getText('otherlisted.txt')]);
    const { rows, unreadable, etfRows } = parseDirectory(nasdaq, other);
    const minRows = Number(Deno.env.get('ETF_MIN_ROWS')) || 300;
    if (etfRows < minRows || !rows.length) return Response.json({ ok: false, reason: `directory looks wrong (${etfRows} ETF rows, ${rows.length} kept) — nothing changed` });

    const existing = await pagedExisting(supa);
    const nowIso = new Date().toISOString();
    const payload = rows.map((r: any) => ({ symbol: r.symbol, name: r.name, exchange: r.exchange, issuer: r.issuer, leverage: r.leverage, direction: r.direction,
      underlying: r.underlying, kind: r.kind, active: true, updated_at: nowIso }));   // added_at is left out so a returning row keeps its first date
    for (let i = 0; i < payload.length; i += CHUNK) {
      const { error } = await supa.from('etf_symbols').upsert(payload.slice(i, i + CHUNK), { onConflict: 'symbol' });
      if (error) throw new Error('etf_symbols upsert failed: ' + error.message);
    }
    const keep = new Set(rows.map((r: any) => r.symbol));
    const gone = [...existing].filter(([symbol, active]) => active && !keep.has(symbol)).map(([symbol]) => symbol);
    for (let i = 0; i < gone.length; i += CHUNK) {
      const { error } = await supa.from('etf_symbols').update({ active: false, updated_at: nowIso }).in('symbol', gone.slice(i, i + CHUNK));
      if (error) throw new Error('etf_symbols deactivate failed: ' + error.message);
    }
    const added = rows.filter((r: any) => !existing.has(r.symbol)).length;
    const reactivated = rows.filter((r: any) => existing.get(r.symbol) === false).length;
    return Response.json({ ok: true, etf_rows: etfRows, kept: rows.length, added, reactivated, deactivated: gone.length, unreadable });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}));
