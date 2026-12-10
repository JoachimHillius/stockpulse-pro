// outlook35 (STEP 169): the "next 3-5 days" meter for the 14 MAG 7+ stocks (Single Pattern pop-up) + the Telegram signal. rules.js holds the math.
//  mode "auto" (default, pg_cron): New York 9:45 AM and 3:45 PM on trading days → works out every stock's light, stores one row per stock/day in public.outlook35,
//    and sends ONE Telegram message per stock whose light changed to 🟢/🔴 since the last check (at most one per stock per day per direction).
//    STEP 178: a 🟢/🔴 message needs a stock-specific signal behind it; at 4:05 AM only HIGH conviction sends (colours: card only).
//    STEP 177: also 4:05 AM — a "premarket estimate" from price_live.ext_price. Colours: 🟢 🔵 🟡 🟠 🔴 (only 🟢/🔴 and HIGH send).
//  { "dry": true } (owner or service key only): computes everything, writes nothing, sends nothing, returns the result.
//  mode "backtest": the out-of-sample table for every signal (read-only).
// Price data: price_history (10 years) for history, Yahoo for "today so far" (SPY and QQQ history can be a day behind in price_history, so today always comes from Yahoo).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { etToday, isUsTradingDay } from '../_shared/market-days.ts';
import { YAHOO_UA } from '../_shared/yahoo.ts';
import { addTier } from '../_shared/tier.ts';
import { asPremarket, buildEvents, checkList, etfLine, PREMARKET_SLOT, premarketFlags, convictionText, convictionFor, countedSignals, describeToday, factsAt, groupByFlag, messagesFor, passingSignals, flagsOf, meterFor, rsiSeries, SECTOR_ETF, SEMIS, SIGNALS, shouldSend, slotNow, splitTrainTest, statsOf, telegramText, whyOf } from './rules.js';
import { loadMag7 } from '../_shared/mag7.js';
import { guard } from '../_shared/guard.ts';

type Bar = { date: string; o: number; h: number; l: number; c: number; v: number };
const CONTEXT = ['USO', 'SMH', 'XLK', 'XLC', 'XLY', 'SPY', 'QQQ', 'VIX'];
let SYMBOLS: string[] = [];   // the MAG 7+ list, read from the database on every request (_shared/mag7.js)
const MIN_HISTORY = 260;   // about a year of days — less than that and the 200-day average is not there for the backtest
const etTimeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etMinutes = (ms: number) => { const [h, m] = etTimeFormat.format(new Date(ms)).split(':').map(Number); return h * 60 + m; };
const NEWS_WORDS = /\b(semiconductors?|semis|chips?|oil)\b|\b(AI|Fed)\b/;

// deno-lint-ignore no-explicit-any
async function loadBars(supa: any, symbol: string, before: string): Promise<Bar[]> {
  const bars: Bar[] = [];
  for (let start = 0; start < 3000; start += 1000) {
    const { data, error } = await supa.from('price_history').select('trading_date, open, high, low, close, volume').eq('symbol', symbol).lt('trading_date', before).order('trading_date', { ascending: true }).range(start, start + 999);
    if (error) throw new Error('price_history: ' + error.message);
    for (const r of data || []) if (r.close != null && r.open != null && r.high != null && r.low != null) bars.push({ date: String(r.trading_date), o: Number(r.open), h: Number(r.high), l: Number(r.low), c: Number(r.close), v: Number(r.volume) || 0 });
    if (!data || data.length < 1000) break;
  }
  return bars;
}

