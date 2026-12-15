// fast-scan — every-minute checks on stocks that are moving.
//  The 5-minute scans keep running. 2 minutes after each one, fast_promote() puts every stock that moved > 5¢ (under $10)
//  or >= 1% ($10+) since the previous scan on public.fast_watch; a stock leaves after 30 minutes without such a move.
//  This function runs every minute (4:00 AM – 8:00 PM ET, weekdays), prices the list from Yahoo and sends a Telegram
//  message ONLY when something happens (extended-hours price before / after the bell):
//   🚀 up:   under $10 +3% in 1 min or +6% in 5 min · $10+ +5% in 1 min or +10% in 5 min
//   🔻 down: −5% in 1 min or −10% in 5 min (any price)
//   📈/📉 new session high / low (pre-market, regular, after-hours) only for the day's runners: >= 20% away from
//        the reference (previous close before / during the session, today's close after hours); re-sent only when the
//        high / low extends at least another 5%.
//  Junk filter: price >= $0.10 and >= $1M traded today. Before the open / after the close the $1M is judged on today's
//  pre-market / after-hours volume from Nasdaq (Yahoo's volume then is still yesterday's). A 🚀/🔻 for the same stock is not
//  re-sent within 15 minutes unless it is 5% beyond the last alert.
//  Telegram commands (from your chat only): STOP XYZ → no more alerts for XYZ (here and the 👀 / ⚡ spike alerts) until
//  START XYZ. Several tickers work too: STOP INHD, AKAN. The bot confirms each command.
//  Buttons (v7, from your chat only): the 🔥 RUNNER alerts (runner_check) carry ➕ Add to Watchlist (→ user_watchlist) and
//  ✖ Ignore today (→ runner_ignore); the tap is handled here on the next run (within a minute) and the button shows the result.
//  Every alert carries "📊 Volume today X (pre-market Y) = N% of yesterday's Z": today's running volume vs the previous
//  day's full volume. Regular session from Yahoo; pre-market and after-hours from Nasdaq's extended-trading data (Yahoo's
//  free data has no extended-hours volume). Stored in public.vol_accum.
//  v8: today's volume also stays current for every stock alerted today — each run re-measures the 20 stalest readings
//  (older than 4 min), so the Telegram News page shows the running volume, not the one from the last alert.
//  v9 (STEP 88): fewer messages — $1M+ traded; 🚀/🔻 same ticker once per 15 min unless 5% further; 📈/📉 only ±20% movers, re-sent every +5%
//      + a failed session read no longer resets today's high / low (that caused false "new high" alerts below the real high)
//  v11 (STEP 89): 🚀 / 📈 for a stock that had a RUNNER alert today start with the green bar + 🔥🔥 RUNNER (e.g. the 4 PM spike)
//  v12 (STEP 94): mode "movers" (pg_cron every 2 min, 4 AM – 8 PM): measures today's volume for the 60 biggest movers not measured in 5 min.
//  mode "vol" { symbols: [...] }: the same numbers for the app pop-up.
//  v14 (STEP 101): the runner label on 🚀 / 📈 shows today's strength meter (meter_state) — 1–5 squares, 🟪 above +50%.
//  mode "diag": checks the bot (webhook / another program already reading its messages) without reading any message.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { addTier } from "../_shared/tier.ts";
import { meterSquares } from "../_shared/meter.js";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const MIN_PRICE = 0.10, MIN_DOLLARS = 1_000_000;   // STEP 88: $1M+ traded
const UP = (px: number) => px < 10 ? [0.03, 0.06] : [0.05, 0.10];   // [1 min, 5 min]
const DOWN = [0.05, 0.10], EXTEND = 0.05, RUNNER = 20;   // STEP 88: 📈/📉 only for ±20% movers, re-sent every +5%

function etParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute), wd: p.weekday };
}
async function yahooSession(): Promise<{ cookie: string; crumb: string } | null> {
  try {
    const home = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const setCookie = home.headers.get('set-cookie') || '';
    try { await home.body?.cancel(); } catch (_) { /**/ }
    const cookie = setCookie.split(',').map(c => c.trim().split(';')[0]).filter(c => c.startsWith('A')).join('; ') || setCookie.split(';')[0];
    const res = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: cookie }, signal: AbortSignal.timeout(10_000) });
    const crumb = await res.text();
    return res.ok && crumb.length > 0 && crumb.length < 40 && !/\s/.test(crumb) ? { cookie, crumb } : null;
  } catch (_) { return null; }
}
const money = (v: number) => '$' + (v < 1 ? v.toFixed(4) : v.toFixed(2));
const fvol = (v: number) => v >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? Math.round(v / 1e3) + 'K' : String(Math.round(v));

