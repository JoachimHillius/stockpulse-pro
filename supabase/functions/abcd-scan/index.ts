// abcd-scan — "A-B-C-D setup" alerts (STEP 299). pg_cron calls it every 2 minutes from 4:00 AM to 8:00 PM ET on trading days (abcd_scan_run()).
//  A = a fast, high-volume run up from a quiet base · B = a pullback after the A high · C = a tight, flat base above the B low on lighter volume
//  · D = the breakout above the C base on volume. Rules and numbers: supabase/functions/_shared/abcd.ts (backtest in its header).
//  Each run: abcd_candidates() → the day's movers (and the setups still waiting for D) → Yahoo 1-minute bars with pre-market and after-hours (one call
//  per stock, 6 at a time) → 1-minute and 5-minute detection → public.abcd_setups (one row per setup) → Telegram through the existing outbox:
//   1) 📐 when C completes  2) 🚀 when D triggers. A stock muted with STOP SYMBOL (tg_mute) gets neither.
//  Yahoo reports no volume for pre-market bars, so before 9:30 only the price pattern is checked (the alert says so).
//  Body (all optional): { force: true }  run outside 4–8 PM / on a non-trading day (tests)
//                       { symbols: ["JEM"] }  skip the candidate list
//                       { dry: true }  detect and build the texts, write and send NOTHING — returns them in the answer
//                       { max: 150 }  how many candidates
//                       { test: true }  store the rows but give every outbox row status 'test' (the Telegram flush skips them) and ignore the 20-minute freshness rule — for tests
//                       { date: "2026-12-01" }  use that New York session date instead of today (replay)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isUsTradingDay } from "../_shared/market-days.ts";
import { addTier } from "../_shared/tier.ts";
import { findSetups, toBars, sessionOf, etDateOf, msgForming, msgTrigger, type Bar, type Setup } from "../_shared/abcd.ts";
import { guard } from '../_shared/guard.ts';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const CHUNK = 15;                // stocks per worker: a run over ~60 stocks in ONE worker hit the platform's CPU limit (546), so a long list is split and each part is sent to this same function
const FRESH_SECONDS = 20 * 60;   // an event older than this is stored but not alerted (e.g. the first run after a restart)

function etParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
}
const iso = (t: number) => new Date(t * 1000).toISOString();

