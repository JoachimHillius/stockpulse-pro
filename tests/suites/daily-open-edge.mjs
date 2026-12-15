// STEP 254: today's daily bar never gets the close / market price as its open. Made-up prices, fake Yahoo, stub database; the real function files are run.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
const { sessionOHL, liveDayBar, writeLiveBar } = await import('../../supabase/functions/_shared/day-bar.ts');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };

// ── the shared pieces ─────────────────────────────────────────────────────────────
const T0 = Math.floor(Date.parse('2026-12-09T14:30:00Z') / 1000);   // 09:30 New York
const chart = (meta, bars) => ({ meta: { currentTradingPeriod: { regular: { start: T0, end: T0 + 23400 } }, ...meta }, timestamp: bars.map((_, i) => T0 + i * 60), indicators: { quote: [{ open: bars.map(b => b[0]), high: bars.map(b => b[1]), low: bars.map(b => b[2]), close: bars.map(b => b[3]) }] } });
const bars = [[44.46, 45.0, 44.3, 44.9], [44.9, 46.115, 43.942, 45.275]];
let ses = sessionOHL(chart({}, bars));
ok(ses.open === 44.46 && ses.high === 46.115 && ses.low === 43.942, 'sessionOHL: open = first regular-session bar open, high / low = extremes');
ok(sessionOHL({ meta: {}, timestamp: [], indicators: { quote: [{}] } }).open === null, 'sessionOHL: no bars → null (nothing invented)');
const pre = { ...chart({}, [[10, 10, 10, 10]]), timestamp: [T0 - 600] };   // a pre-market bar only
ok(sessionOHL(pre).open === null, 'sessionOHL: a pre-market bar is not the open');

// BSX: the 1-minute meta has no regularMarketOpen, the price is 45.275
let bar = liveDayBar('BSX', '2026-12-09', { regularMarketDayHigh: 46.115, regularMarketDayLow: 43.942 }, ses, 45.275);
ok(bar.open === 44.46 && bar.close === 45.275 && bar.high === 46.115 && bar.low === 43.942, 'BSX: open comes from the session bar (44.46), not from the price (45.275)');
bar = liveDayBar('BSX', '2026-12-09', { regularMarketOpen: 44.5, regularMarketDayHigh: 46.115, regularMarketDayLow: 43.942 }, ses, 45.275);
ok(bar.open === 44.5, 'a real regularMarketOpen in the meta wins over the session bar');
bar = liveDayBar('BSX', '2026-12-09', {}, { open: null, high: null, low: null }, 45.275);
ok(bar.open === null && bar.high === null && bar.low === null && bar.close === 45.275, 'no real open / high / low anywhere → they stay null (never the price)');

// writing: an existing row keeps its real open, a new row waits for a real open
const { createClient } = await import('../lib/stub-supabase.mjs');
const supa = createClient();
const hist = sym => DB.tables.price_history.filter(r => r.symbol === sym);
DB.tables = { price_history: [{ symbol: 'BSX', trading_date: '2026-12-09', open: 44.46, high: 45, low: 44.3, close: 44.9, volume: 1 }] };
let err = await writeLiveBar(supa, bar, 'now');   // bar: open null, close 45.275
ok(err === null && hist('BSX')[0].open === 44.46 && hist('BSX')[0].close === 45.275 && hist('BSX')[0].high === 45 && hist('BSX')[0].low === 44.3, 'no real open: the stored open (44.46), high and low stay, only the close moves');
DB.tables = { price_history: [] };
err = await writeLiveBar(supa, bar, 'now');
ok(err === 'no_open' && hist('BSX').length === 0, 'no real open and no row yet → the row is left out');
err = await writeLiveBar(supa, liveDayBar('BSX', '2026-12-09', {}, ses, 45.275), 'now');
ok(err === null && hist('BSX')[0].open === 44.46 && hist('BSX')[0].high === 46.115 && hist('BSX')[0].low === 43.942, 'a real open creates the row (open 44.46, real high / low)');
DB.tables = { price_history: [] };
err = await writeLiveBar(supa, { ...liveDayBar('XYZ', '2026-12-09', { regularMarketOpen: 10 }, { open: null, high: null, low: null }, 10.5), symbol: 'XYZ' }, 'now');
ok(err === null && hist('XYZ')[0].open === 10 && hist('XYZ')[0].high === 10.5 && hist('XYZ')[0].low === 10, 'a new row with only a real open gets high / low from the open and the close, never a guess');

// ── the price sync, live mode ─────────────────────────────────────────────────────
let nextChart;
globalThis.fetch = async url => Response.json({ chart: { result: [nextChart] } });
await import('../../supabase/functions/sync-price-history/index.ts');
const Real = Date;
const at = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const run = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
at('2026-12-09T20:31:00Z');
DB.tables = { price_history: [], price_sync_status: [] };
nextChart = chart({ regularMarketPrice: 45.275, regularMarketDayHigh: 46.115, regularMarketDayLow: 43.942 }, bars);
await run({ live: true, tickers: ['BSX'] });
ok(hist('BSX').length === 1 && hist('BSX')[0].open === 44.46 && hist('BSX')[0].close === 45.275, 'live mode, BSX: open 44.46 from the 1-minute bars, close 45.275');
// a 1-minute chart with no regular-session bar and no regularMarketOpen: nothing real → no row, and an existing real open is untouched
nextChart = chart({ regularMarketPrice: 20.2, regularMarketDayHigh: 21, regularMarketDayLow: 19.5 }, []);
const out = await run({ live: true, tickers: ['NEW'] });
ok(hist('NEW').length === 0 && out.results?.[0]?.status === 'skipped', 'live mode: no real open and no row → nothing is stored (status skipped, no open = close row)');
DB.tables.price_history.push({ symbol: 'OLD', trading_date: '2026-12-09', open: 19.8, high: 20.5, low: 19.5, close: 20, volume: 1 });
await run({ live: true, tickers: ['OLD'] });
ok(hist('OLD')[0].open === 19.8 && hist('OLD')[0].close === 20.2 && hist('OLD')[0].high === 21 && hist('OLD')[0].low === 19.5, 'live mode: an existing real open (19.8) is kept, the close and the real high move');
globalThis.Date = Real;

// ── mover-scan uses the same shared writer (it is the one that wrote the bad rows) ──
const mover = fs.readFileSync(new URL('../../supabase/functions/mover-scan/index.ts', import.meta.url), 'utf8');
ok(/import \{[^}]*sessionOHL[^}]*liveDayBar[^}]*writeLiveBar[^}]*\} from '\.\.\/_shared\/day-bar\.ts'/.test(mover) && /liveDayBar\(symbol, trading_date, meta, session, price\)/.test(mover) && /await writeLiveBar\(/.test(mover), 'mover-scan builds the bar with the shared code and writes it with the shared writer');
ok(!/regularMarketOpen[^;\n]*: price/.test(mover) && !/\.update\(\{ open: row\.open/.test(mover), 'mover-scan no longer falls back to the price as the open and no longer overwrites a stored open');
const sync = fs.readFileSync(new URL('../../supabase/functions/sync-price-history/index.ts', import.meta.url), 'utf8');
ok(!/\?\? price\)/.test(sync) && !/: price;/.test(sync.slice(sync.indexOf('async function fetchLiveQuote'), sync.indexOf('// Yahoo\'s daily chart often'))) && !/\.upsert\(\{ \.\.\.dailyOnlyRow/.test(sync), 'sync-price-history: no price fallback for open / high / low and no open = close row written from the daily-only path');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASS');