// Nasdaq extended-hours share volume ("Pre-Market Share Volume" / "After Hours Share Volume") for today, or null.
async function nasdaqExt(sym: string, type: 'pre' | 'post'): Promise<number | null> {
  for (const cls of ['stocks', 'etf']) {
    try {
      const r = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym.replace('.', '/'))}/extended-trading?markettype=${type}&assetclass=${cls}&time=0`,
        { headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' }, signal: AbortSignal.timeout(8_000) });
      if (!r.ok) { try { await r.body?.cancel(); } catch (_) { /**/ } continue; }
      const j = await r.json();
      const upd = String((j?.data?.lastUpdateInfo || []).join(' '));
      const row = j?.data?.infoTable?.rows?.[0];
      if (!row?.volume) continue;
      // only today's session counts (before 4 AM Nasdaq still shows yesterday's numbers)
      const today = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
      if (upd && !upd.includes(today)) return 0;
      const v = Number(String(row.volume).replace(/[^0-9]/g, ''));
      return isFinite(v) ? v : null;
    } catch (_) { /**/ }
  }
  return null;
}

// Today's running volume: regular session from Yahoo, pre-market / after-hours from Nasdaq; previous day's full volume from price_history.
// STEP 257: the movers run asks for more symbols at once and measures them with more parallel requests (same run time as 60 symbols at 6); other callers keep 60 / 6.
const MOVERS_PER_RUN = 80, MOVERS_PARALLEL = 8;
async function volAccum(supa: any, symsIn: string[], cap = 60, parallel = 6): Promise<Record<string, any>> {
  const syms = [...new Set(symsIn)].slice(0, cap);
  if (!syms.length) return {};
  const today = etParts().date;
  const { data: prevRows } = await supa.from('price_history').select('symbol,trading_date,volume').in('symbol', syms).lt('trading_date', today)
    .gte('trading_date', new Date(Date.now() - 12 * 864e5).toISOString().slice(0, 10)).order('trading_date', { ascending: false }).limit(2000);
  const prev: Record<string, any> = {};
  for (const r of prevRows || []) if (!prev[r.symbol]) prev[r.symbol] = r;
  const out: Record<string, any> = {};
  let i = 0;
  await Promise.all(Array.from({ length: parallel }, async () => { while (i < syms.length) { const s = syms[i++];
    try {
      const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s.replace('.', '-'))}?range=1d&interval=1m&includePrePost=true`,
        { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
      const res = (await r.json())?.chart?.result?.[0];
      const tp = res?.meta?.currentTradingPeriod, ts: number[] = res?.timestamp || [], vol: number[] = res?.indicators?.quote?.[0]?.volume || [];
      if (!tp) continue;
      const day = new Date(tp.regular.start * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const v = { pre: 0, reg: 0, post: 0 };
      if (day === today) for (let k = 0; k < ts.length; k++) {
        const t = ts[k], x = vol[k] || 0;
        if (t >= tp.pre.start && t < tp.pre.end) v.pre += x; else if (t >= tp.regular.start && t < tp.regular.end) v.reg += x; else if (t >= tp.post.start && t < tp.post.end) v.post += x;
      }
      // the regular-session total from the quote is more complete than the 1-minute bars once the session has started
      if (day === today && Date.now() / 1000 >= tp.regular.start && Number(res.meta.regularMarketVolume) > v.reg) v.reg = Number(res.meta.regularMarketVolume);
      const nowS = Date.now() / 1000;
      if (day === today && nowS >= tp.pre.start) { const x = await nasdaqExt(s, 'pre'); if (x != null && x > v.pre) v.pre = x; }
      if (day === today && nowS >= tp.post.start) { const x = await nasdaqExt(s, 'post'); if (x != null && x > v.post) v.post = x; }
      const p = prev[s];
      if (!(v.pre + v.reg + v.post > 0)) continue;   // nothing reported yet (Nasdaq has no data for some small stocks) → no line
      out[s] = { symbol: s, d: today, pre_vol: Math.round(v.pre), reg_vol: Math.round(v.reg), post_vol: Math.round(v.post), today_vol: Math.round(v.pre + v.reg + v.post),
        prev_vol: p?.volume ?? null, prev_date: p?.trading_date ?? null, updated_at: new Date().toISOString() };
    } catch (_) { /**/ } } }));
  const rows = Object.values(out);
  if (rows.length) await supa.from('vol_accum').upsert(rows, { onConflict: 'symbol' });
  return out;
}
const volLine = (a: any) => !a || !a.prev_vol ? '' :
  `\n📊 Volume today ${fvol(a.today_vol)}${a.pre_vol && a.today_vol !== a.pre_vol ? ` (pre-market ${fvol(a.pre_vol)})` : a.pre_vol ? ' pre-market' : ''}${a.post_vol ? ` (after-hours ${fvol(a.post_vol)})` : ''} = ${Math.round(a.today_vol / a.prev_vol * 100)}% of yesterday's ${fvol(a.prev_vol)}`;

