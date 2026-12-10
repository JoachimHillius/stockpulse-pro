// mag7-timing: nightly "Best time" windows for the MAG 7+ stocks → table mag7_timing. All the work is in _shared/mag7-timing.js.
// Server-only (secret or service key). Body {"dry": true} returns the result without saving anything.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';
import { runTiming } from '../_shared/mag7-timing.js';

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    return Response.json(await runTiming(supa, { dry: body?.dry === true }));
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}));
