// STEP 173: the price sync keeps today's bar when the one-minute lookup fails, and a symbol with no bar for the newest session is "partial", never "success".
// Made-up prices, fake Yahoo, stub database; the real function file is run.
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const tsOf = day => Math.floor(Date.parse(day + 'T17:00:00Z') / 1000);   // 12:00 New York time (winter)
const DAYS = ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09'];
let oneMinuteUp = true; const seen = [];
// Daily chart: bars up to `last`; today's bar (12-09) has open = close, as Yahoo shows it during the session.
const dailyThrough = {};
globalThis.fetch = async url => {
  url = String(url); seen.push(url);
  const sym = decodeURIComponent((url.match(/\/chart\/([^?]+)\?/) || [])[1] || '');
  if (url.includes('interval=1m')) {
    if (!oneMinuteUp) return new Response('{}', { status: 429 });
    const reg = { start: tsOf('2026-12-09') - 9000, end: tsOf('2026-12-09') + 9000 };
    return Response.json({ chart: { result: [{ meta: { currentTradingPeriod: { regular: reg } }, timestamp: [tsOf('2026-12-09')], indicators: { quote: [{ open: [99], high: [103], low: [98], close: [101] }] } }] } });
  }
  const days = DAYS.filter(d => d <= dailyThrough[sym]);
  const bar = (d, v) => (d === '2026-12-09' ? { o: 101, h: 103, l: 98, c: 101 } : { o: v - 1, h: v + 1, l: v - 2, c: v });
  return Response.json({ chart: { result: [{ timestamp: days.map(tsOf), indicators: { quote: [{ open: days.map(d => bar(d, 100).o), high: days.map(d => bar(d, 100).h), low: days.map(d => bar(d, 100).l), close: days.map(d => bar(d, 100).c), volume: days.map(() => 1000) }] } }] } });
};
await import('../../supabase/functions/sync-price-history/index.ts');
const Real = Date;
const at = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const run = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const reset = () => {
  DB.tables = { price_history: [], price_sync_status: ['SPY', 'QQQ', 'AAPL'].map(symbol => ({ symbol, last_status: 'success', last_synced_at: '2026-12-01T00:00:00Z', full_history_loaded: true, earliest_date: '2016-12-01' })) };
  oneMinuteUp = true;
};
at('2026-12-09T17:00:00Z');   // Wednesday 12:00 New York — the session has started, so a bar for 12-09 is expected
const bars = sym => DB.tables.price_history.filter(r => r.symbol === sym);
const status = sym => DB.tables.price_sync_status.find(r => r.symbol === sym);

// 1) the one-minute lookup fails → STEP 254: there is no real open, so a NEW row is left out (never open = close); the symbol is "partial" and is retried
reset(); oneMinuteUp = false; dailyThrough.SPY = '2026-12-09';
let out = await run({ tickers: ['SPY'] });
ok(!bars('SPY').some(r => r.trading_date === '2026-12-09'), 'one-minute lookup fails and no row exists → today\'s bar is left out (the close is never stored as the open)');
ok(status('SPY').last_status === 'partial' && out.run_status === 'partial' && out.missing_today.includes('SPY'), '… and the symbol is "partial", so the next run retries it');
// … but a row that already holds a real open keeps it: only close / high / low / volume move
reset(); oneMinuteUp = false; dailyThrough.SPY = '2026-12-09';
DB.tables.price_history.push({ symbol: 'SPY', trading_date: '2026-12-09', open: 99.5, high: 100, low: 99, close: 100, volume: 1 });
out = await run({ tickers: ['SPY'] });
const spyKept = bars('SPY').find(r => r.trading_date === '2026-12-09');
ok(spyKept.open === 99.5 && spyKept.close === 101 && spyKept.high === 103 && spyKept.low === 98 && spyKept.volume === 1000 && status('SPY').last_status === 'success', 'an existing row keeps its real open (99.5) while close / high / low / volume are updated');

// 2) the one-minute lookup works → the bar is repaired and keeps the normal source
reset(); dailyThrough.AAPL = '2026-12-09';
out = await run({ tickers: ['AAPL'] });
const aapl = bars('AAPL').find(r => r.trading_date === '2026-12-09');
ok(aapl && aapl.open === 99 && aapl.high === 103 && aapl.low === 98 && aapl.source === undefined, 'one-minute lookup works → today\'s open is repaired (99), source stays the default');

// 3) neither source has today → "partial", with the list of missing symbols; the finished ones stay "success"
reset(); oneMinuteUp = false; dailyThrough.SPY = '2026-12-09'; dailyThrough.QQQ = '2026-12-08';
DB.tables.price_history.push({ symbol: 'SPY', trading_date: '2026-12-09', open: 99.5, high: 100, low: 99, close: 100, volume: 1 });   // SPY already holds a real open
out = await run({ tickers: ['SPY', 'QQQ'] });
ok(status('QQQ').last_status === 'partial' && status('QQQ').latest_date === '2026-12-08' && status('QQQ').error_message === 'missing_2026-12-09' && status('SPY').last_status === 'success', 'no bar for today → QQQ is "partial" (missing_2026-12-09), SPY stays "success"');
ok(out.run_status === 'partial' && JSON.stringify(out.missing_today) === '["QQQ"]' && out.partial === 1 && out.succeeded === 1 && out.failed === 0, `the run says "partial" and lists the missing symbol (${out.run_status} ${JSON.stringify(out.missing_today)})`);