// Telegram — the token never leaves this function (errors are scrubbed).
async function tg(method: string, params: Record<string, unknown>): Promise<any> {
  const token = Deno.env.get('TELEGRAM_BOT_TOKEN');
  if (!token) return { ok: false, description: 'missing TELEGRAM_BOT_TOKEN' };
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params), signal: AbortSignal.timeout(15_000) });
    return await r.json().catch(() => ({ ok: false, error_code: r.status }));
  } catch (e) { return { ok: false, description: String(e).split(token).join('***') }; }
}

async function commands(supa: any): Promise<number> {
  const chat = String(Deno.env.get('TELEGRAM_CHAT_ID') || '');
  const { data: st } = await supa.from('tg_state').select('key,val').in('key', ['tg_poll', 'tg_offset']);
  const s: Record<string, string> = Object.fromEntries((st || []).map((r: any) => [r.key, r.val]));
  if (s.tg_poll !== 'on' || !chat) return 0;
  const up = await tg('getUpdates', { offset: Number(s.tg_offset || 0), timeout: 0, allowed_updates: ['message', 'channel_post', 'callback_query'] });
  if (!up.ok) return 0;
  let next = Number(s.tg_offset || 0), n = 0;
  for (const u of up.result || []) {
    next = Math.max(next, u.update_id + 1);
    if (u.callback_query) {   // a button under a RUNNER alert
      const cq = u.callback_query, cm = cq.message;
      const mm = String(cq.data || '').match(/^rw:(add|ign):([A-Z][A-Z.\-]{0,6})$/);
      if (!cm || String(cm.chat?.id) !== chat || !mm) { await tg('answerCallbackQuery', { callback_query_id: cq.id }); continue; }
      const sym = mm[2];
      let note: string;
      if (mm[1] === 'add') {
        const { data: sec } = await supa.from('symbol_sectors').select('sector').eq('symbol', sym).maybeSingle();
        const { error } = await supa.from('user_watchlist').upsert({ symbol: sym, sector: sec?.sector || 'Custom' }, { onConflict: 'symbol', ignoreDuplicates: true });
        note = error ? `⚠️ ${sym} could not be added` : `✅ ${sym} added to your Watchlist`;
      } else {
        const { error } = await supa.from('runner_ignore').upsert({ symbol: sym, d: etParts().date }, { onConflict: 'symbol,d' });
        note = error ? `⚠️ ${sym} could not be ignored` : `✖ ${sym} ignored for today`;
      }
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: note });
      await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cm.message_id, reply_markup: { inline_keyboard: [[{ text: note, callback_data: 'rw:done' }]] } });
      n++; continue;
    }
    const m = u.message || u.channel_post;
    if (!m || String(m.chat?.id) !== chat) continue;   // only your own chat can give commands
    const cmd = String(m.text || '').trim().match(/^\/?(stop|start)(?:@\w+)?\s+(.+)$/i);
    if (!cmd) continue;
    const syms = [...new Set(cmd[2].toUpperCase().split(/[\s,]+/).map(x => x.replace(/^\$/, '')).filter(x => /^[A-Z][A-Z.\-]{0,6}$/.test(x)))];
    if (!syms.length) continue;
    if (cmd[1].toLowerCase() === 'stop') {
      await supa.from('tg_mute').upsert(syms.map(symbol => ({ symbol })), { onConflict: 'symbol' });
      await tg('sendMessage', { chat_id: chat, text: `🔕 Stopped: ${syms.join(', ')} — no more alerts for ${syms.length > 1 ? 'these' : 'it'} until you send START ${syms.join(' ')}` });
    } else {
      await supa.from('tg_mute').delete().in('symbol', syms);
      await tg('sendMessage', { chat_id: chat, text: `🔔 Started again: ${syms.join(', ')}` });
    }
    n++;
  }
  if (next !== Number(s.tg_offset || 0)) await supa.from('tg_state').upsert({ key: 'tg_offset', val: String(next) }, { onConflict: 'key' });
  return n;
}

