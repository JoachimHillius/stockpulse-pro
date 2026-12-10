// mag7-timing: nightly "Best time" windows for the MAG 7+ stocks → table mag7_timing. The math is in _shared/mag7-timing.js.
// Server-only (secret or service key). Called without a symbol it calls itself once per stock, so no single run gets near
// the CPU limit. {"symbol": "NVDA"} does one stock; {"dry": true} returns the result without saving anything.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { guard, serverHeaders } from '../_shared/guard.ts';
import { loadMag7 } from '../_shared/mag7.js';
import { runStock, runAll } from '../_shared/mag7-timing.js';

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const dry = body?.dry === true;
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const symbols = await loadMag7(supa);

    if (body?.symbol !== undefined) {
      const symbol = String(body.symbol).toUpperCase();
      if (!symbols.includes(symbol)) return Response.json({ error: 'not a MAG 7+ stock' }, { status: 400 });
      return Response.json(await runStock(supa, symbol, { dry }));
    }

    return Response.json(await runAll(symbols, async (symbol: string) => {
      const response = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/mag7-timing`, {
        method: 'POST', headers: serverHeaders(), body: JSON.stringify({ symbol, dry }), signal: AbortSignal.timeout(40000),
      });
      if (!response.ok) throw new Error(`the call for this stock answered ${response.status}`);
      return await response.json();
    }));
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}));
