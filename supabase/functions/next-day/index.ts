// next-day (STEP 168): next-day outlook for the 14 MAG 7+ stocks (the Single Pattern pop-up's "Next day" section). rules.js holds the math.
//  mode "auto" (default, pg_cron): New York 4:20 PM → one pooled model for all the stocks, an outlook row per stock in public.nextday_outlook, and ONE Telegram message
//    that lists only the 🟢 / 🔴 stocks (once only; nothing when all are 🟠).
//  mode "refresh" (the page calls it after an OMEN upload has been saved): works the outlook out again with the newest OMEN flow; never sends Telegram.
//  mode "upload" (called by the pop-up with the signed-in user's token): parses a thinkorswim "StockAndOptionQuoteFor<SYM>" CSV (TSLA only for now) and saves it with its time and slot.
//  mode "backtest": fits on the older data and reports the hit rate per light over the last 12 months (read-only).
// Today's OMEN flow is uploaded by hand after the close, so at 4:20 PM it is usually not there yet: the flow input is then left out until a refresh brings it in.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { etToday, isUsTradingDay } from '../_shared/market-days.ts';
import { YAHOO_UA } from '../_shared/yahoo.ts';
import { addTier } from '../_shared/tier.ts';
import { loadMag7 } from '../_shared/mag7.js';
import { afterStreak, backtest, buildRows, evaluateTos, eventNote, featureVector, fitBoth, lastTen, lightOf, parseThinkorswim, predictBoth, reasonOf, slotOf, streakOf, summarize, telegramText, TOS, unusualFlags, weekOfMonth, weekdayOf } from './rules.js';
import { guard } from '../_shared/guard.ts';

let SYMBOLS: string[] = [];   // the MAG 7+ list, read from the database on every request (_shared/mag7.js)
const UPLOAD_SYMBOLS = ['TSLA'];   // thinkorswim uploads: TSLA only for now
const TRAIN_YEARS = 5;
const etTimeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etHm = (ms: number) => etTimeFormat.format(new Date(ms));
type Bar = { d: string; o: number; c: number };

const dayMinus = (day: string, days: number) => new Date(Date.parse(day + 'T12:00:00Z') - days * 864e5).toISOString().slice(0, 10);
const nextTradingDay = (d: string) => { let t = d; for (let i = 0; i < 10; i++) { t = new Date(Date.parse(t + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); if (isUsTradingDay(t)) return t; } return t; };

// deno-lint-ignore no-explicit-any
async function loadBars(supa: any, symbol: string, from: string): Promise<Bar[]> {   // one stock's daily history, 1000 rows a page
  const bars: Bar[] = [];
  for (let start = 0; start < 6000; start += 1000) {
    const { data, error } = await supa.from('price_history').select('trading_date, open, close').eq('symbol', symbol).gte('trading_date', from).order('trading_date', { ascending: true }).range(start, start + 999);
    if (error) throw new Error('price_history: ' + error.message);
    for (const r of data || []) if (r.open != null && r.close != null) bars.push({ d: String(r.trading_date), o: Number(r.open), c: Number(r.close) });
    if (!data || data.length < 1000) break;
  }
  return bars;
}
// deno-lint-ignore no-explicit-any
async function loadOmen(supa: any): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {};
  for (let start = 0; start < 10000; start += 1000) {
    const { data, error } = await supa.from('omen_daily_summary').select('symbol, trading_date, sentiment').in('symbol', SYMBOLS).order('trading_date', { ascending: true }).range(start, start + 999);
    if (error) throw new Error('omen_daily_summary: ' + error.message);
    for (const r of data || []) if (r.sentiment != null) (out[r.symbol] ||= {})[String(r.trading_date)] = Number(r.sentiment);
    if (!data || data.length < 1000) break;
  }
  return out;
}

