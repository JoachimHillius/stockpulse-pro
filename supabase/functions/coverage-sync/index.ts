// coverage-sync (STEP 162) — closes the gap that left stocks like MYND without daily prices.
//  auto (every 10 minutes, weekdays 4 AM–8 PM ET): enrolls $0.10–$20 stocks that were promoted to hot_list, are on fast_watch or traded $250K+ today,
//    then takes one small backfill step. seed: fills the backfill queue once. Enrolling = coverage_symbols + a pending price_sync_status row.
//  The function never calls Yahoo; the existing price sync does the loading, and the backfill pauses when that sync meets a 429.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { backfillProgress, backfillRun, enrollRun, seedBackfill } from "./rules.js";
import { guard } from '../_shared/guard.ts';

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const mode = String(body.mode || 'auto');
    if (mode === 'seed') return Response.json(await seedBackfill(supa, Date.now(), typeof body.since === 'string' ? body.since : undefined));
    if (mode === 'progress') return Response.json(await backfillProgress(supa));
    const out: Record<string, unknown> = {};
    // one step failing must not stop the other
    const step = async (name: string, run: () => Promise<unknown>) => { try { out[name] = await run(); } catch (e) { console.error('[coverage-sync]', name, String(e).slice(0, 160)); out[name] = { status: 'error', error: String(e).slice(0, 160) }; } };
    if (mode === 'auto' || mode === 'enroll') await step('enroll', () => enrollRun(supa));
    if (mode === 'auto' || mode === 'backfill') await step('backfill', () => backfillRun(supa));
    return Response.json(out);
  } catch (e) {
    console.error('[coverage-sync]', String(e).slice(0, 200));
    return Response.json({ error: String(e).slice(0, 200) }, { status: 500 });
  }
}));
