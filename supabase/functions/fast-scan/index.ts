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
//  v33 (STEP 326): pre-market / after-hours volume is read from Schwab FIRST (read-only 1-minute price history with extended hours, one request per stock per run, at most 60 a minute), Nasdaq is the fallback,
//      and no answer is NULL (unknown), never 0. vol_feed_status.source says which source answered. No orders: only /marketdata/v1/pricehistory is called.
//  v15 (STEP 283): the volume feed can fail without hiding movers. Nasdaq answered slowly (8+ s) on 12/17 and every pre-market reading was saved as 0.
//      A source that does not answer is now UNKNOWN (NULL in vol_accum), never 0; a real 0 is only saved when Nasdaq answered and reported no trades.
//      The slow source can no longer hold up prices or alarms: the movers run answers at once and works in the background, the end-of-run refresh is background too,
//      and an alert waits at most 4 s for a volume. Each movers run reports to vol_feed_note(): ONE Telegram message when the feed goes down, ONE when it is back.
//      mode "probe" { symbol }: read-only check of every volume source from this server (status, time, number).
//  v30 (STEP 287): every volume reading carries the price and % vs the previous close; the pullback & hold watch and the volume-surge alert
//      run here every minute (rules and numbers: database pb_eval() and pb_settings).
//  v32 (STEP 306): a large cap's 🚀 / 🔻 also writes a voice row (alarm_events kind 'large_spike'); large cap = sp_size_tier 'large' / 'both', the Scan window's rule.
//  v31 (STEP 302): FIRST SIGHTING. A stock whose first price of this session (or first in 10 minutes) is already +/-15% from its reference gets one
//      "just showed up" alert at once (🚀 / 🔻), with the computer voice (alarm_events, owner only). The 1-minute rules below need a previous minute and cannot fire on a first price.
//  mode "diag": checks the bot (webhook / another program already reading its messages) without reading any message.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { addTier } from "../_shared/tier.ts";
import { breakoutPass, type Bar } from "../_shared/breakout.ts";
import { checkSymbol } from "../_shared/edgar_flags.ts";
import { intradayPass, type Pt } from "../_shared/intraday.ts";
import { meterSquares } from "../_shared/meter.js";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { guard } from '../_shared/guard.ts';
import { schwabVolumeSource } from '../_shared/schwab.ts';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const MIN_PRICE = 0.10, MIN_DOLLARS = 1_000_000;   // STEP 88: $1M+ traded
const UP = (px: number) => px < 10 ? [0.03, 0.06] : [0.05, 0.10];   // [1 min, 5 min]
const NA_MOVE = 20, NA_MIN_PRICE = 0.30;   // volume unknown in extended hours: session move of 20%+ (up or down) and price $0.30+
const FIRST_MOVE = 15, FIRST_REG_STEP = 6;   // STEP 302: first sighting: 15%+ from the session reference; regular session also 6%+ from its last known price today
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

