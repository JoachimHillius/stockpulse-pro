// float-sync (STEP 90) — the float (shares that trade freely) for runners and movers, from Yahoo (defaultKeyStatistics.floatShares).
//  Picks up to 60 symbols per run from float_sync_list(): today's runner alerts first, then the phase list (recent runners +
//  today's 10%+ movers), then the fast list. A known float is refreshed weekly, a missing one daily. Stored in public.symbol_float;
//  sp_float_line() turns it into "🔄 Float 2.35M · traded 34× its float 🔥" for the runner alerts and the app.
//  STEP 156: a database trigger keeps every change in symbol_float_hist; each new change of 25%+ on a penny / small cap
//  is sent to Telegram once (rules.js).
//  Started every 5 minutes by float_sync_kick() (pg_cron); does nothing when every float is fresh.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { alertText, inUniverse } from "./rules.js";
import { addTier } from "../_shared/tier.ts";
import { guard } from '../_shared/guard.ts';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function yahooSession(): Promise<{ cookie: string; crumb: string } | null> {
  try {
    const r1 = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
    const cookie = (typeof (r1.headers as any).getSetCookie === 'function' ? (r1.headers as any).getSetCookie() : [r1.headers.get('set-cookie') || ''])
      .map((c: string) => c.split(';')[0].trim()).filter(Boolean).join('; ');
    try { await r1.body?.cancel(); } catch (_) { /**/ }
    const r2 = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, cookie }, signal: AbortSignal.timeout(8000) });
    const crumb = (await r2.text()).trim();
    return r2.ok && crumb && crumb.length < 40 && !/\s/.test(crumb) ? { cookie, crumb } : null;
  } catch (_) { return null; }
}

async function lastPrice(supa: any, symbol: string): Promise<number | null> {
  const live = await supa.from('price_live').select('price').eq('symbol', symbol).maybeSingle();
  if (live.error) throw new Error(live.error.message);
  if (live.data?.price != null) return Number(live.data.price);
  const hist = await supa.from('price_history').select('close').eq('symbol', symbol).order('trading_date', { ascending: false }).limit(1);
  if (hist.error) throw new Error(hist.error.message);
  return hist.data?.[0]?.close != null ? Number(hist.data[0].close) : null;
}

async function checkChange(supa: any, row: any): Promise<boolean> {
  const { data: history, error } = await supa.from('symbol_float_hist').select('*').eq('symbol', row.symbol).order('seen_at', { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  const previous = (history || []).filter((h: any) => h.seen_at < row.seen_at).sort((a: any, b: any) => (a.seen_at < b.seen_at ? 1 : -1))[0];
  if (!previous || !alertText(row.symbol, previous, row, [])) return false;
  if (!inUniverse(await lastPrice(supa, row.symbol))) return false;
  const filings = await supa.from('sp_dilution').select('items').eq('symbol', row.symbol).maybeSingle();
  if (filings.error) throw new Error(filings.error.message);
  const { error: outboxError } = await supa.from('telegram_outbox').insert({ text: await addTier(supa, alertText(row.symbol, previous, row, filings.data?.items)) });
  if (outboxError) throw new Error('outbox: ' + outboxError.message);
  return true;
}

async function sendChangeAlerts(supa: any): Promise<number> {
  const { data: pending, error } = await supa.from('symbol_float_hist').select('*').is('checked_at', null).order('seen_at').limit(100);
  if (error) throw new Error(error.message);
  let queued = 0;
  for (const row of pending || []) {
    // claim the change first, so two overlapping runs can't both send it
    const { data: claimed } = await supa.from('symbol_float_hist').update({ checked_at: new Date().toISOString() })
      .eq('symbol', row.symbol).eq('seen_at', row.seen_at).is('checked_at', null).select('symbol');
    if (!claimed?.length) continue;
    try {
      if (await checkChange(supa, row)) queued++;
    } catch (e) {   // give the change back so the next run tries again
      await supa.from('symbol_float_hist').update({ checked_at: null }).eq('symbol', row.symbol).eq('seen_at', row.seen_at);
      console.error('[float-sync] alert', row.symbol, String(e).slice(0, 120));
    }
  }
  if (queued) {
    const sent = await fetch(Deno.env.get('SUPABASE_URL')! + '/functions/v1/telegram-outbox', { method: 'POST',
      headers: { Authorization: 'Bearer ' + Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000) });
    await sent.body?.cancel();
  }
  return queued;
}

Deno.serve(guard(async (_req: Request) => {
  try {
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: list, error } = await supa.rpc('float_sync_list', { p_n: 60 });
    if (error) throw new Error(error.message);
    const syms: string[] = (list || []).map((r: any) => r.symbol);
    // an alert problem must not stop the float sync itself
    const alerts = () => sendChangeAlerts(supa).catch(e => { console.error('[float-sync] alerts', String(e).slice(0, 120)); return 0; });
    if (!syms.length) return Response.json({ ok: true, synced: 0, alerts: await alerts() });
    const ys = await yahooSession();
    if (!ys) throw new Error('Yahoo session failed');
    const rows: any[] = [];
    let i = 0;
    await Promise.all(Array.from({ length: 6 }, async () => { while (i < syms.length) { const s = syms[i++];
      const now = new Date().toISOString();
      try {
        const r = await fetch(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(s.replace('.', '-'))}?modules=defaultKeyStatistics&crumb=${encodeURIComponent(ys.crumb)}`,
          { headers: { 'User-Agent': UA, cookie: ys.cookie }, signal: AbortSignal.timeout(10000) });
        if (!r.ok) { try { await r.body?.cancel(); } catch (_) { /**/ } rows.push({ symbol: s, float_shares: null, shares_out: null, updated_at: now, error: 'HTTP ' + r.status }); continue; }
        const ks = (await r.json())?.quoteSummary?.result?.[0]?.defaultKeyStatistics || {};
        const fl = Number(ks.floatShares?.raw), so = Number(ks.sharesOutstanding?.raw ?? ks.impliedSharesOutstanding?.raw);
        rows.push({ symbol: s, float_shares: fl > 0 ? fl : null, shares_out: so > 0 ? so : null, updated_at: now, error: fl > 0 ? null : 'no float' });
      } catch (e) { rows.push({ symbol: s, float_shares: null, shares_out: null, updated_at: now, error: String(e).slice(0, 80) }); }
    } }));
    // a failed lookup never wipes a known float
    const good = rows.filter(r => r.float_shares), bad = rows.filter(r => !r.float_shares);
    if (good.length) await supa.from('symbol_float').upsert(good, { onConflict: 'symbol' });
    if (bad.length) {
      const { data: known } = await supa.from('symbol_float').select('symbol').in('symbol', bad.map(r => r.symbol)).not('float_shares', 'is', null);
      const k = new Set((known || []).map((r: any) => r.symbol));
      const fresh = bad.filter(r => !k.has(r.symbol));
      if (fresh.length) await supa.from('symbol_float').upsert(fresh, { onConflict: 'symbol' });
      if (k.size) await supa.from('symbol_float').update({ updated_at: new Date().toISOString() }).in('symbol', [...k]);
    }
    return Response.json({ ok: true, asked: syms.length, synced: good.length, missing: bad.length, alerts: await alerts() });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}));