const yahooStatus: Record<string, string> = {};   // symbol → what Yahoo answered (shown in the response, for diagnosing empty runs)
async function yahooBars(sym: string): Promise<Bar[]> {
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.replace('.', '-'))}?range=1d&interval=1m&includePrePost=true`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
    yahooStatus[sym] = 'HTTP ' + r.status;
    if (!r.ok) { try { await r.body?.cancel(); } catch (_) { /**/ } return []; }
    const res = (await r.json())?.chart?.result?.[0]; const ts: number[] = res?.timestamp || [], q = res?.indicators?.quote?.[0]; if (!ts.length || !q) { yahooStatus[sym] += ' no bars'; return []; }
    const out: Bar[] = [];
    for (let i = 0; i < ts.length; i++) if (q.close?.[i] != null && q.high?.[i] != null && q.low?.[i] != null && q.open?.[i] != null) out.push({ t: ts[i], o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume?.[i] || 0 });   // Yahoo's field names
    return out;
  } catch (e) { yahooStatus[sym] = 'error ' + String(e).slice(0, 60); return []; }
}

async function flush() {   // same as fast-scan: the key comes from the function's own environment, never from this file
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  try { const r = await fetch(Deno.env.get('SUPABASE_URL')! + '/functions/v1/telegram-outbox', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30_000) }); await r.text(); } catch (_) { /**/ }
}

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const t0 = Date.now(), et = etParts(), dry = !!body.dry, test = !!body.test, now = Date.now() / 1000;
    if (typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)) et.date = body.date;
    const inSession = isUsTradingDay(et.date) && et.mins >= 240 && et.mins < 1200;
    if (!inSession && !body.force) return Response.json({ skipped: 'outside 4:00 AM – 8:00 PM ET on a trading day' });
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    let syms: string[] = Array.isArray(body.symbols) ? body.symbols.map((x: any) => String(x).toUpperCase()).filter((x: string) => /^[A-Z][A-Z.\-]{0,6}$/.test(x)).slice(0, 200) : [];
    if (!syms.length) {
      const { data, error } = await supa.rpc('abcd_candidates', { p_n: Math.min(Number(body.max) || 150, 200) });
      if (error) throw new Error('abcd_candidates: ' + error.message);
      syms = (data || []).map((r: any) => r.symbol);
    }

    // ---- a long list: one call per chunk of 30 (in parallel), then merge the answers
    if (syms.length > CHUNK) {
      const url = Deno.env.get('SUPABASE_URL')! + '/functions/v1/abcd-scan', key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      const parts: string[][] = []; for (let k = 0; k < syms.length; k += CHUNK) parts.push(syms.slice(k, k + CHUNK));
      const outs = await Promise.all(parts.map(async (part) => {
        try { const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ dry: body.dry, test: body.test, force: body.force, date: body.date, symbols: part }), signal: AbortSignal.timeout(140_000) }); return await r.json(); }
        catch (e) { return { error: String(e).slice(0, 80) }; }
      }));
      const sum = (k: string) => outs.reduce((s: number, o: any) => s + (Number(o?.[k]) || 0), 0);
      return Response.json({ dry, ms: Date.now() - t0, chunks: parts.length, symbols: syms.length, fetched: sum('fetched'), noBars: sum('noBars'), alerts: dry ? undefined : sum('alerts'),
        setups: dry ? outs.flatMap((o: any) => o?.setups || []) : sum('setups'), errors: outs.filter((o: any) => o?.error).map((o: any) => o.error) });
    }

    // ---- bars → setups
    const found: { sym: string; s: Setup }[] = []; let fetched = 0, noBars = 0, i = 0;
    await Promise.all(Array.from({ length: 6 }, async () => { while (i < syms.length) {
      const sym = syms[i++];
      const bars: Bar[] = (await yahooBars(sym)).filter(b => etDateOf(b.t) === et.date);   // today's session only; bars are never taken from the request
      if (bars.length < 20) { noBars++; continue; }
      fetched++;
      for (const tf of [5, 1] as const) for (const s of findSetups(toBars(bars, tf), tf)) if (s.c) found.push({ sym, s });
    } }));

    const date = et.date;
    if (dry || !found.length) {
      return Response.json({ dry, ms: Date.now() - t0, symbols: syms.length, fetched, noBars, yahoo: noBars ? Object.fromEntries(Object.entries(yahooStatus).slice(0, 5)) : undefined, setups: found.map(({ sym, s }) => ({ sym, tf: s.tf, volumeless: s.volumeless, failed: s.failed, c: s.c, d: s.d, forming: msgForming(sym, s), trigger: s.d ? msgTrigger(sym, s) : null })) });
    }

    // ---- store, then alert (a row is claimed with an UPDATE ... WHERE alerted_at IS NULL, so overlapping runs never send twice)
    const { data: mute } = await supa.from('tg_mute').select('symbol'); const muted = new Set((mute || []).map((m: any) => m.symbol));
    let sent = 0;
    for (const { sym, s } of found) {
      const c = s.c!, row = { symbol: sym, tf: s.tf, d: date, session: sessionOf(c.doneT), a_start_t: iso(s.a.startT), a_start_px: s.a.startPx, a_high_t: iso(s.a.highT), a_high_px: s.a.highPx, a_pct: s.a.pct, a_vol_x: s.a.volX,
        b_low_t: iso(s.b.lowT), b_low_px: s.b.lowPx, b_drop_pct: s.b.dropPct, c_done_t: iso(c.doneT), c_low: c.low, c_high: c.high, c_minutes: c.minutes, volumeless: s.volumeless,
        d_t: s.d ? iso(s.d.t) : null, d_px: s.d ? s.d.px : null, d_high: s.d ? s.d.high : null, d_vol_x: s.d ? s.d.volX : null, failed: s.failed, updated_at: new Date().toISOString() };
      const { data: up, error } = await supa.from('abcd_setups').upsert(row, { onConflict: 'symbol,tf,d,a_start_t' }).select('id, c_alerted_at, d_alerted_at');
      if (error || !up || !up[0]) { console.error('[abcd] upsert', sym, error?.message); continue; }
      const id = up[0].id; if (muted.has(sym)) continue;
      // a stock with a same-day pattern message today (SETUP TODAY / BREAKOUT TODAY) gets that message instead: no doubles. No answer (SQL not run yet) = send as before.
      try { const { data: own } = await supa.rpc('intraday_has', { p_symbol: sym }); if (own === true) continue; } catch (_) { /**/ }
      const claim = async (col: 'c_alerted_at' | 'd_alerted_at', text: string) => {
        const { data: ok } = await supa.from('abcd_setups').update({ [col]: new Date().toISOString() }).eq('id', id).is(col, null).select('id');
        if (ok && ok.length) { const tiered = await addTier(supa, text); await supa.from('telegram_outbox').insert(test ? { text: tiered, parse_mode: 'HTML', status: 'test' } : { text: tiered, parse_mode: 'HTML' }); sent++; }
      };
      if (!up[0].c_alerted_at && (test || now - c.doneT <= FRESH_SECONDS)) await claim('c_alerted_at', msgForming(sym, s));
      if (s.d && !up[0].d_alerted_at && (test || now - s.d.t <= FRESH_SECONDS)) await claim('d_alerted_at', msgTrigger(sym, s));
    }
    if (sent && !test) await flush();
    return Response.json({ ms: Date.now() - t0, symbols: syms.length, fetched, noBars, setups: found.length, alerts: sent });
  } catch (e) {
    return Response.json({ error: String(e).slice(0, 200) }, { status: 500 });
  }
}));