// Nasdaq extended-hours share volume ("Pre-Market Share Volume" / "After Hours Share Volume") for today.
// st 'ok'  = Nasdaq answered; v is the number (0 only when it answered and there is nothing today / no trades).
// st 'fail' = no usable answer (timeout, blocked, rate limit, server error, broken page): v is null = UNKNOWN. Never turn this into 0.
// 12/17: from this server Nasdaq answers in 9-10 s (it was fast before), so 8 s gave up on every call. It gets 20 s, once per stock; the work is in the background and in parallel, so the wait costs nothing.
const NASDAQ_TIMEOUT_MS = Number(Deno.env.get('NASDAQ_TIMEOUT_MS')) || 20_000;
type Ext = { v: number | null; st: 'ok' | 'fail' | 'skip'; ms: number; why?: string; n?: number };   // 'skip' = we chose not to ask (backing off / asked recently): says nothing about the source; n = HTTP calls made
async function nasdaqExt(sym: string, type: 'pre' | 'post', timeoutMs = NASDAQ_TIMEOUT_MS): Promise<Ext> {
  const t0 = Date.now();
  let n = 0;   // HTTP calls made: the stocks -> etf second try counts too
  for (const cls of ['stocks', 'etf']) {
    try {
      n++;
      const r = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym.replace('.', '/'))}/extended-trading?markettype=${type}&assetclass=${cls}&time=0`,
        { headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' }, signal: AbortSignal.timeout(timeoutMs) });
      if (r.status === 429 || r.status === 403 || r.status >= 500) { try { await r.body?.cancel(); } catch (_) { /**/ } return { v: null, st: 'fail', ms: Date.now() - t0, n, why: r.status === 429 ? 'rate limit' : r.status === 403 ? 'blocked' : 'server error' }; }
      if (!r.ok) { try { await r.body?.cancel(); } catch (_) { /**/ } continue; }
      const j = await r.json();
      if (!j?.data?.infoTable) return { v: null, st: 'fail', ms: Date.now() - t0, n, why: 'unreadable answer' };   // an error or block page is not "no volume"
      const upd = String((j?.data?.lastUpdateInfo || []).join(' '));
      const row = j.data.infoTable.rows?.[0];
      if (!row?.volume) continue;
      // only today's session counts (before 4 AM Nasdaq still shows yesterday's numbers)
      const today = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
      if (upd && !upd.includes(today)) return { v: 0, st: 'ok', ms: Date.now() - t0, n };
      const v = Number(String(row.volume).replace(/[^0-9]/g, ''));
      return isFinite(v) ? { v, st: 'ok', ms: Date.now() - t0, n } : { v: null, st: 'fail', ms: Date.now() - t0, n, why: 'unreadable answer' };
    } catch (e) { return { v: null, st: 'fail', ms: Date.now() - t0, n, why: (e as any)?.name === 'TimeoutError' ? 'timeout' : 'no connection' }; }
  }
  return { v: 0, st: 'ok', ms: Date.now() - t0, n };   // answered for stocks and ETFs: no trades reported
}
// ---- Pre-market / after-hours volume sources, and the rules for knocking on them (12/18) ----
// Nasdaq has refused every call since 12/17 10:06 ET, and the movers run kept knocking every 2 minutes. Now every source has the same discipline:
//  * DOWN (3 failed calls in a row, counted across runs): ONE test call every 30 minutes, nothing else. A good answer ends the back-off.
//  * UP: at most 6 calls at the same time, at most 60 calls per run (last week's level: 60 stocks per run, 1 call each), the biggest movers first
//    (the movers list is already in that order), and the same stock is not asked again within 10 minutes. The rest show "volume n/a" (or keep their saved reading).
// The state lives in public.nasdaq_ask_log, because every run is a new process. If that table cannot be read, NO call is made (fail closed).
// A source is plugged in by adding one entry to volumeSources(): it gets its own back-off state and is tried after the ones before it.
// STEP 326: Schwab (read-only 1-minute history with extended hours, server side) is asked FIRST; Nasdaq is the fallback; if neither answers the volume is NULL (unknown), never 0.
// A Schwab that is not connected (or has nothing yet) is 'skip': it says nothing about the feed and Nasdaq is tried as before.
// Never a proxy, another server, another address or another identity: the same plain request from the same place, just fewer of them.
type VolumeSource = { name: string; ext: (sym: string, type: 'pre' | 'post', timeoutMs?: number) => Promise<Ext> };
const volumeSources = (supa: any): VolumeSource[] => [schwabVolumeSource(supa), { name: 'nasdaq', ext: nasdaqExt }];
const SRC_PARALLEL = 6, SRC_CALLS_PER_RUN = 60, SRC_RESPACE_MS = 10 * 60_000, SRC_TEST_EVERY_MS = 30 * 60_000, SRC_FAILS_TO_DOWN = 3;
type Gate = { src: VolumeSource; ready: boolean; fails: number; lastAt: number; okInRun: boolean; testing: boolean; testDone: Promise<void> | null; endTest: () => void; calls: number; running: number; waiters: Array<() => void>; asked: Map<string, number>; fresh: Map<string, number> };
async function loadGates(supa: any, syms: string[], dry: boolean, sources: VolumeSource[]): Promise<Gate[]> {
  return await Promise.all(sources.map(async (src): Promise<Gate> => {
    const g: Gate = { src, ready: false, fails: 0, lastAt: 0, okInRun: false, testing: false, testDone: null, endTest: () => {}, calls: 0, running: 0, waiters: [], asked: new Map(), fresh: new Map() };
    if (dry) return g;   // the read-only check never calls a source
    try {
      const { data, error } = await supa.from('nasdaq_ask_log').select('symbol,kind,asked_at,fails').in('kind', [`${src.name}:feed`, `${src.name}:pre`, `${src.name}:post`]).in('symbol', ['*', ...syms]);
      if (error) { console.error('[volume-source] state unreadable, no calls:', String(error.message).slice(0, 100)); return g; }
      const feed = (data || []).find((r: any) => r.symbol === '*');
      if (feed) { g.fails = Number(feed.fails) || 0; g.lastAt = Date.parse(feed.asked_at) || 0; }
      else { const { data: st } = await supa.from('vol_feed_status').select('down').eq('id', 1).maybeSingle(); if (st?.down) g.fails = SRC_FAILS_TO_DOWN; }   // no state yet and the monitor says down: start backed off (the first test is due at once)
      for (const r of data || []) if (r.symbol !== '*') g.asked.set(`${r.symbol}:${r.kind.split(':')[1]}`, Date.parse(r.asked_at) || 0);
      g.ready = true;
    } catch (e) { console.error('[volume-source] state unreadable, no calls:', String(e).slice(0, 100)); }
    return g;
  }));
}
const gateDown = (g: Gate) => g.fails >= SRC_FAILS_TO_DOWN;
// may this call go out now? Returns null to go ahead, or the reason it must not.
function gateCheck(g: Gate, sym: string, type: 'pre' | 'post'): string | null {
  const now = Date.now();
  if (!g.ready) return 'state unavailable';
  if (gateDown(g)) {
    if (g.testing || now - g.lastAt < SRC_TEST_EVERY_MS) return 'backing off';
    g.testing = true; g.testDone = new Promise<void>(r => { g.endTest = r; }); return null;   // the ONE test call; the others wait for its answer
  }
  if (g.calls >= SRC_CALLS_PER_RUN) return 'run limit';
  if (now - (g.asked.get(`${sym}:${type}`) || 0) < SRC_RESPACE_MS) return 'asked recently';
  return null;
}
async function gateCall(g: Gate, sym: string, type: 'pre' | 'post', stat: VolStat): Promise<Ext> {
  // until the source has answered once in this run, no more calls are out at the same time than failures are left before it counts as down (3 in a row): a refusal costs 3 calls, not 6
  const room = () => g.okInRun ? SRC_PARALLEL : Math.max(1, Math.min(SRC_PARALLEL, SRC_FAILS_TO_DOWN - g.fails));
  while (g.running >= room()) await new Promise<void>(r => g.waiters.push(r));
  g.running++;
  try {
    // the checks were made before this call waited for a free slot: look again, the run may have been paused or used up its calls meanwhile
    if (stat.paused || (!gateDown(g) && g.calls >= SRC_CALLS_PER_RUN)) return { v: null, st: 'skip', ms: 0, why: stat.paused ? 'paused' : 'run limit' };
    const wasTest = gateDown(g);
    g.calls++;   // counted when it goes out, so calls in flight count too
    const x = await g.src.ext(sym, type);
    const now = Date.now();
    if (x.st === 'skip') {   // the source chose not to ask (e.g. Schwab not connected): nothing was spent, nothing is remembered, and a test call is handed back
      g.calls--;
      if (wasTest) { g.testing = false; g.endTest(); }
      return x;
    }
    g.calls += (x.n || 1) - 1; g.asked.set(`${sym}:${type}`, now); g.fresh.set(`${sym}:${type}`, now);
    if (x.st === 'ok') { g.fails = 0; g.okInRun = true; } else g.fails++;
    if (x.st !== 'ok' && gateDown(g)) { g.lastAt = now; stat.paused = true; }   // three in a row (or the test failed): stop for this run, next test in 30 minutes
    if (wasTest) { g.lastAt = now; g.testing = false; g.endTest(); }
    return x;
  } finally { g.running--; g.waiters.shift()?.(); }
}
async function saveGates(supa: any, gates: Gate[]) {
  for (const g of gates) {
    if (!g.ready) continue;
    const rows: any[] = [{ symbol: '*', kind: `${g.src.name}:feed`, asked_at: new Date(g.lastAt || Date.now()).toISOString(), fails: g.fails }];
    for (const [k, t] of g.fresh) { const [symbol, type] = k.split(':'); rows.push({ symbol, kind: `${g.src.name}:${type}`, asked_at: new Date(t).toISOString(), fails: 0 }); }
    if (g.calls === 0 && !g.fresh.size) rows.length = 0;
    if (rows.length) { const { error } = await supa.from('nasdaq_ask_log').upsert(rows, { onConflict: 'symbol,kind' }); if (error) console.error('[volume-source] state not saved:', String(error.message).slice(0, 100)); }
  }
}
// What one measuring pass saw, for the feed monitor: how many Nasdaq calls worked / failed, why, and how long they took.
type VolStat = { src: Record<string, number>; ok: number; fail: number; why: Record<string, number>; ms: number[]; unknown: number; callOk: number; callFail: number; paused: boolean; sess: '' | 'pre' | 'post' };
const newStat = (): VolStat => ({ src: {}, ok: 0, fail: 0, why: {}, ms: [], unknown: 0, callOk: 0, callFail: 0, paused: false, sess: '' });
// a promise that gives up after ms (the work keeps going in the background; the caller just stops waiting)
const within = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p, new Promise<T>(r => setTimeout(() => r(fallback), ms))]);
// work that may finish after the answer has gone out (Supabase keeps the function alive for it)
const background = (p: Promise<unknown>) => { try { (globalThis as any).EdgeRuntime?.waitUntil(p); } catch (_) { /**/ } };
const hasBackground = () => typeof (globalThis as any).EdgeRuntime?.waitUntil === 'function';

// Today's running volume: regular session from Yahoo, pre-market / after-hours from Nasdaq; previous day's full volume from price_history.
// STEP 257: the movers run asks for more symbols at once and measures them with more parallel requests (same run time as 60 symbols at 6); other callers keep 60 / 6.
// 12/17: 30 parallel calls on top of ~100 stocks per run ended with Nasdaq refusing every connection (also from another network). Gentler: 12 at a time, 48 per run,
// 12/18: the knocking rules (down = one test call per 30 minutes; up = 6 at a time, 60 per run, same stock once per 10 minutes) are the volumeSources() gate above.
const MOVERS_PER_RUN = 48, MOVERS_PARALLEL = 12, MOVERS_BUDGET_MS = 45_000;
// Every share counted once. Yahoo's day total (meta.regularMarketVolume) is the truth for the regular session; the 1-minute bars are used ONLY when that total is missing.
// (12/17: LVWR's bars summed to 499.6M, exactly double the total of 255.7M. Taking the larger of the two stored the doubled number.)
// Facts: the total already contains the pre-market shares (WIMI: Nasdaq pre 133.3M, Yahoo total 167.8M; pre + total would say 301M).
// Exception: a total clearly smaller than the saved pre-market volume cannot contain it (HUBC 12/16: pre 63M, total 4.1M), so there pre-market is added.
// After-hours: the total stops at 4:00 PM plus the late closing prints (AMOD 12/16: total = official daily volume 448.9M, Nasdaq counted 179M after-hours on top), so after-hours is added,
// unless the total has clearly grown by the after-hours amount beyond a trustworthy bar sum.
function combineVolume(i: { pre: number; post: number; barsReg: number; meta: number; nowS: number; tp: any }) {
  const { pre, post, barsReg, meta, nowS, tp } = i;
  if (nowS < tp.regular.start) return { pre, reg: 0, post: 0, total: pre, preIncluded: false, postInMeta: false, source: 'nasdaq' };
  const barsOk = barsReg > 0 && meta > 0 && barsReg <= meta * 1.02;   // bars that exceed the total are broken (LVWR): never trusted
  const postInMeta = nowS >= tp.post.start && post > 0 && barsOk && meta - barsReg >= 0.9 * post;
  const total0 = meta > 0 ? (postInMeta ? Math.max(meta - post, 0) : meta) : barsReg;   // the regular session as Yahoo counts it
  const preIncluded = pre <= 0 || total0 >= 0.9 * pre;
  const reg = preIncluded ? Math.max(total0 - pre, 0) : total0;
  return { pre, reg, post, total: pre + reg + post, preIncluded, postInMeta, source: meta > 0 ? 'yahoo total' : 'bars' };
}
async function volAccum(supa: any, symsIn: string[], cap = 60, parallel = 6, opt: { budgetMs?: number; stat?: VolStat; dry?: boolean; showBars?: boolean; assume?: Record<string, any>; day?: string } = {}): Promise<Record<string, any>> {
  const syms = [...new Set(symsIn)].slice(0, cap);
  if (!syms.length) return {};
  const today = opt.day || etParts().date, stat = opt.stat || newStat(), stopAt = opt.budgetMs ? Date.now() + opt.budgetMs : Infinity;
  const { data: prevRows } = await supa.from('price_history').select('symbol,trading_date,volume,close').in('symbol', syms).lt('trading_date', today)
    .gte('trading_date', new Date(Date.now() - 12 * 864e5).toISOString().slice(0, 10)).order('trading_date', { ascending: false }).limit(2000);
  const prev: Record<string, any> = {};
  for (const r of prevRows || []) if (!prev[r.symbol]) prev[r.symbol] = r;
  const { data: haveRows } = await supa.from('vol_accum').select('*').in('symbol', syms).eq('d', today);
  const have: Record<string, any> = {};
  for (const r of haveRows || []) have[r.symbol] = r;
  if (opt.assume) for (const k of Object.keys(opt.assume)) have[k] = { ...(have[k] || {}), ...opt.assume[k] };   // read-only check: pretend these readings are saved
  const diag: Record<string, any> = {};
  const price: Record<string, { px: number | null; pct: number | null }> = {};   // taken from the same chart answer as the volume
  const out: Record<string, any> = {}, zero: any[] = [], unknown: string[] = [], touched: string[] = [];
  // Only a call made while ITS session is running counts for the feed monitor: a missing pre-market number asked for during the regular session is a catch-up and says nothing about whether the feed works now.
  const gates = await loadGates(supa, syms, !!opt.dry, volumeSources(supa));
  const ask = async (s: string, type: 'pre' | 'post', live: boolean): Promise<Ext> => {
    let last: Ext = { v: null, st: 'skip', ms: 0, why: 'no source' };
    for (const g of gates) {
      if (stat.paused) return { v: null, st: 'skip', ms: 0, why: 'paused' };   // this run already saw the source refuse us: stop knocking
      if (g.testing && g.testDone) await within(g.testDone, 30_000, undefined);   // a test call is out: wait for its answer, then go on by the rules (up again, or still backing off)
      const why = gateCheck(g, s, type);
      if (why) { last = { v: null, st: 'skip', ms: 0, why }; continue; }   // not asked: says nothing about the source, so the feed monitor does not hear of it
      const x = await gateCall(g, s, type, stat);
      if (x.st === 'skip') { last = x; continue; }
      if (x.st === 'ok') { stat.callOk++; stat.src[g.src.name] = (stat.src[g.src.name] || 0) + 1; } else stat.callFail++;
      if (live) {   // only a call made while ITS session is running counts for the feed monitor (a catch-up in another session says nothing about the feed now)
        stat.sess = type; stat.ms.push(x.ms);
        if (x.st === 'ok') stat.ok++; else { stat.fail++; stat.why[x.why || 'failed'] = (stat.why[x.why || 'failed'] || 0) + 1; }
      }
      if (x.st === 'ok') return x;
      last = x;
    }
    return last;
  };
  let i = 0;
  await Promise.all(Array.from({ length: parallel }, async () => { while (i < syms.length && Date.now() < stopAt) { const s = syms[i++];
    try {
      const span = opt.day ? `period1=${Math.floor(Date.parse(opt.day + 'T08:00:00Z') / 1000)}&period2=${Math.floor(Date.parse(opt.day + 'T23:59:00Z') / 1000) + 3600}` : 'range=1d';   // a past day, for the read-only check only
      const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s.replace('.', '-'))}?${span}&interval=1m&includePrePost=true`,
        { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
      const res = (await r.json())?.chart?.result?.[0];
      const tp = res?.meta?.currentTradingPeriod, ts: number[] = res?.timestamp || [], vol: number[] = res?.indicators?.quote?.[0]?.volume || [];
      if (!tp) { unknown.push(s); continue; }   // Yahoo gave nothing usable: unknown, not zero
      const day = new Date(tp.regular.start * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const closes: (number | null)[] = res?.indicators?.quote?.[0]?.close || [];
      let lastPx: number | null = null;
      if (day === today) for (let k = closes.length - 1; k >= 0; k--) if (Number(closes[k]) > 0) { lastPx = Number(closes[k]); break; }
      const prevClose = Number(res.meta.previousClose ?? res.meta.chartPreviousClose ?? prev[s]?.close) || 0;
      price[s] = { px: lastPx, pct: lastPx && prevClose > 0 ? Math.round((lastPx / prevClose - 1) * 10000) / 100 : null };
      const v = { pre: 0, reg: 0, post: 0 };
      let barsReg = 0, barsPost = 0, firstBar: number | null = null;
      if (day === today) for (let k = 0; k < ts.length; k++) {
        const t = ts[k], x = vol[k] || 0;
        if (t >= tp.pre.start && t < tp.pre.end) v.pre += x;
        else if (t >= tp.regular.start && t < tp.regular.end) { barsReg += x; if (firstBar === null && x > 0) firstBar = x; }
        else if (t >= tp.post.start && t < tp.post.end) barsPost += x;   // never counted as after-hours: see below
      }
      const barsPre = v.pre;
      const nowS = opt.day ? tp.post.end + 60 : Date.now() / 1000, cur = nowS < tp.regular.start ? 'pre' : nowS < tp.regular.end ? 'reg' : 'post';
      const meta = day === today && nowS >= tp.regular.start ? Number(res.meta.regularMarketVolume) || 0 : 0;
      // After-hours volume comes ONLY from Nasdaq. Yahoo's bars after 4:00 PM are not after-hours trading: 12/17 one bar at 16:02 carried the whole regular-session count (MRK 14,193,989; OPTU 47,211,229) and was stored as after-hours.
      // A SAVED after-hours number is trusted only if it is larger than what Yahoo's post-4PM bars add up to: a number the bars could have produced is the bug's number (the bars only ever grow), so it is dropped, never carried forward by max().
      // Yahoo can later drop that big bar from its data (EQT, TTI 12/17: saved 10.59M / 9.22M, bars now ~0), so a saved number that is almost the whole day total (90%+) is dropped too; Nasdaq is asked again for the real one.
      const savedPost = Number(have[s]?.post_vol) || 0, postTrusted = have[s]?.post_vol != null && savedPost > barsPost && !(meta > 0 && savedPost >= 0.9 * meta);
      let curUnknown = false, preKnown = have[s]?.pre_vol != null, postKnown = nowS < tp.post.start || postTrusted;
      // the Nasdaq numbers already saved are never lost: pre-market only grows until the open, after-hours only grows after the close, and neither changes after that
      const oldPre = Number(have[s]?.pre_vol) || 0, oldPost = postTrusted ? savedPost : 0;
      v.pre = Math.max(v.pre, oldPre); v.post = oldPost;
      let extAt: string | null = have[s]?.ext_at ?? null;   // when the source last answered for the session that is running: an old number carried forward is not a fresh one
      // the pre-market total is final once the regular session has started, and the after-hours total once it has ended: with a reading in hand there is nothing new to ask
      const preFinal = nowS >= tp.regular.start && have[s]?.pre_vol != null, postFinal = nowS >= tp.post.end && postTrusted;
      if (day === today && nowS >= tp.pre.start && !preFinal) {
        const x = await ask(s, 'pre', cur === 'pre');
        if (x.st === 'ok') { if (cur === 'pre') extAt = new Date().toISOString(); preKnown = true; if ((x.v as number) > v.pre) v.pre = x.v as number; }
        else if (cur === 'pre') curUnknown = true;
      }
      if (day === today && nowS >= tp.post.start && !postFinal) {
        const x = await ask(s, 'post', cur === 'post');
        if (x.st === 'ok') { if (cur === 'post') extAt = new Date().toISOString(); postKnown = true; if ((x.v as number) > v.post) v.post = x.v as number; }
        else if (cur === 'post') curUnknown = true;
      }
      const c = combineVolume({ pre: v.pre, post: v.post, barsReg, meta, nowS, tp });
      v.reg = c.reg; const total = c.total;
      if (opt.dry && opt.showBars) diag[s + ':bars'] = { meta_total: meta, pre_window: [tp.pre.start, tp.pre.end], reg_end: tp.regular.end, post_window: [tp.post.start, tp.post.end],
        bars_et: ts.map((t, k) => ({ t, v: vol[k] || 0 })).filter(b => b.t >= tp.regular.end - 150 && b.t < tp.regular.end + 660).map(b => ({ et: new Date(b.t * 1000).toLocaleTimeString('en-GB', { timeZone: 'America/New_York' }), v: b.v })) };   // read-only: Yahoo's own bars around 4:00 PM
      if (opt.dry) diag[s] = { day, pre_saved_or_nasdaq: Math.round(v.pre), first_regular_bar: firstBar, regular_bars: barsReg, post_bars_ignored: barsPost, pre_bars_yahoo: Math.round(barsPre), yahoo_total: meta, used: c.source, pre_included_in_yahoo: c.preIncluded, after_hours_in_yahoo_total: c.postInMeta, pre_vol: Math.round(c.pre), reg_vol: Math.round(c.reg), post_vol: Math.round(c.post), today_vol: Math.round(c.total) };
      if (curUnknown && !(Number(have[s]?.today_vol) > 0)) { unknown.push(s); continue; }   // the session that is running right now has no answer: UNKNOWN
      const p = prev[s];
      const row = { symbol: s, d: today, pre_vol: preKnown ? Math.round(v.pre) : null, reg_vol: Math.round(v.reg), post_vol: postKnown ? Math.round(v.post) : null, today_vol: Math.round(total),
        prev_vol: p?.volume ?? null, prev_date: p?.trading_date ?? null, updated_at: new Date().toISOString(), ...price[s], ext_at: extAt };
      if (total > 0) out[s] = row;
      else if (day === today) { if (Number(have[s]?.today_vol) > 0) touched.push(s); else zero.push(row); }   // every source answered and nothing traded: a real zero (kept out of the alert numbers, as before); an earlier reading is never lowered
    } catch (_) { unknown.push(s); } } }));
  stat.unknown += unknown.length;
  if (!opt.dry) await saveGates(supa, gates);
  if (opt.dry) return diag;   // the read-only check saves nothing
  const rows = [...Object.values(out), ...zero];
  // no answer: an UNKNOWN reading (NULL), so the next run moves on to other movers, and nothing downstream mistakes it for 0.
  // A stock that already has a real reading today only gets marked as tried now (its numbers stay).
  const mark = unknown.filter(s => !(Number(have[s]?.today_vol) > 0));
  for (const s of mark) rows.push({ symbol: s, d: today, pre_vol: null, reg_vol: null, post_vol: null, today_vol: null, prev_vol: prev[s]?.volume ?? null, prev_date: prev[s]?.trading_date ?? null, updated_at: new Date().toISOString(), px: price[s]?.px ?? null, pct: price[s]?.pct ?? null, ext_at: have[s]?.ext_at ?? null });
  const keep = [...unknown.filter(s => Number(have[s]?.today_vol) > 0), ...touched];
  if (rows.length) {
    const { error } = await supa.from('vol_accum').upsert(rows, { onConflict: 'symbol' });
    // before migration 20261248 the px / pct / ext_at columns do not exist: the volume is still saved
    if (error) await supa.from('vol_accum').upsert(rows.map(({ px: _p, pct: _c, ext_at: _e, ...rest }: any) => rest), { onConflict: 'symbol' });
  }
  if (keep.length) await supa.from('vol_accum').update({ updated_at: new Date().toISOString() }).in('symbol', keep).eq('d', today);
  return out;
}
const volLine = (a: any) => !a || !a.prev_vol ? '' :
  `\n📊 Volume today ${fvol(a.today_vol)}${a.pre_vol && a.today_vol !== a.pre_vol ? ` (pre-market ${fvol(a.pre_vol)})` : a.pre_vol ? ' pre-market' : ''}${a.post_vol ? ` (after-hours ${fvol(a.post_vol)})` : ''} = ${Math.round(a.today_vol / a.prev_vol * 100)}% of yesterday's ${fvol(a.prev_vol)}`;