// 4) a partial symbol is retried on the next normal run (only "success" rows are skipped)
status('SPY').last_synced_at = new Real().toISOString(); status('QQQ').last_synced_at = new Real().toISOString(); dailyThrough.QQQ = '2026-12-09'; oneMinuteUp = true;
out = await run({ tickers: ['SPY', 'QQQ'] });
ok(out.processed === 1 && status('QQQ').last_status === 'success' && status('QQQ').latest_date === '2026-12-09', 'the partial symbol is picked up again by the next run and becomes a success once today\'s bar exists');

// 5) before the open (08:00 New York) yesterday is the newest session → no false "partial"
reset(); at('2026-12-09T13:00:00Z'); dailyThrough.SPY = '2026-12-08';
out = await run({ tickers: ['SPY'] });
ok(status('SPY').last_status === 'success' && out.run_status === 'success', 'before the open the newest session is yesterday → not partial');
at('2026-12-12T17:00:00Z'); dailyThrough.SPY = '2026-12-09'; reset();   // Saturday: the newest session is Friday 12-11
const { expectedSession } = await import('../../supabase/functions/_shared/sync-today.ts');
ok(expectedSession(new Real('2026-12-12T17:00:00Z')) === '2026-12-11' && expectedSession(new Real('2026-12-09T14:29:00Z')) === '2026-12-08' && expectedSession(new Real('2026-12-09T14:30:00Z')) === '2026-12-09' && expectedSession(new Real('2026-12-25T18:00:00Z')) === '2026-12-24', 'newest expected session: weekend → Friday, before 9:30 ET → yesterday, from 9:30 ET → today, Christmas → the day before');
// 5b) STEP 281: after 16:05 New York the day is over and Yahoo's daily bar is final → stored as it is, never "partial" for a missing real open
const { sessionOver } = await import('../../supabase/functions/_shared/sync-today.ts');
const { finalizeBar } = await import('../../supabase/functions/_shared/day-bar.ts');
ok(!sessionOver(new Real('2026-12-09T21:04:00Z')) && sessionOver(new Real('2026-12-09T21:05:00Z')) && !sessionOver(new Real('2026-07-15T20:04:00Z')) && sessionOver(new Real('2026-07-15T20:05:00Z')) && !sessionOver(new Real('2026-12-12T21:30:00Z')) && !sessionOver(new Real('2026-12-25T21:30:00Z')), 'sessionOver: false before 16:05 New York (winter and summer), true from 16:05, false on a weekend and on Christmas');
const fb = finalizeBar({ open: 10, high: 10.4, low: 9.8, close: 10.9 }), fb2 = finalizeBar({ open: 10, high: 11, low: 9.8, close: 9.5 }), fb3 = finalizeBar({ open: 10, high: 11, low: 9, close: 10.5 });
ok(fb.high === 10.9 && fb.low === 9.8 && fb2.low === 9.5 && fb2.high === 11 && fb3.high === 11 && fb3.low === 9 && fb3.open === 10, 'finalizeBar: the final high / low contain the close (and open); a bar that already contains them is untouched');
reset(); at('2026-12-09T21:30:00Z'); oneMinuteUp = false; dailyThrough.SPY = '2026-12-09';
out = await run({ tickers: ['SPY'] });
ok(bars('SPY').some(r => r.trading_date === '2026-12-09') && status('SPY').last_status === 'success' && out.run_status === 'success', 'after 16:05 New York the one-minute lookup is not needed: today\'s final bar is stored and the symbol is "success", not "partial"');
at('2026-12-09T15:00:00Z');
// 6) the price_history lock migration: SECURITY DEFINER with a fixed search path, no anon execute, the two anon write policies dropped, the read policies kept
const { readFileSync } = await import('node:fs');
const lock = readFileSync(new URL('../../supabase/migrations/20261215_price_history_lock.sql', import.meta.url), 'utf8').replace(/--.*$/gm, '');
ok(/security definer set search_path = public, pg_temp/i.test(lock) && /revoke execute on function public\.parse_pending_yahoo_prices\(\) from public, anon/i.test(lock) && /grant execute on function public\.parse_pending_yahoo_prices\(\) to authenticated, service_role/i.test(lock) && /drop policy if exists anon_insert_price_history/i.test(lock) && /drop policy if exists anon_update_price_history/i.test(lock) && !/anon_read_price_history|auth_read|admin_write/.test(lock), 'lock migration: SECURITY DEFINER + fixed search_path, anon execute revoked, both anon write policies dropped, read/admin policies untouched');
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASS');