async function flush() {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  try { const r = await fetch(Deno.env.get('SUPABASE_URL')! + '/functions/v1/telegram-outbox', { method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30_000) }); await r.text(); } catch (_) { /**/ }
}

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    if (body.mode === 'diag') {   // reads no messages: getUpdates with limit 1 and no offset confirms nothing
      const [me, wh, up] = await Promise.all([tg('getMe', {}), tg('getWebhookInfo', {}), tg('getUpdates', { limit: 1, timeout: 0 })]);
      return Response.json({ bot: me.ok ? '@' + me.result.username : me.description, webhook: wh.ok ? (wh.result.url ? 'SET' : 'none') : wh.description,
        pending: wh.result?.pending_update_count, poll: up.ok ? 'free' : `${up.error_code || ''} ${up.description || ''}`.trim(),
        chat_type: (up.result?.[0]?.message || up.result?.[0]?.channel_post)?.chat?.type || null });
    }

    if (body.mode === 'vol') {   // the app pop-up
      const syms = (Array.isArray(body.symbols) ? body.symbols : []).map((x: any) => String(x).toUpperCase()).filter((x: string) => /^[A-Z][A-Z.\-]{0,6}$/.test(x)).slice(0, 10);
      return Response.json(await volAccum(supa, syms));
    }

    if (body.mode === 'movers') {   // STEP 94: today's volume for the biggest movers (up / down 5%+, $0.025–$100; the 10%+ ones are re-measured every run) — feeds the 🌅 Live scan
      const { data: mv, error: mvErr } = await supa.rpc('vol_movers_list', { p_n: MOVERS_PER_RUN });
      if (mvErr) throw new Error(mvErr.message);
      const ms = (mv || []).map((r: any) => r.symbol);
      const got = ms.length ? await volAccum(supa, ms, MOVERS_PER_RUN, MOVERS_PARALLEL) : {};
      // no trades reported (often OTC / foreign) → a 0 reading for today, so the next run moves on to other movers
      const none = ms.filter((s: string) => !got[s]);
      if (none.length) {
        const today = etParts().date;
        const { data: have } = await supa.from('vol_accum').select('symbol').in('symbol', none).eq('d', today);
        const h = new Set((have || []).map((r: any) => r.symbol));
        const zero = none.filter((s: string) => !h.has(s)).map((s: string) => ({ symbol: s, d: today, pre_vol: 0, reg_vol: 0, post_vol: 0, today_vol: 0, prev_vol: null, prev_date: null, updated_at: new Date().toISOString() }));
        if (zero.length) await supa.from('vol_accum').upsert(zero, { onConflict: 'symbol' });
        // STEP 257: a stock that already has a reading today but reported nothing this time is marked as tried now (values untouched), otherwise a 10%+ mover without trades
        // would be picked again by every run and take a slot from the others
        if (h.size) await supa.from('vol_accum').update({ updated_at: new Date().toISOString() }).in('symbol', [...h]).eq('d', today);
      }
      return Response.json({ asked: ms.length, measured: Object.keys(got).length, none: none.length });
    }

    const cmds = await commands(supa);
    const et = etParts();
    const open = et.wd !== 'Sat' && et.wd !== 'Sun' && et.mins >= 4 * 60 && et.mins <= 20 * 60;
    if (!open && !body.force) return Response.json({ cmds, skipped: 'outside 4 AM – 8 PM ET' });

    const [{ data: watch }, { data: mute }] = await Promise.all([supa.from('fast_watch').select('symbol').limit(1000), supa.from('tg_mute').select('symbol')]);
    const muted = new Set((mute || []).map((r: any) => r.symbol));
    // keep today's running volume current for the stocks alerted today (not only when they alert again) —
    // runs alongside the scan so alerts are never delayed; the 20 stalest readings older than 4 minutes each run
    const refreshP: Promise<number> = (async () => {
      try {
        const { data: stale } = await supa.from('vol_accum').select('symbol').eq('d', et.date)
          .lt('updated_at', new Date(Date.now() - 4 * 60_000).toISOString()).order('updated_at', { ascending: true }).limit(20);
        const re = (stale || []).map((r: any) => r.symbol).filter((s: string) => !muted.has(s));
        return re.length ? Object.keys(await volAccum(supa, re)).length : 0;
      } catch (_) { return 0; }
    })();
    const syms = (watch || []).map((r: any) => r.symbol).filter((s: string) => !muted.has(s));
    if (!syms.length) return Response.json({ cmds, on_list: 0, vol_refreshed: await refreshP });

    const ys = await yahooSession();
    if (!ys) { await refreshP; throw new Error('Yahoo session failed'); }
    const fields = 'symbol,regularMarketPrice,regularMarketChangePercent,regularMarketPreviousClose,regularMarketVolume,marketState,preMarketPrice,preMarketChangePercent,postMarketPrice,postMarketChangePercent';
    const now = new Date(), nowIso = now.toISOString();
    const q: Record<string, { px: number; pct: number | null; vol: number; sess: string; sk: string }> = {};
    await Promise.all(Array.from({ length: Math.ceil(syms.length / 100) }, async (_, i) => {
      try {
        const r = await fetch(`https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(syms.slice(i * 100, i * 100 + 100).join(','))}&fields=${fields}&crumb=${encodeURIComponent(ys.crumb)}`,
          { headers: { 'User-Agent': UA, Cookie: ys.cookie }, signal: AbortSignal.timeout(15_000) });
        const j = await r.json();
        for (const x of j?.quoteResponse?.result || []) {
          const st = String(x.marketState || '');
          const pre = st === 'PRE' && x.preMarketPrice != null, post = (st === 'POST' || st === 'POSTPOST') && x.postMarketPrice != null;
          const px = Number(pre ? x.preMarketPrice : post ? x.postMarketPrice : x.regularMarketPrice);
          if (!isFinite(px) || px <= 0) continue;
          q[x.symbol] = { px, pct: Number(pre ? x.preMarketChangePercent : post ? x.postMarketChangePercent : x.regularMarketChangePercent), vol: Number(x.regularMarketVolume) || 0,
            sess: pre ? ' pre-market' : post ? ' after-hours' : '', sk: pre ? 'pre' : post ? 'post' : (st === 'REGULAR' ? 'reg' : '') };
        }
      } catch (_) { /**/ }
    }));

    const got = Object.keys(q);
    const since = new Date(now.getTime() - 7 * 60_000).toISOString();
    const [{ data: ticks }, { data: recent }, { data: sessRows, error: sessErr }] = await Promise.all([
      supa.from('fast_ticks').select('symbol,at,px').in('symbol', got).gte('at', since).limit(10000),
      supa.from('fast_alerts').select('symbol,at,px,kind').in('symbol', got).gte('at', new Date(now.getTime() - 15 * 60_000).toISOString()),   // STEP 88: 15-min re-send window
      supa.from('fast_session').select('*').in('symbol', got).eq('d', et.date)]);
    const sessMap: Record<string, any> = {};
    for (const r of sessRows || []) sessMap[`${r.symbol}:${r.sess}`] = r;
    const hist: Record<string, { t: number; px: number }[]> = {};
    for (const t of ticks || []) (hist[t.symbol] ||= []).push({ t: Date.parse(t.at), px: Number(t.px) });
    const lastUp: Record<string, number> = {}, lastDn: Record<string, number> = {};
    for (const a of recent || []) {
      if (String(a.kind).startsWith('dn')) lastDn[a.symbol] = Math.min(lastDn[a.symbol] ?? Infinity, Number(a.px));
      else if (!String(a.kind).startsWith('hi') && !String(a.kind).startsWith('lo')) lastUp[a.symbol] = Math.max(lastUp[a.symbol] || 0, Number(a.px));
    }
    const at = (s: string, agoMin: number) => {   // the tick closest to agoMin minutes ago (within ±40 s)
      const target = now.getTime() - agoMin * 60_000;
      const c = (hist[s] || []).filter(h => Math.abs(h.t - target) <= 40_000).sort((a, b) => Math.abs(a.t - target) - Math.abs(b.t - target))[0];
      return c ? c.px : null;
    };

    const msgs: string[] = [], alerts: any[] = [], keep: string[] = [], sessUp: any[] = [];
    for (const s of got) {
      const { px, pct, vol, sess, sk } = q[s];
      const p1 = at(s, 1), p5 = at(s, 5);
      if (p5 && ((px < 10 && Math.abs(px - p5) > 0.05) || (px >= 10 && Math.abs(px / p5 - 1) >= 0.01))) keep.push(s);   // still moving → stays on the list
      // session high / low (kept even when the junk filter skips the alert)
      const key = `${s}:${sk}`, ss = sk && !sessErr && sessRows ? (sessMap[key] || { symbol: s, d: et.date, sess: sk, hi: px, lo: px, hi_sent: null, lo_sent: null }) : null;
      const newHi = ss && px > Number(ss.hi), newLo = ss && px < Number(ss.lo);
      if (ss) { ss.hi = Math.max(Number(ss.hi), px); ss.lo = Math.min(Number(ss.lo), px); ss.updated_at = nowIso; sessUp.push(ss); }
      const extSess = sk === 'pre' || sk === 'post';
      if (px < MIN_PRICE || (!extSess && px * vol < MIN_DOLLARS)) continue;   // extended hours: checked below with today's volume
      const tail = `${pct != null && isFinite(pct) ? ` · ${pct >= 0 ? '+' : ''}${Math.round(pct)}% ${sk === 'post' ? 'vs close' : 'today'}` : ''}${sess}\nSTOP ${s} to mute`;
      const j1 = p1 ? px / p1 - 1 : 0, j5 = p5 ? px / p5 - 1 : 0, [u1, u5] = UP(px);
      let sent = false;
      if ((j1 >= u1 || j5 >= u5) && !(lastUp[s] && px < lastUp[s] * 1.05)) {   // up: not re-sent within 15 min unless 5% above the last alert
        const in1 = j1 >= u1, mv = in1 ? j1 : j5, from = in1 ? p1! : p5!;
        msgs.push(`🚀 ${s} +${Math.round(mv * 100)}% in ${in1 ? '1 min' : '5 min'} · ${money(px)} (from ${money(from)})${tail}`);
        alerts.push({ symbol: s, px, kind: in1 ? '1m' : '5m', move_pct: Math.round(mv * 1000) / 10 }); sent = true;
      }
      if ((j1 <= -DOWN[0] || j5 <= -DOWN[1]) && !(lastDn[s] && px > lastDn[s] * 0.95)) {   // down: not re-sent within 15 min unless 5% below the last alert
        const in1 = j1 <= -DOWN[0], mv = in1 ? j1 : j5, from = in1 ? p1! : p5!;
        msgs.push(`🔻 ${s} ${Math.round(mv * 100)}% in ${in1 ? '1 min' : '5 min'} · ${money(px)} (from ${money(from)})${tail}`);
        alerts.push({ symbol: s, px, kind: in1 ? 'dn1m' : 'dn5m', move_pct: Math.round(mv * 1000) / 10 }); sent = true;
      }
      // new session high / low once the stock is far enough from its reference (pct = Yahoo's change for this session)
      if (ss && !sent && pct != null && isFinite(pct) && Math.abs(pct) >= RUNNER) {
        const label = sk === 'pre' ? 'pre-market' : sk === 'post' ? 'after-hours' : 'intraday';
        if (newHi && pct > 0 && (!ss.hi_sent || px >= Number(ss.hi_sent) * (1 + EXTEND))) {
          msgs.push(`📈 ${s} new ${label} high ${money(px)} · +${Math.round(pct)}% ${sk === 'post' ? 'vs close' : 'today'}\nSTOP ${s} to mute`);
          alerts.push({ symbol: s, px, kind: 'hi', move_pct: Math.round(pct * 10) / 10 }); ss.hi_sent = px;
        } else if (newLo && pct < 0 && (!ss.lo_sent || px <= Number(ss.lo_sent) * (1 - EXTEND))) {
          msgs.push(`📉 ${s} new ${label} low ${money(px)} · ${Math.round(pct)}% ${sk === 'post' ? 'vs close' : 'today'}\nSTOP ${s} to mute`);
          alerts.push({ symbol: s, px, kind: 'lo', move_pct: Math.round(pct * 10) / 10 }); ss.lo_sent = px;
        }
      }
    }
    if (sessUp.length) for (let i = 0; i < sessUp.length; i += 500) await supa.from('fast_session').upsert(sessUp.slice(i, i + 500), { onConflict: 'symbol,d,sess' });

    await supa.from('fast_ticks').insert(got.map(s => ({ symbol: s, at: nowIso, px: q[s].px, pct: isFinite(Number(q[s].pct)) ? q[s].pct : null, vol: q[s].vol > 0 ? q[s].vol : null })));   // vol = Yahoo's cumulative regular-session volume (alarm type 3 / 4)
    await supa.from('fast_ticks').delete().lt('at', new Date(now.getTime() - 20 * 60_000).toISOString());
    // STEP 249 alarm center: the ticks are in, so every active alarm rule is evaluated now (the rules live in one database function); a failure here never stops the scan
    try {
      const { data: queued, error: alarmErr } = await supa.rpc('alarm_eval');
      if (alarmErr) console.error('[alarm_eval]', alarmErr.message);
      else if (Number(queued) > 0) await flush();
    } catch (e) { console.error('[alarm_eval]', String(e).slice(0, 120)); }
    if (keep.length) await supa.from('fast_watch').update({ last_move_at: nowIso }).in('symbol', keep);
    let va: Record<string, any> = {};
    if (alerts.length) {
      va = await volAccum(supa, alerts.map(a => a.symbol));
      // extended hours: >= $1M traded today (Nasdaq pre-market / after-hours volume); no Nasdaq data → yesterday's rule
      const keepIdx = alerts.map((a, k) => k).filter(k => { const a = alerts[k], s = a.symbol, x = q[s];
        if (!(x.sk === 'pre' || x.sk === 'post')) return true;
        const v = va[s]; return v ? a.px * Number(v.today_vol) >= MIN_DOLLARS : a.px * x.vol >= MIN_DOLLARS; });
      const A = keepIdx.map(k => alerts[k]), M = keepIdx.map(k => msgs[k]);
      alerts.length = 0; alerts.push(...A); msgs.length = 0; msgs.push(...M);
    }
    if (alerts.length) await supa.from('fast_alerts').insert(alerts);
    if (msgs.length) {
      // today's runners (a RUNNER alert today) carry the runner label on their 🚀 / 📈 messages too — e.g. the 4 PM spike
      const asyms = [...new Set(alerts.map(a => a.symbol))];
      const [{ data: ra }, { data: ms }] = await Promise.all([
        supa.from('runner_alerts').select('symbol,tier').eq('d', et.date).in('symbol', asyms),
        supa.from('meter_state').select('symbol,level').eq('d', et.date).eq('kind', 'run').in('symbol', asyms)]);
      const runners = new Set((ra || []).map((r: any) => r.symbol)), big = new Set((ra || []).filter((r: any) => r.tier === '15').map((r: any) => r.symbol));
      const lvl: Record<string, number> = Object.fromEntries((ms || []).map((r: any) => [r.symbol, Number(r.level) || 1]));
      // STEP 101: the runner label shows the strength meter (1–5 squares, 🟪 above +50%) instead of a fixed 5
      const bar: Record<string, string> = Object.fromEntries(await Promise.all([...runners].map(async (s: any) => [s, await meterSquares(supa, lvl[s] || 1, big.has(s))])));
      const texts = msgs.map((m, k) => { const a = alerts[k], v = volLine(va[a.symbol]);
        const t = v ? m.replace(/\nSTOP /, v + '\nSTOP ') : m;
        return runners.has(a.symbol) && (a.kind === '1m' || a.kind === '5m' || a.kind === 'hi') ? (bar[a.symbol] ? bar[a.symbol] + '\n' : '') + (big.has(a.symbol) ? '🔥🔥 RUNNER ' : '🔥 RUNNER ') + t : t; });
      await supa.from('telegram_outbox').insert(await Promise.all(texts.map(async text => ({ text: await addTier(supa, text) })))); await flush();
    }
    return Response.json({ cmds, on_list: syms.length, priced: got.length, sent: msgs.length, muted: muted.size, vol_refreshed: await refreshP });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}, { admin: true }));