// The volume-feed monitor: every measuring pass reports how many Nasdaq calls worked. vol_feed_note() keeps the state and answers 'down' (the feed has just
// failed for good: tell Joachim ONCE) or 'up' (it is back: tell him ONCE) or null. A pass with fewer than 3 calls says nothing.
async function feedReport(supa: any, stat: VolStat) {
  try {
    const sorted = [...stat.ms].sort((a, b) => a - b), median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    const why = Object.entries(stat.why).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const { data: verdict, error } = await supa.rpc('vol_feed_note', { p_ok: stat.ok, p_fail: stat.fail, p_why: why, p_ms: median, p_source: Object.entries(stat.src).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null });
    if (error) { console.error('[feed]', error.message); return; }
    if (verdict !== 'down' && verdict !== 'up') return;
    const et = etParts(), hhmm = `${String(Math.floor(et.mins / 60)).padStart(2, '0')}:${String(et.mins % 60).padStart(2, '0')} ET`;
    // only a pass that measured in the pre-market or after-hours session can be "down" (Yahoo's own session times, so it holds across daylight saving). In the regular session Yahoo carries the volume: nothing to report.
    const what = stat.sess === 'pre' ? 'pre-market' : stat.sess === 'post' ? 'after-hours' : '';
    if (!what) return;
    const text = verdict === 'down'
      ? `⚠️ Volume feed is down (${hhmm}). Neither Schwab nor Nasdaq ${what} volume is answering${why ? ` (${why})` : ''}. The Live scan shows "volume n/a" for movers until it is back. Prices, alerts and alarms are not affected.`
      : `✅ Volume feed is back (${hhmm}). ${what[0].toUpperCase() + what.slice(1)} volume is being measured again.`;
    await supa.from('telegram_outbox').insert({ text: await addTier(supa, text) }); await flush();   // no ticker in it, so addTier adds nothing
  } catch (e) { console.error('[feed]', String(e).slice(0, 120)); }
}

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

