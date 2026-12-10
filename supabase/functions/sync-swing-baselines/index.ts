import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function computeFromChart(json: any) {
  const result = json?.chart?.result?.[0];
  if (!result) return null;
  const q = result.indicators?.quote?.[0];
  const ts = result.timestamp || [];
  if (!q || !ts.length) return null;
  const closes: number[] = [];
  (q.close || []).forEach((c: number, i: number) => {
    if (c != null && ts[i] != null) closes.push(c);
  });
  if (closes.length < 2) return null;
  const last = closes[closes.length - 1];
  const pct = (a: number, b: number) => (a - b) / b * 100;
  const back = (n: number) => closes[closes.length - n];
  const perf = {
    d1: closes.length >= 2 ? pct(last, back(2)) : null,
    w1: closes.length >= 6 ? pct(last, back(6)) : null,
    m1: closes.length >= 22 ? pct(last, back(22)) : null,
    m3: closes.length >= 63 ? pct(last, back(63)) : null,
    m6: closes.length >= 126 ? pct(last, back(126)) : null,
    y1: closes.length >= 253 ? pct(last, back(253)) : null,
    updated: Date.now(),
  };
  return { perf, lastClose: last };
}

Deno.serve(guard(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: rows, error: selErr } = await supa.from("swing_watchlist").select("symbol");
    if (selErr) {
      return new Response(JSON.stringify({ error: selErr.message }), {
        status: 500, headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    const syms = [...new Set((rows || []).map((r: any) => r.symbol).filter(Boolean))];
    let done = 0, failed = 0;
    const failedSyms: string[] = [];
    const nowIso = new Date().toISOString();
    for (const sym of syms) {
      try {
        const y = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=2y`;
        const r = await fetch(y, { headers: { "User-Agent": "Mozilla/5.0" } });
        const j = await r.json();
        const out = computeFromChart(j);
        if (out) {
          await supa.from("swing_watchlist")
            .update({ perf: out.perf, current_price: out.lastClose, price_updated_at: nowIso })
            .eq("symbol", sym);
          done++;
        } else { failed++; failedSyms.push(sym); }
      } catch (_e) { failed++; failedSyms.push(sym); }
      await new Promise((z) => setTimeout(z, 40));
    }
    return new Response(JSON.stringify({ done, failed, total: syms.length, failedSyms }), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
}, { admin: true }));
