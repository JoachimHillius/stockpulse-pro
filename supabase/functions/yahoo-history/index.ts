import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { guard } from '../_shared/guard.ts';

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

Deno.serve(guard(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    let sym = new URL(req.url).searchParams.get("symbol");
    if (!sym && req.method === "POST") {
      try { const b = await req.json(); sym = b?.symbol; } catch (_e) { /* ignore */ }
    }
    if (!sym) {
      return new Response(JSON.stringify({ error: "missing symbol" }), {
        status: 400, headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    const y = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=2y`;
    const r = await fetch(y, { headers: { "User-Agent": "Mozilla/5.0" } });
    const text = await r.text();
    return new Response(text, {
      status: r.status, headers: { ...cors, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
}, { admin: true }));