// last regular-session price and the last after-hours price of today, from Yahoo's 1-minute bars (null when Yahoo does not answer)
async function yahooToday(symbol: string, today: string) {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1m&range=1d&includePrePost=true`, { headers: { 'User-Agent': YAHOO_UA }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const r = (await res.json())?.chart?.result?.[0];
    const closes = r?.indicators?.quote?.[0]?.close || [];
    let regular: number | null = null, after: number | null = null;
    (r?.timestamp || []).forEach((t: number, i: number) => {
      if (closes[i] == null || new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) !== today) return;
      const hm = etHm(t * 1000);
      if (hm >= '09:30' && hm < '16:00') regular = closes[i]; else if (hm >= '16:00' && hm < '20:00') after = closes[i];
    });
    return regular == null ? null : { regular, after };
  } catch (e) { console.error('[next-day] Yahoo', symbol, String(e).slice(0, 120)); return null; }
}

// deno-lint-ignore no-explicit-any
async function tosWeight(supa: any, owner: string) {
  const { data } = await supa.from('nextday_model').select('tos_weight').eq('user_id', owner).maybeSingle();
  return data?.tos_weight == null ? 0 : Number(data.tos_weight);
}

// deno-lint-ignore no-explicit-any
async function run(supa: any, owner: string, today: string, at: '4:20 PM' | 'refresh', url: string, key: string) {
  const from = dayMinus(today, TRAIN_YEARS * 365);
  const [omen, tw, etfRows, ...history] = await Promise.all([loadOmen(supa), tosWeight(supa, owner), supa.from('nextday_etf').select('symbol, long_etf, inverse_etf').then((r: { data: unknown[] | null }) => r.data || []), ...SYMBOLS.map(s => loadBars(supa, s, from))]);
  const bars: Record<string, Bar[]> = {};
  SYMBOLS.forEach((s, i) => { bars[s] = (history[i] as Bar[]).filter(b => b.d < today); });   // today's daily row may still be a half-finished one
  const rows = SYMBOLS.flatMap(s => buildRows(bars[s], omen[s] || {}, s));
  const model = fitBoth(rows);
  model.open[TOS] = tw; model.close[TOS] = tw;
  const etf = Object.fromEntries((etfRows as { symbol: string; long_etf: string; inverse_etf: string }[]).map(r => [r.symbol, r]));
  const quotes = await Promise.all(SYMBOLS.map(s => yahooToday(s, today)));
  const { data: upload } = await supa.from('nextday_uploads').select('summary').eq('user_id', owner).eq('symbol', 'TSLA').eq('d', today).order('uploaded_at', { ascending: false }).limit(1).maybeSingle();
  const note = eventNote(today, nextTradingDay(today));
  const out: Record<string, unknown>[] = [], items: { symbol: string; p: number; light: string; etf: string | null; reason: string }[] = [];
  SYMBOLS.forEach((symbol, i) => {
    const quote = quotes[i], list = bars[symbol], prev = list.at(-1);
    if (!quote || !prev || list.length < 15) return;   // no price (or hardly any history): no outlook for this stock tonight
    const closes = [...list.map(b => b.c), quote.regular], streak = streakOf(closes), series = omen[symbol] || {};
    const dates = Object.keys(series).sort(), before = [...dates].reverse().find(d => d < today);
    const omenChg = series[today] != null && before != null ? series[today] - series[before] : null;
    const afterHours = quote.after != null ? (quote.after / quote.regular - 1) * 100 : null;
    const tosPc = symbol === 'TSLA' ? upload?.summary?.totalExToday?.pcVol ?? null : null;
    const ctx = { move: (quote.regular / prev.c - 1) * 100, streakDir: streak.dir, streakN: streak.n, weekday: weekdayOf(today), weekOfMonth: weekOfMonth(today), omenChg, afterHours, tosPc };
    const { pOpen, pClose } = predictBoth(model, ctx), reason = reasonOf(model.open, ctx), full = [...list, { d: today, o: quote.regular, c: quote.regular }];
    out.push({ user_id: owner, symbol, d: today, p_open: pOpen, p_close: pClose, light_open: lightOf(pOpen), light_close: lightOf(pClose), reason, event_note: note,
      streak_dir: streak.dir, streak_n: streak.n, move_pct: ctx.move, omen_chg: omenChg, last10: lastTen(full), after_streak: afterStreak(full, streak.dir, streak.n, 2),
      flags: unusualFlags({ streakDir: streak.dir, streakN: streak.n, omenChg, move: ctx.move }),
      inputs: { ...ctx, price: quote.regular, prev_close: prev.c, tos_weight: tw, logit_open: Math.log(pOpen / (1 - pOpen)) - tw * featureVector(ctx)[TOS], at }, source: 'live', updated_at: new Date().toISOString() });
    items.push({ symbol, p: pOpen, light: lightOf(pOpen) as string, etf: etf[symbol] ? (lightOf(pOpen) === 'green' ? etf[symbol].long_etf : etf[symbol].inverse_etf) : null, reason });
  });
  if (out.length < 10) return { status: 'too_few_quotes', stocks: out.length };   // Yahoo hiccup: nothing stored, the next try works it out
  const { error: saveError } = await supa.from('nextday_outlook').upsert(out, { onConflict: 'user_id,symbol,d' });
  if (saveError) throw new Error('nextday_outlook: ' + saveError.message);
  if (at === 'refresh') return { status: 'refreshed', stocks: out.length };

  // the message is claimed first, so two overlapping runs cannot send it twice
  await supa.from('nextday_runs').upsert([{ user_id: owner, d: today }], { onConflict: 'user_id,d', ignoreDuplicates: true });
  const { data: claimed } = await supa.from('nextday_runs').update({ sent_420_at: new Date().toISOString() }).eq('user_id', owner).eq('d', today).is('sent_420_at', null).select('d');
  if (!claimed?.length) return { status: 'already_sent', stocks: out.length };
  await refreshTosModel(supa, owner, bars.TSLA).catch(e => console.error('[next-day] tos model', String(e).slice(0, 160)));
  const text = telegramText({ at, items, note });
  if (!text) return { status: 'all_orange', stocks: out.length };   // nothing to say
  const { error: outboxError } = await supa.from('telegram_outbox').insert({ text: await addTier(supa, text) });
  if (outboxError) { await supa.from('nextday_runs').update({ sent_420_at: null }).eq('user_id', owner).eq('d', today); throw new Error('outbox: ' + outboxError.message); }
  const sent = await fetch(url + '/functions/v1/telegram-outbox', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000) });
  await sent.body?.cancel();
  return { status: 'sent', stocks: out.length, listed: items.filter(i => i.light !== 'orange').map(i => i.symbol) };
}

// once 20 trading days of TSLA uploads exist: does the put/call volume help? Stored in nextday_model; until then the weight stays 0.
// deno-lint-ignore no-explicit-any
async function refreshTosModel(supa: any, owner: string, bars: Bar[]) {
  const [{ data: uploads }, { data: lights }] = await Promise.all([
    supa.from('nextday_uploads').select('d, uploaded_at, summary').eq('user_id', owner).eq('symbol', 'TSLA').order('uploaded_at', { ascending: false }).limit(400),
    supa.from('nextday_outlook').select('d, inputs').eq('user_id', owner).eq('symbol', 'TSLA').limit(400),
  ]);
  const pcByDay: Record<string, number> = {};
  for (const u of uploads || []) if (pcByDay[u.d] == null && u.summary?.totalExToday?.pcVol != null) pcByDay[u.d] = u.summary.totalExToday.pcVol;   // newest upload of each day
  const index = new Map(bars.map((b, i) => [b.d, i]));
  const days = [];
  for (const l of lights || []) {
    const i = index.get(l.d), pc = pcByDay[l.d], logit = l.inputs?.logit_open;
    if (i == null || pc == null || logit == null || !bars[i + 1]) continue;
    days.push({ pc, offset: logit, up: bars[i + 1].o > bars[i].c ? 1 : 0 });
  }
  const result = evaluateTos(days);
  await supa.from('nextday_model').upsert([{ user_id: owner, tos_weight: result.weight, tos_days: result.days, tos_note: result.note, updated_at: new Date().toISOString() }], { onConflict: 'user_id' });
}

// deno-lint-ignore no-explicit-any
async function backtestReport(supa: any, today: string) {
  const from = dayMinus(today, TRAIN_YEARS * 365), omen = await loadOmen(supa);
  let rows: ReturnType<typeof buildRows> = [];
  for (const s of SYMBOLS) rows = rows.concat(buildRows((await loadBars(supa, s, from)).filter(b => b.d < today), omen[s] || {}, s));
  return { status: 'ok', testFrom: dayMinus(today, 365), report: backtest(rows, dayMinus(today, 365)).report };
}

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const url = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supa = createClient(url, key);
    const { data: owner, error: ownerError } = await supa.rpc('sp_owner');
    if (ownerError || !owner) throw new Error('no owner');
    SYMBOLS = await loadMag7(supa);
    const today = etToday(), hm = etHm(Date.now());

    if (body.mode === 'upload' || body.mode === 'refresh') {   // the signed-in user's own token (the page calls these)
      const auth = req.headers.get('Authorization') || '';
      const mine = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
      const { data: who } = await mine.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
      if (!who?.user || who.user.id !== owner) return Response.json({ status: 'forbidden' }, { status: 403 });
      if (body.mode === 'refresh') return Response.json(isUsTradingDay(today) && hm >= '16:00' ? await run(supa, owner, today, 'refresh', url, key) : { status: 'outside_window', hm });
      const symbol = String(body.symbol || 'TSLA').toUpperCase();
      if (!UPLOAD_SYMBOLS.includes(symbol)) return Response.json({ status: 'error', error: `Uploads are for ${UPLOAD_SYMBOLS.join(', ')} only for now.` }, { status: 400 });
      const csv = String(body.csv || '');
      if (csv.length > 3_000_000) return Response.json({ status: 'error', error: 'The file is too large.' }, { status: 413 });
      let parsed;
      try { parsed = parseThinkorswim(csv, symbol); } catch (e) { return Response.json({ status: 'error', error: (e as Error).message }, { status: 400 }); }
      const slot = slotOf(hm) || 'other';
      const { data: earlier } = await mine.from('nextday_uploads').select('id, d, slot, expirations').eq('symbol', symbol).lt('d', today).order('d', { ascending: false }).order('uploaded_at', { ascending: false }).limit(12);
      const prev = (earlier || []).find((u: { d: string; slot: string }) => u.d === earlier![0].d && u.slot === slot) || (earlier || [])[0] || null;   // the previous trading day's upload, the same slot if it has one
      const summary = { ...summarize(parsed, prev ? prev.expirations : null), comparedWith: prev ? { id: prev.id, d: prev.d, slot: prev.slot } : null };
      const { data: saved, error } = await mine.from('nextday_uploads').insert({ symbol, d: today, slot, file_time: parsed.fileTime, last: summary.last, summary, expirations: parsed.expirations }).select('id, d, slot, uploaded_at').single();
      if (error) throw new Error(error.message);
      return Response.json({ status: 'ok', upload: { ...saved, symbol, file_time: parsed.fileTime, last: summary.last, summary } });
    }
    if (body.mode === 'backtest') return Response.json(await backtestReport(supa, today));

    if (!isUsTradingDay(today)) return Response.json({ status: 'not_a_trading_day' });
    // pg_cron runs in UTC, so both daylight-saving variants are scheduled; only the New York 4:20 PM window acts
    if (!(hm >= '16:20' && hm < '16:55')) return Response.json({ status: 'outside_window', hm });
    return Response.json(await run(supa, owner, today, '4:20 PM', url, key));
  } catch (e) {
    console.error('[next-day]', String(e).slice(0, 300));
    return Response.json({ status: 'error', error: String(e).slice(0, 200) }, { status: 500 });
  }
}, { admin: true }));