// today so far for one symbol (open, high, low, last) from Yahoo's daily chart; null when Yahoo does not answer
async function yahooDay(symbol: string, today: string): Promise<Bar | null> {
  try {
    const ticker = symbol === 'VIX' ? '%5EVIX' : encodeURIComponent(symbol);
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?interval=1d&range=5d`, { headers: { 'User-Agent': YAHOO_UA }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const result = (await res.json())?.chart?.result?.[0], q = result?.indicators?.quote?.[0];
    const stamps: number[] = result?.timestamp || [];
    for (let i = stamps.length - 1; i >= 0; i--) {
      if (new Date(stamps[i] * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) !== today) continue;
      if (q?.close?.[i] == null || q?.open?.[i] == null) return null;
      return { date: today, o: q.open[i], h: q.high[i] ?? q.close[i], l: q.low[i] ?? q.close[i], c: q.close[i], v: q.volume?.[i] ?? 0 };
    }
    return null;
  } catch (e) { console.error('[outlook35] Yahoo', symbol, String(e).slice(0, 120)); return null; }
}

// deno-lint-ignore no-explicit-any
async function loadEverything(supa: any, today: string) {
  const [stocks, context, sectors] = await Promise.all([
    Promise.all(SYMBOLS.map((s) => loadBars(supa, s, today))),
    Promise.all(CONTEXT.map((s) => loadBars(supa, s, today))),
    supa.from('symbol_sectors').select('symbol, sector').in('symbol', SYMBOLS).then((r: { data: { symbol: string; sector: string }[] | null }) => r.data || []),
  ]);
  const bars: Record<string, Bar[]> = {}, ctxMaps: Record<string, Map<string, number>> = {};
  SYMBOLS.forEach((s, i) => { bars[s] = stocks[i]; });
  CONTEXT.forEach((s, i) => { ctxMaps[s] = new Map(context[i].map((b) => [b.date, b.c])); });
  const rawSector: Record<string, string> = Object.fromEntries(sectors.map((r: { symbol: string; sector: string }) => [r.symbol, r.sector]));
  // semis are listed by name (AVGO and SNDK have no symbol_sectors row); the "MAG 7+" override label is not used
  const sectorOf = (s: string): string | null => (SEMIS.includes(s) ? 'SMH' : (SECTOR_ETF as Record<string, string>)[rawSector[s]] || null);
  return { bars, ctxMaps, sectorOf };
}

function eventsFor(bars: Record<string, Bar[]>, ctxMaps: Record<string, Map<string, number>>, sectorOf: (s: string) => string | null) {
  let rows: ReturnType<typeof buildEvents> = [];
  for (const s of SYMBOLS) {
    if (bars[s].length < MIN_HISTORY) continue;
    const sector = sectorOf(s);
    rows = rows.concat(buildEvents(s, bars[s], { uso: ctxMaps.USO, sector: sector ? ctxMaps[sector] : null, spy: ctxMaps.SPY, qqq: ctxMaps.QQQ, vix: ctxMaps.VIX }));
  }
  return rows;
}

// deno-lint-ignore no-explicit-any
async function newsInfo(supa: any, symbol: string) {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [{ data: news }, { data: spNews }] = await Promise.all([
    supa.from('market_news').select('headline, url, tickers, is_breaking, published_at').gte('published_at', since).order('published_at', { ascending: false }).limit(2000),
    supa.from('sp_news').select('verdict, n_good, n_bad, checked_at').eq('symbol', symbol).maybeSingle(),
  ]);
  const hits = (news || []).filter((n: { headline: string; tickers: string[] | null }) => (n.tickers || []).includes(symbol) || (n.tickers || []).includes('NVDA') || NEWS_WORDS.test(n.headline || ''));
  return {   // information only — not tested yet, never part of the light
    news_count: hits.length,
    news_top: hits.slice(0, 3).map((n: { headline: string; url: string | null }) => ({ headline: String(n.headline).slice(0, 160), url: n.url })),
    sp_verdict: spNews?.verdict ?? null, n_good: spNews?.n_good ?? null, n_bad: spNews?.n_bad ?? null,
  };
}

const previousTradingDay = (day: string) => { let d = day; for (let i = 0; i < 10; i++) { d = new Date(Date.parse(d + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10); if (isUsTradingDay(d)) return d; } return d; };

// today's values from the live tables: market_live first, then price_live. Only the symbols they have; VIX may be listed as ^VIX.
// deno-lint-ignore no-explicit-any
async function liveContext(supa: any): Promise<Record<string, { price: number; asOf: string }>> {
  const names = [...CONTEXT, '^VIX'], out: Record<string, { price: number; asOf: string }> = {};
  const dayOf = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : '');
  for (const table of ['market_live', 'price_live']) {
    const { data } = await supa.from(table).select('*').in('symbol', names);
    for (const r of data || []) {
      const symbol = r.symbol === '^VIX' ? 'VIX' : r.symbol, price = Number(r.price);
      if (out[symbol] || !(price > 0)) continue;   // market_live wins over price_live
      out[symbol] = { price, asOf: r.quote_date ? String(r.quote_date).slice(0, 10) : dayOf(r.updated_at) };
    }
  }
  return out;
}

// STEP 177: the premarket price of each symbol — only a price_live row that is in the PRE session and was written today counts.
// deno-lint-ignore no-explicit-any
async function premarketPrices(supa: any, symbols: string[], today: string): Promise<Record<string, number>> {
  const { data, error } = await supa.from('price_live').select('symbol, ext_price, market_state, updated_at').in('symbol', symbols);
  if (error) throw new Error('price_live: ' + error.message);
  const out: Record<string, number> = {};
  for (const r of data || []) {
    if (r.market_state !== 'PRE' || !(Number(r.ext_price) > 0) || !r.updated_at) continue;
    if (new Date(r.updated_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) === today) out[r.symbol] = Number(r.ext_price);
  }
  return out;
}

// deno-lint-ignore no-explicit-any
async function run(supa: any, owner: string, today: string, slot: { name: string; premarket?: boolean }, url: string, key: string, dry: boolean) {
  const { bars, ctxMaps, sectorOf } = await loadEverything(supa, today);
  const events = eventsFor(bars, ctxMaps, sectorOf);
  const groups = groupByFlag(events), counted = countedSignals(events, groups), pass = passingSignals(events, groups);
  const pre = !!slot.premarket;
  let stockQuotes: (Bar | null)[], ctxQuotes: (Bar | null)[], ctxLive: Record<string, { price: number; asOf: string }>;
  if (pre) {
    const prices = await premarketPrices(supa, [...SYMBOLS, ...CONTEXT], today);
    stockQuotes = SYMBOLS.map((s) => (prices[s] ? { date: today, o: prices[s], h: prices[s], l: prices[s], c: prices[s], v: 0 } : null));
    ctxQuotes = CONTEXT.map(() => null);
    ctxLive = Object.fromEntries(CONTEXT.filter((s) => prices[s]).map((s) => [s, { price: prices[s], asOf: today }]));   // the rest keep their last close, labelled
  } else {
    [stockQuotes, ctxQuotes, ctxLive] = await Promise.all([Promise.all(SYMBOLS.map((s) => yahooDay(s, today))), Promise.all(CONTEXT.map((s) => yahooDay(s, today))), liveContext(supa)]);
  }
  // TODAY's value of oil, SPY, QQQ, VIX and the sector ETFs: market_live, then price_live, then Yahoo (only for what neither table has); price_history only for past days.
  // If nothing live exists the last saved close is used and labelled with its date (never carried silently). `asOf` keeps the date of every value.
  const live: Record<string, Map<string, number>> = {}, asOf: Record<string, string> = {};
  CONTEXT.forEach((s, i) => {
    live[s] = new Map(ctxMaps[s]);
    const fromTables = ctxLive[s], fromYahoo = ctxQuotes[i] ? { price: ctxQuotes[i]!.c, asOf: today } : null;
    const lastSaved = [...ctxMaps[s].keys()].sort().at(-1);
    const pick = fromTables || fromYahoo || (lastSaved ? { price: ctxMaps[s].get(lastSaved)!, asOf: lastSaved } : null);
    if (pick) { live[s].set(today, pick.price); asOf[s] = pick.asOf; }
  });
  const previousDay = previousTradingDay(today);
  const staleOnes = Object.fromEntries(Object.entries(asOf).filter(([, day]) => day < previousDay));   // older than 1 trading day: shown with "(as of <date>)"

  const [{ data: etfRows }, { data: stateRows }] = await Promise.all([
    supa.from('nextday_etf').select('symbol, long_etf, inverse_etf').eq('user_id', owner),
    supa.from('outlook35_state').select('symbol, last_light, last_conv').eq('user_id', owner),
  ]);
  const etf = Object.fromEntries((etfRows || []).map((r: { symbol: string; long_etf: string; inverse_etf: string }) => [r.symbol, r]));
  const lastLight = Object.fromEntries((stateRows || []).map((r: { symbol: string; last_light: string }) => [r.symbol, r.last_light]));
  const lastConv = Object.fromEntries((stateRows || []).map((r: { symbol: string; last_conv: string | null }) => [r.symbol, r.last_conv || '']));

  const etfSymbols = [...new Set((etfRows || []).flatMap((r: { long_etf: string; inverse_etf: string }) => [r.long_etf, r.inverse_etf]).filter(Boolean))];
  const { data: etfQuoteRows } = etfSymbols.length ? await supa.from('price_live').select('symbol, price, ext_price, ext_change_pct, market_state').in('symbol', etfSymbols) : { data: [] };
  const etfQuotes = Object.fromEntries((etfQuoteRows || []).map((r: { symbol: string }) => [r.symbol, r]));

  const out: Record<string, unknown>[] = [], toSend: { symbol: string; dir: string; text: string }[] = [], stateOut: Record<string, unknown>[] = [];
  for (let i = 0; i < SYMBOLS.length; i++) {
    const symbol = SYMBOLS[i], quote = stockQuotes[i], history = bars[symbol];
    if (!quote || history.length < MIN_HISTORY) continue;   // no price, or too little history for a tested meter
    const sector = sectorOf(symbol), full = [...history, quote], closes = full.map((b) => b.c), last = full.length - 1;
    const ctx = { uso: live.USO, sector: sector ? live[sector] : null, spy: live.SPY, qqq: live.QQQ, vix: live.VIX };
    const allFacts = factsAt(symbol, full, last, closes, rsiSeries(closes), ctx);
    const facts = pre ? { ...allFacts, candle: '', premarket: true } : allFacts, active = pre ? premarketFlags(flagsOf(allFacts)) : flagsOf(allFacts);
    const meter = meterFor(active, events, pass), conviction = convictionFor(active, events, pass), info = await newsInfo(supa, symbol);
    const reachUsd = meter.stats?.reachMed != null ? (meter.stats.reachMed / 100) * quote.c : null;
    const checks = meter.light === 'green' || meter.light === 'blue' ? [] : checkList(facts, { sectorName: sector || 'Sector', badHeadlines: info.n_bad ?? 0 });
    out.push({
      user_id: owner, symbol, d: today, slot: slot.name, light: meter.light, price: quote.c, n: meter.stats?.n ?? 0,
      up5: meter.stats?.up5 ?? null, avg5: meter.stats?.avg5 ?? null, up3: meter.stats?.up3 ?? null, avg3: meter.stats?.avg3 ?? null,
      reach3: meter.stats?.reach3 ?? null, reach5: meter.stats?.reach5 ?? null, reach_usd: reachUsd, exp_usd: meter.stats ? (meter.stats.avg5 / 100) * quote.c : null,
      used: meter.used, why: meter.why, checks,
      conviction: conviction.label, conv_dir: conviction.dir, conv_k: conviction.k, conv_families: conviction.families, conv_n: conviction.stats?.n ?? 0, conv_up5: conviction.stats?.up5 ?? null, line: pre ? { pattern: { text: 'none', tone: '' }, candle: { text: 'no candle yet (premarket estimate)', tone: 'grey' }, last3: { text: 'nothing special', tone: '' } } : describeToday(facts, active, pass),
      facts: { ...facts, sector, asof: staleOnes, sma50: undefined, sma100: undefined, sma200: undefined },
      active: active.map((name) => ({ name, label: (SIGNALS as Record<string, string>)[name], counted: !!counted[name], dir: pass[name] || null })),
      info, etf_long: etf[symbol]?.long_etf ?? null, etf_inverse: etf[symbol]?.inverse_etf ?? null, updated_at: new Date().toISOString(),
    });
    const { messages, stateLight } = messagesFor({ light: meter.light, used: meter.used, premarket: pre, lastLight: lastLight[symbol], convLabel: conviction.label, convDir: conviction.dir, lastConv: lastConv[symbol] });
    stateOut.push({ user_id: owner, symbol, last_light: stateLight, last_conv: conviction.label === 'HIGH' ? conviction.dir : '', updated_at: new Date().toISOString() });
    for (const msg of messages) {
      const names = etf[symbol], etfName = msg.dir === 'up' ? names?.long_etf : names?.inverse_etf;
      const finish = (text: string) => { const full = `${text}\n${etfLine(names?.long_etf, names?.inverse_etf, etfQuotes)}`; return pre ? asPremarket(full) : full; };
      if (msg.kind === 'meter') toSend.push({ symbol, dir: msg.dir, text: finish(telegramText({ sym: symbol, light: meter.light, stats: meter.stats, reachUsd, why: whyOf(facts, meter.used), etf: etfName || '', conviction: msg.withConviction ? 'HIGH' : conviction.label })) });
      else {
        const cReach = conviction.stats?.reachMed != null ? (conviction.stats.reachMed / 100) * quote.c : null;
        toSend.push({ symbol, dir: msg.dir, text: finish(convictionText({ sym: symbol, dir: msg.dir, k: conviction.k, families: conviction.families, stats: conviction.stats, reachUsd: cReach, why: whyOf(facts, active.filter((n: string) => pass[n] === msg.dir)), etf: etfName || '' })) });
      }
    }
  }
  if (dry) {   // nothing is written and nothing is sent. "would_send" = what the real check would put on Telegram (before the once-a-day claim)
    const messages = await Promise.all(toSend.map(async (m) => ({ symbol: m.symbol, dir: m.dir, text: await addTier(supa, m.text) })));
    return {
      status: 'dry', slot: slot.name, premarket: pre, stocks: out.length, would_send: messages,
      rows: out.map((r) => ({ symbol: r.symbol, light: r.light, price: r.price, up5: r.up5, n: r.n, why: r.why, used: r.used, conviction: r.conviction, conv_dir: r.conv_dir, conv_k: r.conv_k, conv_families: r.conv_families,
        etfs: etfLine(etf[r.symbol as string]?.long_etf, etf[r.symbol as string]?.inverse_etf, etfQuotes) })),
    };
  }
  if (out.length < 8) return { status: 'too_few_quotes', stocks: out.length };   // Yahoo hiccup: store nothing, the next check does it
  const { error: saveError } = await supa.from('outlook35').upsert(out, { onConflict: 'user_id,symbol,d' });
  if (saveError) throw new Error('outlook35: ' + saveError.message);

  let sent = 0;
  for (const item of toSend) {
    // claim first (one message per stock per day per direction), so two overlapping runs cannot both send
    const column = item.dir === 'up' ? 'green_at' : 'red_at';   // up = green / HIGH ↑, down = red / HIGH ↓
    await supa.from('outlook35_runs').upsert([{ user_id: owner, symbol: item.symbol, d: today }], { onConflict: 'user_id,symbol,d', ignoreDuplicates: true });
    const { data: claimed } = await supa.from('outlook35_runs').update({ [column]: new Date().toISOString() }).eq('user_id', owner).eq('symbol', item.symbol).eq('d', today).is(column, null).select('d');
    if (!claimed?.length) continue;
    const { error: outboxError } = await supa.from('telegram_outbox').insert({ text: await addTier(supa, item.text) });
    if (outboxError) { await supa.from('outlook35_runs').update({ [column]: null }).eq('user_id', owner).eq('symbol', item.symbol).eq('d', today); throw new Error('outbox: ' + outboxError.message); }
    sent++;
  }
  // the light we saw now is the new "last state" (a stock that fell back to 🔵/🟡/🟠 can send again when it turns 🟢/🔴 later)
  await supa.from('outlook35_state').upsert(stateOut, { onConflict: 'user_id,symbol' });
  if (sent) { const flush = await fetch(url + '/functions/v1/telegram-outbox', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000) }); await flush.body?.cancel(); }
  return { status: 'ok', slot: slot.name, stocks: out.length, sent, listed: toSend.map((s) => s.symbol) };
}

// deno-lint-ignore no-explicit-any
async function backtestReport(supa: any, today: string) {
  const { bars, ctxMaps, sectorOf } = await loadEverything(supa, today);
  const events = eventsFor(bars, ctxMaps, sectorOf), { train, test } = splitTrainTest(events);
  const table = Object.keys(SIGNALS).map((name) => {
    const tr = statsOf(train.filter((r: { flags: string[] }) => r.flags.includes(name))), te = statsOf(test.filter((r: { flags: string[] }) => r.flags.includes(name)));
    return { signal: name, train_n: tr.n, train_up5: tr.up5, test_n: te.n, test_up5: te.up5, test_avg5: te.avg5, reach5: te.reach5 };
  });
  return { status: 'ok', table };
}

Deno.serve(guard(async (req: Request) => {
  try {
    const body = await req.json().catch(() => ({}));
    const url = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supa = createClient(url, key);
    const { data: owner, error: ownerError } = await supa.rpc('sp_owner');
    if (ownerError || !owner) throw new Error('no owner');
    const today = etToday();
    SYMBOLS = await loadMag7(supa);
    if (body.mode === 'backtest') return Response.json(await backtestReport(supa, today));
    const minutes = etMinutes(Date.now());
    if (body.dry === true) {
      // the dry run returns the owner's meter rows, so unlike a scheduled check it is not open to the public anon key
      const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      const allowed = !!token && (token === key || (await supa.auth.getUser(token)).data?.user?.id === owner);
      if (!allowed) return Response.json({ status: 'not_allowed' }, { status: 401 });
      const slot = body.premarket === true || minutes < 9 * 60 + 30 ? PREMARKET_SLOT : { name: minutes < 15 * 60 + 45 ? '9:45 AM' : '3:45 PM' };
      return Response.json(await run(supa, owner, today, slot, url, key, true));
    }
    if (!isUsTradingDay(today)) return Response.json({ status: 'not_a_trading_day' });
    // pg_cron runs in UTC, so both daylight-saving hours are scheduled; only the New York 4:05 AM / 9:45 AM / 3:45 PM windows act
    const slot = slotNow(minutes);
    if (!slot) return Response.json({ status: 'outside_window', hm: etTimeFormat.format(new Date()) });
    return Response.json(await run(supa, owner, today, slot, url, key, false));
  } catch (e) {
    console.error('[outlook35]', String(e).slice(0, 300));
    return Response.json({ status: 'error', error: String(e).slice(0, 200) }, { status: 500 });
  }
}, { admin: true }));   // admin too: the dry run is started by hand with the owner's login