// Breakout setup helpers. Yahoo 15-minute regular-session bars for ONE stock with an active setup (a handful of stocks, and only in the first minutes of each quarter hour).
const etClock = (sec: number) => new Date(sec * 1000).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
async function breakoutBars(sym: string): Promise<Bar[]> {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.replace('.', '-'))}?range=5d&interval=15m`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
  const res = (await r.json())?.chart?.result?.[0], ts: number[] = res?.timestamp || [], vol: number[] = res?.indicators?.quote?.[0]?.volume || [];
  return ts.map((t, k) => ({ t, v: Number(vol[k]) })).filter(b => Number.isFinite(b.v));
}

// Pullback watch: today's one-minute prices so far (pre-market included), read ONCE per stock on the day it is first 20% up. The database keeps them.
async function dayPrices(sym: string): Promise<{ t: number; px: number }[]> {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.replace('.', '-'))}?range=1d&interval=1m&includePrePost=true`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(6_000) });
  const res = (await r.json())?.chart?.result?.[0], ts: number[] = res?.timestamp || [], close: (number | null)[] = res?.indicators?.quote?.[0]?.close || [];
  return ts.map((t, k) => ({ t, px: Number(close[k]) })).filter(b => b.px > 0);
}
const SEEDS_PER_RUN = 8;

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

// "volume n/a" alerts share ONE limit with check_spike_alerts: 3 a day per stock, at least 30 minutes apart (database function volna_claim).
// If the function is not there yet (migration not run) or fails, nothing is sent: it fails closed, so the old behaviour (no alert) stays.
async function volnaClaim(supa: any, symbol: string): Promise<boolean> {
  try { const { data, error } = await supa.rpc('volna_claim', { p_symbol: symbol, p_src: 'fast' }); return !error && data === true; } catch (_) { return false; }
}

// SEC EDGAR, read politely: the app says who it is, one request at a time, 200 ms apart (the SEC allows 10 a second).
const SEC_UA = 'StockPulse Pro research admin@evolutionx4u.com';
async function secGet(url: string, json: boolean): Promise<any | null> {
  try { const r = await fetch(url, { headers: { 'User-Agent': SEC_UA, 'Accept': json ? 'application/json' : 'text/html' }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null; return json ? await r.json() : (await r.text()).slice(0, 400_000); } catch (_) { return null; }
}
let cikCache: { at: number; map: Record<string, number> } | null = null;
async function cikMap(): Promise<Record<string, number> | null> {
  if (cikCache && Date.now() - cikCache.at < 6 * 3600_000) return cikCache.map;
  const j = await secGet('https://www.sec.gov/files/company_tickers.json', true); if (!j) return null;
  const map: Record<string, number> = {}; for (const k of Object.keys(j)) map[String(j[k].ticker).toUpperCase()] = Number(j[k].cik_str);
  cikCache = { at: Date.now(), map }; return map;
}
async function edgarFlag(supa: any, sym: string, today: string) {
  const map = await cikMap();
  const f = await checkSymbol(map ? (map[sym] ?? null) : null, today, { getJson: (u) => secGet(u, true), getText: (u) => secGet(u, false), pause: () => new Promise(r => setTimeout(r, 200)) });
  await supa.rpc('breakout_flag_save', { p_symbol: sym, p_state: f.state, p_kind: f.kind ?? null, p_event: f.event_date ?? null, p_shares: f.shares ?? null, p_px: f.px ?? null, p_form: f.form ?? null, p_source: f.source ?? null });
  return f;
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

    if (body.mode === 'measure_dry') {   // read-only: the real volume maths on live Yahoo data, saving nothing. assume = readings to pretend are saved ({SYM: {pre_vol, post_vol}}); day = a past ET date
      const syms = (Array.isArray(body.symbols) ? body.symbols : []).map((x: any) => String(x).toUpperCase()).filter((x: string) => /^[A-Z][A-Z.\-]{0,6}$/.test(x)).slice(0, 40);
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || '')) ? String(body.day) : undefined;
      return Response.json(await volAccum(supa, syms, 40, 4, { dry: true, showBars: body.show_bars === true, assume: body.assume && typeof body.assume === 'object' ? body.assume : undefined, day }));
    }

    if (body.mode === 'probe') {   // read-only: what every volume source says from THIS server (status, time, number) — nothing is saved
      const sym = String(body.symbol || 'AAPL').toUpperCase().replace(/[^A-Z.\-]/g, '').slice(0, 7) || 'AAPL';
      const timed = async (f: () => Promise<any>) => { const t0 = Date.now(); try { return { ...(await f()), ms: Date.now() - t0 }; } catch (e) { return { error: (e as any)?.name === 'TimeoutError' ? 'timeout' : 'no connection', ms: Date.now() - t0 }; } };
      const waitMs = Math.min(Math.max(Number(body.timeout_ms) || NASDAQ_TIMEOUT_MS, 1000), 25_000);   // the probe may wait longer than a real run does, to learn how slow Nasdaq really is
      const [nasPre, nasPost, yahoo, ys] = await Promise.all([
        timed(async () => { if (body.nasdaq !== true) return { ok: false, volume: null, why: 'not asked (probe asks Nasdaq only with nasdaq:true)' }; const x = await nasdaqExt(sym, 'pre', waitMs); return { ok: x.st === 'ok', volume: x.v, why: x.why }; }),
        timed(async () => { if (body.nasdaq !== true) return { ok: false, volume: null, why: 'not asked (probe asks Nasdaq only with nasdaq:true)' }; const x = await nasdaqExt(sym, 'post', waitMs); return { ok: x.st === 'ok', volume: x.v, why: x.why }; }),
        timed(async () => { const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.replace('.', '-'))}?range=1d&interval=1m&includePrePost=true`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
          const res = (await r.json().catch(() => null))?.chart?.result?.[0]; const tp = res?.meta?.currentTradingPeriod, ts: number[] = res?.timestamp || [], vol: number[] = res?.indicators?.quote?.[0]?.volume || [];
          let pre = 0, bars = 0; if (tp) ts.forEach((t, k) => { if (t >= tp.pre.start && t < tp.pre.end) { bars++; pre += vol[k] || 0; } });
          return { status: r.status, bars_in_premarket: bars, premarket_volume: pre, regular_volume: res?.meta?.regularMarketVolume ?? null }; }),
        timed(async () => { const y = await yahooSession(); return { session: !!y }; })]);
      // STEP 326: what Schwab says (read-only; only when asked with schwab:true — one request answers both sessions)
      let schwab: any = { asked: false };
      if (body.schwab === true) { const src = schwabVolumeSource(supa); const pre = await src.ext(sym, 'pre'), post = await src.ext(sym, 'post'); schwab = { asked: true, pre: { st: pre.st, volume: pre.v, why: pre.why }, post: { st: post.st, volume: post.v, why: post.why } }; }
      return Response.json({ symbol: sym, schwab, nasdaq_pre: nasPre, nasdaq_post: nasPost, yahoo_chart: yahoo, yahoo_session: ys });
    }

    if (body.mode === 'breakout_flags') {   // 8:01 PM ET: the red flag (share sale / offering / reverse split in 30 days) from SEC EDGAR for tonight's breakout candidates. Reads only; saves through breakout_flag_save.
      const work = async () => {
        const { data: cand, error: cErr } = await supa.rpc('breakout_candidates');
        if (cErr) throw new Error(cErr.message);
        const syms: string[] = [...new Set((cand || []).map((r: any) => String(r.symbol)))].slice(0, 40);
        if (!syms.length) return { asked: 0 };
        const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
        let flagged = 0, none = 0, notChecked = 0;
        for (const sym of syms) {
          const f = await edgarFlag(supa, sym, today);
          if (f.state === 'flag') flagged++; else if (f.state === 'none') none++; else notChecked++;
        }
        return { asked: syms.length, flagged, none, not_checked: notChecked };
      };
      if (hasBackground()) { background(work().catch(e => console.error('[breakout_flags]', String(e).slice(0, 160)))); return Response.json({ accepted: true }); }
      return Response.json(await work());
    }

    if (body.mode === 'movers') {   // STEP 94: today's volume for the biggest movers (up / down 5%+, $0.025–$100; the 10%+ ones are re-measured every run) — feeds the 🌅 Live scan
      // STEP 283: the work runs in the background and the answer goes out at once, so a slow source can never hold the cron queue (prices and alarms share it)
      const work = async () => {
        const { data: mv, error: mvErr } = await supa.rpc('vol_movers_list', { p_n: MOVERS_PER_RUN });
        if (mvErr) throw new Error(mvErr.message);
        const ms = (mv || []).map((r: any) => r.symbol), stat = newStat();
        const got = ms.length ? await volAccum(supa, ms, MOVERS_PER_RUN, MOVERS_PARALLEL, { budgetMs: MOVERS_BUDGET_MS, stat }) : {};
        await feedReport(supa, stat);
        return { asked: ms.length, measured: Object.keys(got).length, unknown: stat.unknown, nasdaq_ok: stat.ok, nasdaq_failed: stat.fail };
      };
      if (hasBackground()) { background(work().catch(e => console.error('[movers]', String(e).slice(0, 160)))); return Response.json({ accepted: true }); }
      return Response.json(await work());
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
        return re.length ? Object.keys(await volAccum(supa, re, 60, 20, { budgetMs: 40_000 })).length : 0;
      } catch (_) { return 0; }
    })();
    const syms = (watch || []).map((r: any) => r.symbol).filter((s: string) => !muted.has(s));
    if (!syms.length) { background(refreshP); return Response.json({ cmds, on_list: 0, vol_refresh: 'background' }); }

    const ys = await yahooSession();
    if (!ys) { background(refreshP); throw new Error('Yahoo session failed'); }
    const fields = 'symbol,regularMarketPrice,regularMarketChangePercent,regularMarketPreviousClose,regularMarketVolume,marketState,preMarketPrice,preMarketChangePercent,postMarketPrice,postMarketChangePercent';
    const now = new Date(), nowIso = now.toISOString();
    const q: Record<string, { px: number; pct: number | null; vol: number; sess: string; sk: string; pc: number }> = {};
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
            sess: pre ? ' pre-market' : post ? ' after-hours' : '', sk: pre ? 'pre' : post ? 'post' : (st === 'REGULAR' ? 'reg' : ''),
            pc: Number(st === 'PRE' ? x.regularMarketPrice : x.regularMarketPreviousClose) || 0 };   // yesterday's close: before the open Yahoo's "regular price" is it
        }
      } catch (_) { /**/ }
    }));

    const got = Object.keys(q);
    const since = new Date(now.getTime() - 10 * 60_000).toISOString();   // 10 minutes: also tells a first sighting (STEP 302); at() below only looks at the last 5
    const [{ data: ticks }, { data: recent }, { data: sessRows, error: sessErr }] = await Promise.all([
      supa.from('fast_ticks').select('symbol,at,px').in('symbol', got).gte('at', since).limit(20000),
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

    // STEP 302 FIRST SIGHTING: a stock whose first price this session (or first in 10 minutes) is already 15%+ from its reference (Yahoo's change for this session:
    // after hours vs today's close, pre-market and regular vs the previous close). Nothing for a stock that already alerted today (an all-day runner).
    const firstSeen = new Set<string>(), lastKnown: Record<string, number> = {};
    {
      const cands = got.filter(s => {
        const { px, pct, sk } = q[s];
        if (!sk || pct == null || !isFinite(pct) || Math.abs(pct) < FIRST_MOVE || px < MIN_PRICE) return false;
        const firstOfSession = !sessErr && !!sessRows && !sessMap[`${s}:${sk}`];
        return !(hist[s] || []).length || firstOfSession;
      });
      if (cands.length) {
        try {
          const dayStart = new Date(Date.parse(et.date + 'T04:00:00Z')).toISOString();   // midnight New York at the earliest; nothing alerts in the hours between
          const [{ data: fa }, { data: ra }, { data: vx }] = await Promise.all([
            supa.from('fast_alerts').select('symbol').in('symbol', cands).gte('at', dayStart),
            supa.from('runner_alerts').select('symbol').eq('d', et.date).in('symbol', cands),
            supa.from('vol_accum').select('symbol,px').eq('d', et.date).in('symbol', cands)]);
          const done = new Set([...(fa || []), ...(ra || [])].map((r: any) => r.symbol));
          for (const r of vx || []) if (Number(r.px) > 0) lastKnown[r.symbol] = Number(r.px);
          for (const s of cands) {
            const h = (hist[s] || []).slice().sort((a, b) => b.t - a.t)[0];
            if (h) lastKnown[s] = h.px;
            if (!done.has(s)) firstSeen.add(s);
          }
        } catch (e) { console.error('[first sighting]', String(e).slice(0, 120)); }   // without the lookups nothing is sent; the other rules go on
      }
    }

    const msgs: string[] = [], alerts: any[] = [], keep: string[] = [], sessUp: any[] = [], pxRows: any[] = [];
    for (const s of got) {
      const { px, pct, vol, sess, sk } = q[s];
      const p1 = at(s, 1), p5 = at(s, 5);
      if (p5 && ((px < 10 && Math.abs(px - p5) > 0.05) || (px >= 10 && Math.abs(px / p5 - 1) >= 0.01))) keep.push(s);   // still moving → stays on the list
      // session high / low (kept even when the junk filter skips the alert)
      const key = `${s}:${sk}`, ss = sk && !sessErr && sessRows ? (sessMap[key] || { symbol: s, d: et.date, sess: sk, hi: px, lo: px, hi_sent: null, lo_sent: null }) : null;
      const newHi = ss && px > Number(ss.hi), newLo = ss && px < Number(ss.lo);
      if (ss) { ss.hi = Math.max(Number(ss.hi), px); ss.lo = Math.min(Number(ss.lo), px); ss.updated_at = nowIso; sessUp.push(ss); }
      // price memory for the same-day pattern: one price a minute, only stocks up 20%+ today (no extra calls: this is the price we already have)
      if (pct != null && isFinite(pct) && pct >= 20) pxRows.push({ symbol: s, d: et.date, at: nowIso.slice(0, 17) + '00.000Z', px, day_low: ss ? Number(ss.lo) : null, prev_close: q[s].pc || null });
      const extSess = sk === 'pre' || sk === 'post';
      if (px < MIN_PRICE || (!extSess && px * vol < MIN_DOLLARS)) continue;   // extended hours: checked below with today's volume
      const tail = `${pct != null && isFinite(pct) ? ` · ${pct >= 0 ? '+' : ''}${Math.round(pct)}% ${sk === 'post' ? 'vs close' : 'today'}` : ''}${sess}\nSTOP ${s} to mute`;
      const j1 = p1 ? px / p1 - 1 : 0, j5 = p5 ? px / p5 - 1 : 0, [u1, u5] = UP(px);
      let sent = false;
      const oneMinuteRule = j1 >= u1 || j5 >= u5 || j1 <= -DOWN[0] || j5 <= -DOWN[1];   // a stock already moving against its last minutes keeps the 🚀 / 🔻 below, exactly as before
      if (firstSeen.has(s) && pct != null && !oneMinuteRule) {   // STEP 302: first sighting, up or down; same 15-minute / 5% rule as the 🚀 / 🔻 below
        const up = pct > 0, last = lastKnown[s];
        const regOk = sk !== 'reg' || last == null || (up ? px >= last * (1 + FIRST_REG_STEP / 100) : px <= last * (1 - FIRST_REG_STEP / 100));
        const repeatOk = up ? !(lastUp[s] && px < lastUp[s] * 1.05) : !(lastDn[s] && px > lastDn[s] * 0.95);
        if (regOk && repeatOk) {
          const ref = px / (1 + pct / 100), where = sk === 'post' ? ' after hours' : sk === 'pre' ? ' pre-market' : ' today';
          msgs.push(`${up ? '🚀' : '🔻'} ${s} ${up ? '+' : ''}${Math.round(pct)}%${where} · ${money(px)} (${sk === 'post' ? 'close' : 'prev close'} ${money(ref)}) · just showed up\nSTOP ${s} to mute`);
          alerts.push({ symbol: s, px, kind: up ? 'first' : 'dnfirst', move_pct: Math.round(pct * 10) / 10 }); sent = true;
          if (ss) { if (up) ss.hi_sent = px; else ss.lo_sent = px; }   // the 📈 / 📉 right after does not tell the same news again (next one only after 5% more)
        }
      }
      if (!sent && (j1 >= u1 || j5 >= u5) && !(lastUp[s] && px < lastUp[s] * 1.05)) {   // up: not re-sent within 15 min unless 5% above the last alert
        const in1 = j1 >= u1, mv = in1 ? j1 : j5, from = in1 ? p1! : p5!;
        msgs.push(`🚀 ${s} +${Math.round(mv * 100)}% in ${in1 ? '1 min' : '5 min'} · ${money(px)} (from ${money(from)})${tail}`);
        alerts.push({ symbol: s, px, kind: in1 ? '1m' : '5m', move_pct: Math.round(mv * 1000) / 10 }); sent = true;
      }
      if (!sent && (j1 <= -DOWN[0] || j5 <= -DOWN[1]) && !(lastDn[s] && px > lastDn[s] * 0.95)) {   // down: not re-sent within 15 min unless 5% below the last alert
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
    if (pxRows.length) { try {
      const { error } = await supa.from('intraday_px').upsert(pxRows, { onConflict: 'symbol,at' });
      if (error) await supa.from('intraday_px').upsert(pxRows.map(({ prev_close: _p, ...rest }) => rest), { onConflict: 'symbol,at' });   // before migration 20261248
    } catch (e) { console.error('[intraday_px]', String(e).slice(0, 120)); } }   // before the migration: the table is missing, nothing happens

    await supa.from('fast_ticks').insert(got.map(s => ({ symbol: s, at: nowIso, px: q[s].px, pct: isFinite(Number(q[s].pct)) ? q[s].pct : null, vol: q[s].vol > 0 ? q[s].vol : null })));   // vol = Yahoo's cumulative regular-session volume (alarm type 3 / 4)
    await supa.from('fast_ticks').delete().lt('at', new Date(now.getTime() - 20 * 60_000).toISOString());
    // STEP 249 alarm center: the ticks are in, so every active alarm rule is evaluated now (the rules live in one database function); a failure here never stops the scan
    try {
      const { data: queued, error: alarmErr } = await supa.rpc('alarm_eval');
      if (alarmErr) console.error('[alarm_eval]', alarmErr.message);
      else if (Number(queued) > 0) await flush();
    } catch (e) { console.error('[alarm_eval]', String(e).slice(0, 120)); }
    if (keep.length) await supa.from('fast_watch').update({ last_move_at: nowIso }).in('symbol', keep);
    let va: Record<string, any> = {}, naFlags: boolean[] = [];
    if (alerts.length) {
      va = await within(volAccum(supa, alerts.map(a => a.symbol), 60, 6, { budgetMs: 4_000 }), 5_000, {});   // an alert waits at most ~5 s for a fresh volume
      // no fresh one in time (Nasdaq takes ~10 s): the movers run's stored reading for today is used; none at all → yesterday's rule below
      const miss = [...new Set(alerts.map(a => a.symbol))].filter(x => !va[x]);
      if (miss.length) { const { data: stored } = await supa.from('vol_accum').select('*').in('symbol', miss).eq('d', et.date); for (const r of stored || []) if (Number(r.today_vol) > 0) va[r.symbol] = r; }
      // extended hours: >= $1M traded today (Nasdaq pre-market / after-hours volume).
      // Today's volume UNKNOWN (no reading, or empty): yesterday's volume is never used (TKLF 12/18: $1.45 -> $3.08, yesterday 4,811 shares, nothing was sent).
      // Then the session move decides (+20% / -20% or more, price $0.30+), the message says "volume n/a", and a shared limit applies (3 a day per stock, 30 min apart; volna_claim).
      const naIdx: number[] = [];
      let keepIdx = alerts.map((a, k) => k).filter(k => { const a = alerts[k], s = a.symbol, x = q[s];
        if (!(x.sk === 'pre' || x.sk === 'post')) return true;
        const v = va[s];
        if (v && Number(v.today_vol) > 0) return a.px * Number(v.today_vol) >= MIN_DOLLARS;
        const firstHit = a.kind === 'first' || a.kind === 'dnfirst';   // STEP 302: a first sighting is 15%+, below the 20% of the other rules; the $0.30 floor stays
        if ((firstHit || Math.abs(Number(x.pct)) >= NA_MOVE) && a.px >= NA_MIN_PRICE) { naIdx.push(k); return true; }
        return false; });
      const allowed = new Set<number>();
      for (const k of naIdx) if (await volnaClaim(supa, alerts[k].symbol)) allowed.add(k);   // one at a time: two alerts for one stock in the same minute count twice
      keepIdx = keepIdx.filter(k => !naIdx.includes(k) || allowed.has(k));
      const A = keepIdx.map(k => alerts[k]), M = keepIdx.map(k => msgs[k]);
      naFlags = keepIdx.map(k => naIdx.includes(k));
      alerts.length = 0; alerts.push(...A); msgs.length = 0; msgs.push(...M);
    }
    if (alerts.length) await supa.from('fast_alerts').insert(alerts);
    // STEP 302: the computer voice for a first sighting (same table the alarm center reads; written for the owner only). A failure here never stops the scan.
    try {
      const firsts = alerts.map((a, k) => ({ a, m: msgs[k] })).filter(({ a }) => a.kind === 'first' || a.kind === 'dnfirst');
      if (firsts.length) {
        const { data: owner } = await supa.rpc('sp_owner');
        if (owner) await supa.from('alarm_events').insert(firsts.map(({ a, m }) => {
          const up = a.kind === 'first', where = q[a.symbol].sk === 'post' ? ' after hours' : q[a.symbol].sk === 'pre' ? ' pre market' : ' today';
          return { user_id: owner, symbol: a.symbol, text: m.split('\n')[0], px: a.px, to_computer: true,
            say: `${a.symbol} ${up ? 'up' : 'down'} ${Math.abs(Math.round(a.move_pct))} percent${where}, ${+(a.px < 1 ? a.px.toFixed(4) : a.px.toFixed(2))} dollars, just showed up` };
        }));
      }
    } catch (e) { console.error('[first sighting voice]', String(e).slice(0, 120)); }
    // STEP 306: a LARGE CAP's fast move (🚀 / 🔻, 1-minute or 5-minute rule) is spoken too. "Large cap" = the Scan window's Large caps tab: the database size rule
    // sp_size_tier(symbol) is 'large' or 'both'. One row per alert, so the Telegram no-repeat rule (15 minutes / 5%) applies to the voice as well. Owner only.
    // The row carries kind 'large_spike' (migration 20261254); before that migration the insert fails, is logged, and nothing else is affected.
    try {
      const spikes = alerts.map((a, k) => ({ a, m: msgs[k] })).filter(({ a }) => ['1m', '5m', 'dn1m', 'dn5m'].includes(a.kind));
      if (spikes.length) {
        const { data: owner } = await supa.rpc('sp_owner');
        if (owner) {
          const large: Record<string, boolean> = {};
          await Promise.all([...new Set(spikes.map(({ a }) => a.symbol as string))].map(async sym => {
            const { data: tier } = await supa.rpc('sp_size_tier', { p_symbol: sym });
            large[sym] = tier === 'large' || tier === 'both';
          }));
          const rows = spikes.filter(({ a }) => large[a.symbol]).map(({ a, m }) => {
            const up = a.kind === '1m' || a.kind === '5m', per = a.kind.endsWith('1m') ? 'one minute' : 'five minutes';
            return { user_id: owner, symbol: a.symbol, text: m.split('\n')[0], px: a.px, to_computer: true, kind: 'large_spike',
              say: `${a.symbol} ${up ? 'spiking up' : 'dropping'} ${Math.abs(Math.round(a.move_pct))} percent in ${per}, ${+(a.px < 1 ? a.px.toFixed(4) : a.px.toFixed(2))} dollars.` };
          });
          if (rows.length) { const { error } = await supa.from('alarm_events').insert(rows); if (error) console.error('[large spike voice]', String(error.message).slice(0, 120)); }
        }
      }
    } catch (e) { console.error('[large spike voice]', String(e).slice(0, 120)); }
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
      const texts = msgs.map((m, k) => { const a = alerts[k], v = naFlags[k] ? '\n📊 Volume n/a' : volLine(va[a.symbol]);
        const t = v ? m.replace(/\nSTOP /, v + '\nSTOP ') : m;
        return runners.has(a.symbol) && (a.kind === '1m' || a.kind === '5m' || a.kind === 'hi') ? (bar[a.symbol] ? bar[a.symbol] + '\n' : '') + (big.has(a.symbol) ? '🔥🔥 RUNNER ' : '🔥 RUNNER ') + t : t; });
      await supa.from('telegram_outbox').insert(await Promise.all(texts.map(async text => ({ text: await addTier(supa, text) })))); await flush();
    }
    // BREAKOUT SETUP (B volume up / C get ready / D breakout): the active setups are on fast_watch, so their quotes are in q. A failure here never stops the scan.
    try {
      const { data: setups, error: bsErr } = await supa.rpc('breakout_live');
      if (bsErr) console.error('[breakout]', bsErr.message);
      else if ((setups || []).some((s: any) => q[s.symbol])) {
        const quotes = Object.fromEntries(Object.entries(q).map(([k, v]) => [k, { px: v.px, vol: v.vol, sk: v.sk }]));
        const texts = await breakoutPass((setups || []).map((s: any) => ({ ...s, top: Number(s.top), base_low: Number(s.base_low), boxes: s.boxes == null ? null : Number(s.boxes), flag: s.flag === true })), quotes, {
          claim: async (id, kind, px) => { const { data } = await supa.rpc('breakout_claim', { p_id: id, p_kind: kind, p_px: px }); return data === true; },
          end: async (id) => { await supa.rpc('breakout_end', { p_id: id }); },
          bars: breakoutBars, etMins: et.mins, nowS: Math.floor(now.getTime() / 1000), isOpenBar: (t) => etClock(t) === '09:30' });
        if (texts.length) { await supa.from('telegram_outbox').insert(await Promise.all(texts.map(async text => ({ text: await addTier(supa, text) })))); await flush(); }
      }
    } catch (e) { console.error('[breakout]', String(e).slice(0, 160)); }
    // SAME-DAY PATTERN (jump, sideways, breakout): from the price memory of the stocks that are up 20%+. A failure here never stops the scan.
    try {
      const { data: ser, error: serErr } = await supa.rpc('intraday_series', { p_symbols: got });
      if (serErr) console.error('[intraday]', serErr.message);
      else if (Array.isArray(ser) && ser.length) {
        const series: Record<string, Pt[]> = {};
        for (const r of ser) series[r.symbol] = (r.pts || []).map((p: any) => ({ t: Number(p.t), hi: Number(p.hi), lo: Number(p.lo), low0: p.low0 == null ? undefined : Number(p.low0) }));
        const quotes = Object.fromEntries(Object.entries(q).map(([k, v]) => [k, { px: v.px, vol: v.vol, sk: v.sk }]));
        const texts = await intradayPass(series, quotes, {
          nowS: Math.floor(now.getTime() / 1000),
          claim: async (symbol, kind, px) => { const { data } = await supa.rpc('intraday_claim', { p_symbol: symbol, p_kind: kind, p_px: px }); return data === true; },
          boxes: async (symbol) => {
            let { data } = await supa.rpc('intraday_boxes', { p_symbol: symbol });
            if (data && data.flag_state === 'not checked') { await within(edgarFlag(supa, symbol, et.date), 12_000, null); ({ data } = await supa.rpc('intraday_boxes', { p_symbol: symbol })); }   // no fresh EDGAR check yet: a few calls now
            return data ? { boxes: data.boxes == null ? null : Number(data.boxes), float_shares: data.float_shares == null ? null : Number(data.float_shares), flag_state: data.flag_state, flag_text: data.flag_text } : null;
          } });
        if (texts.length) { await supa.from('telegram_outbox').insert(await Promise.all(texts.map(async text => ({ text: await addTier(supa, text) })))); await flush(); }
      }
    } catch (e) { console.error('[intraday]', String(e).slice(0, 160)); }
    // PULLBACK & HOLD WATCH + VOLUME SURGE: the rules live in the database (pb_eval, numbers in pb_settings). A failure here never stops the scan.
    try {
      const { data: tr, error: trErr } = await supa.rpc('pb_track', { p_quotes: got.filter(s => q[s].pc > 0).map(s => ({ s, px: q[s].px, pc: q[s].pc })) });
      if (trErr) console.error('[pullback]', trErr.message);
      else {
        const seed: string[] = (tr?.seed || []).slice(0, SEEDS_PER_RUN);
        await Promise.all(seed.map(async s => {
          try { const pts = await dayPrices(s); if (pts.length) await supa.rpc('pb_seed', { p_symbol: s, p_prev_close: q[s].pc, p_pts: pts }); }
          catch (e) { console.error('[pullback] seed', s, String(e).slice(0, 80)); }   // tried again next minute
        }));
        const inPattern = new Set(pxRows.map(r => r.symbol));
        const rows = [...new Set<string>([...(tr?.track || []), ...seed])].filter(s => q[s] && !inPattern.has(s))
          .map(s => ({ symbol: s, d: et.date, at: nowIso.slice(0, 17) + '00.000Z', px: q[s].px, prev_close: q[s].pc || null, same: false }));
        if (rows.length) await supa.from('intraday_px').upsert(rows, { onConflict: 'symbol,at' });
        const { data: pb, error: pbErr } = await supa.rpc('pb_eval');
        if (pbErr) console.error('[pullback]', pbErr.message);
        else {
          if (pb?.skipped > 0) console.log(`[pullback] ${pb.skipped} stocks not judged: extended-hours volume unknown`);
          if (pb?.messages?.length) { await supa.from('telegram_outbox').insert(await Promise.all(pb.messages.map(async (text: string) => ({ text: await addTier(supa, text) })))); await flush(); }
        }
      }
    } catch (e) { console.error('[pullback]', String(e).slice(0, 160)); }
    // the end-of-run volume refresh never holds the answer: it finishes in the background (without a background runner, e.g. in tests, it is awaited)
    if (hasBackground()) background(refreshP);
    const refreshed = hasBackground() ? 'background' : await refreshP;
    return Response.json({ cmds, on_list: syms.length, priced: got.length, sent: msgs.length, muted: muted.size, vol_refreshed: refreshed });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}, { admin: true }));
