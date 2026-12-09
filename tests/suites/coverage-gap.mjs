// STEP 162: coverage gap — symbol directory kept across refreshes, hot movers enrolled, backfill throttled. Fake data, fake database, no network.
import { DB } from '../lib/stub-supabase.mjs';
import { needsRefresh, pruneMarketSymbols } from '../../supabase/functions/wide-scan/rules.js';
import { pickEnrollments, enrollRun, backfillRun, seedBackfill, inWindow, ENROLL_PER_RUN } from '../../supabase/functions/coverage-sync/rules.js';
const supa = (await import('../lib/stub-supabase.mjs')).createClient();
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = Date.parse('2026-12-09T17:00:00Z');           // Wed 12:00 ET
const ago = (days, hours = 0) => new Date(NOW - days * 864e5 - hours * 36e5).toISOString();
const reset = () => { DB.tables = {}; DB.calls = []; };
const tableSymbols = name => (DB.tables[name] || []).map(r => r.symbol).sort();

// ---- (a) symbol directory ----
ok(needsRefresh(ago(1), NOW) && !needsRefresh('2026-12-09T08:00:03Z', NOW) && needsRefresh(null, NOW), 'refresh: once per New York day (yesterday → yes, today 3 AM → no)');
reset();
DB.tables.market_symbols = [
  { symbol: 'LIST', updated_at: ago(0) },        // listed today
  { symbol: 'MISS1', updated_at: ago(1) },       // missing from one refresh
  { symbol: 'MISS6', updated_at: ago(6, 23) },   // missing 6 days 23 hours
  { symbol: 'MISS8', updated_at: ago(8) },       // missing 8 days
  { symbol: 'HOT8', updated_at: ago(8) },        // missing 8 days, promoted 10 days ago
  { symbol: 'HOT30', updated_at: ago(40) },      // missing, promoted exactly 30 days ago
  { symbol: 'HOT31', updated_at: ago(40) },      // missing, promoted 31 days ago
];
DB.tables.hot_list = [{ symbol: 'HOT8', hot_date: '2026-11-29' }, { symbol: 'HOT30', hot_date: '2026-11-09' }, { symbol: 'HOT31', hot_date: '2026-11-08' }];
const removed = await pruneMarketSymbols(supa, NOW);
ok(removed.sort().join() === 'HOT31,MISS8', `prune removes only symbols missing 7+ days that are not recently hot (${removed})`);
ok(['LIST', 'MISS1', 'MISS6', 'HOT8', 'HOT30'].every(s => tableSymbols('market_symbols').includes(s)), 'one missing refresh (and up to 6 days) deletes nothing; hot_list symbols of the last 30 days stay');

// ---- (b) enrollment ----
const q = (symbol, price, volume, updated = ago(0, 1)) => ({ symbol, price, volume, updated_at: updated });
const base = o => ({ hot: [], fast: [], live: [], today: '2026-12-09', blocked: new Set(), enrolled: new Set(), queued: new Set(), ...o });
const syms = x => x.map(p => p.symbol).sort().join();
ok(syms(pickEnrollments(base({ hot: ['LOW', 'MIN', 'MAX', 'OVER'], live: [q('LOW', 0.09, 1e6), q('MIN', 0.10, 1e6), q('MAX', 20, 1e5), q('OVER', 20.01, 1e5)] }))) === 'MAX,MIN', 'price range $0.10–$20 (0.09 and 20.01 are out)');
ok(syms(pickEnrollments(base({ hot: ['HOT'], fast: ['FAST'], live: [q('HOT', 1, 10), q('FAST', 1, 10), q('NONE', 1, 10)] }))) === 'FAST,HOT', 'triggers: promoted to hot_list, or on fast_watch (a quiet stock with neither is not enrolled)');
ok(syms(pickEnrollments(base({ live: [q('TOK', 2, 125000), q('TLOW', 2, 124999), q('OLD', 2, 1e6, ago(1))] }))) === 'TOK', 'trigger: $250K traded today (exactly $250,000 counts, $249,998 does not, yesterday does not)');
ok(syms(pickEnrollments(base({ hot: ['BLK', 'OK'], live: [q('BLK', 1, 1e6), q('OK', 1, 1e6)], blocked: new Set(['BLK']) }))) === 'OK', 'sync_blocklist is never enrolled');
ok(syms(pickEnrollments(base({ hot: ['HAVE'], live: [q('HAVE', 1, 1e6)], enrolled: new Set(['HAVE']) }))) === '', 'an already enrolled symbol is not enrolled again');
ok(syms(pickEnrollments(base({ hot: ['QH'], live: [q('QH', 1, 1e6), q('QT', 1, 1e6)], queued: new Set(['QH', 'QT']) }))) === 'QH', 'a backfill-queued stock waits for the queue unless it is hot today');
ok(pickEnrollments(base({ live: Array.from({ length: 40 }, (_, i) => q('S' + String.fromCharCode(65 + i % 26) + String.fromCharCode(65 + Math.floor(i / 26)), 1, 1e6 + i)) })).length === ENROLL_PER_RUN, `at most ${ENROLL_PER_RUN} per run`);
ok(!inWindow(Date.parse('2026-12-09T08:59:00Z')) && inWindow(Date.parse('2026-12-09T09:00:00Z')) && inWindow(Date.parse('2026-12-10T01:00:00Z')) && !inWindow(Date.parse('2026-12-10T01:01:00Z')) && !inWindow(Date.parse('2026-12-12T17:00:00Z')), 'window: weekdays 4:00 AM – 8:00 PM ET (not Saturday)');
reset();
DB.tables.hot_list = [{ symbol: 'NEWH', hot_date: '2026-12-09' }]; DB.tables.fast_watch = [{ symbol: 'FW' }];
DB.tables.market_live = [q('NEWH', 0.5, 1e6), q('FW', 3, 1e4), q('BIG', 5, 1e6), q('BLK', 5, 1e6)]; DB.tables.price_live = [];
DB.tables.sync_blocklist = [{ symbol: 'BLK' }]; DB.tables.price_sync_status = [{ symbol: 'FW', last_status: 'success', latest_date: '2026-12-08' }];
let run = await enrollRun(supa, NOW);
ok(run.enrolled === 3 && tableSymbols('coverage_symbols').join() === 'BIG,FW,NEWH' && DB.tables.coverage_symbols.find(r => r.symbol === 'NEWH').reason === 'hot_list', `run enrolls hot / fast_watch / $250K+ (${run.symbols})`);
ok(DB.tables.price_sync_status.find(r => r.symbol === 'NEWH').last_status === 'pending' && DB.tables.price_sync_status.find(r => r.symbol === 'FW').last_status === 'success', 'new symbols get a pending price_sync_status row; an existing row is left alone');
run = await enrollRun(supa, NOW);
ok(run.enrolled === 0 && DB.tables.coverage_symbols.length === 3, 'second run: nothing twice');
ok((await enrollRun(supa, Date.parse('2026-12-12T17:00:00Z'))).status === 'outside_window', 'Saturday: no run');

// ---- (c) backfill ----
const sync = (symbol, status, error = null, minutesAgo = 5) => ({ symbol, last_status: status, error_message: error, last_synced_at: new Date(NOW - minutesAgo * 6e4).toISOString(), latest_date: null });
const queue = n => Array.from({ length: n }, (_, i) => ({ symbol: 'Q' + String.fromCharCode(65 + i), dollars: 1e6 - i * 1000, enrolled_at: null }));
reset(); DB.tables.coverage_backfill = queue(7); DB.tables.coverage_state = [{ id: 1, paused_until: null, backoff_minutes: 0 }]; DB.tables.price_sync_status = [];
run = await backfillRun(supa, NOW);
ok(run.status === 'enrolled' && run.symbols.join() === 'QA,QB,QC' && run.done === 3 && run.left === 4, `small batches, biggest first, with progress (${run.symbols}, done ${run.done} / left ${run.left})`);
ok(DB.tables.price_sync_status.filter(r => r.last_status === 'pending').length === 3 && tableSymbols('coverage_symbols').join() === 'QA,QB,QC', 'enrolled for the price sync (pending + coverage_symbols)');
run = await backfillRun(supa, NOW + 10 * 6e4);
ok(run.status === 'enrolled' && run.done === 6, 'next 10-minute run: 3 more');
run = await backfillRun(supa, NOW + 20 * 6e4);
ok(run.status === 'waiting' && run.left === 1 && DB.tables.coverage_backfill.filter(r => r.enrolled_at).length === 6, 'six still waiting for their history → no new symbols (the sync never gets a pile)');
DB.tables.price_sync_status.forEach(r => { r.last_status = 'success'; });
// 429
const T1 = NOW + 30 * 6e4;
DB.tables.price_sync_status.push({ symbol: 'ZZ', last_status: 'error', error_message: 'chart[HTTP 429] csv[csv_HTTP_429]', last_synced_at: new Date(T1 - 5 * 6e4).toISOString() });
run = await backfillRun(supa, T1);
ok(run.status === 'paused_429' && run.minutes === 30 && DB.tables.coverage_backfill.filter(r => r.enrolled_at).length === 6, 'Yahoo 429 in the price sync → pause 30 minutes, nothing enrolled');
run = await backfillRun(supa, T1 + 10 * 6e4);
ok(run.status === 'paused' && DB.tables.coverage_backfill.filter(r => r.enrolled_at).length === 6, 'still paused 10 minutes later');
const T2 = T1 + 31 * 6e4;
DB.tables.price_sync_status.find(r => r.symbol === 'ZZ').last_synced_at = new Date(T2 - 2 * 6e4).toISOString();
run = await backfillRun(supa, T2);
ok(run.status === 'paused_429' && run.minutes === 60, 'another 429 after the pause → back off to 60 minutes');
const T3 = T2 + 61 * 6e4;
run = await backfillRun(supa, T3);
ok(run.status === 'done' || run.status === 'enrolled', `no new 429 → resumes (${run.status})`);
ok(DB.tables.coverage_state[0].backoff_minutes === 0, 'back-off resets after a quiet step');
ok(run.left === 0 && run.done === 7, `finished: done ${run.done} / left ${run.left}`);
reset(); DB.tables.coverage_backfill = [{ symbol: 'BLK', dollars: 9e9, enrolled_at: null }, { symbol: 'FINE', dollars: 1, enrolled_at: null }]; DB.tables.sync_blocklist = [{ symbol: 'BLK' }]; DB.tables.coverage_state = [{ id: 1 }];
run = await backfillRun(supa, NOW);
ok(run.symbols.join() === 'FINE' && !tableSymbols('coverage_symbols').includes('BLK') && !tableSymbols('coverage_backfill').includes('BLK'), 'backfill never enrolls a blocklisted symbol');
ok((await backfillRun(supa, Date.parse('2026-12-12T17:00:00Z'))).status === 'outside_window', 'backfill runs on weekdays only');

// seed
reset();
DB.tables.market_live = [q('PENNY', 0.5, 1e6, ago(3)), q('SMALL', 1, 99999, ago(3)), q('EDGE', 1, 100000, ago(3)), q('BIGPX', 25, 1e7, ago(3)), q('HASH', 2, 1e6, ago(3)), q('STUCK', 2, 1e6, ago(3)), q('BLK', 2, 1e6, ago(3)), q('OLDSEEN', 2, 1e6, '2026-10-01T00:00:00Z')];
DB.tables.price_live = [q('PENNY', 0.5, 2e6, ago(1))];
DB.tables.price_sync_status = [{ symbol: 'HASH', last_status: 'success', latest_date: '2026-12-08' }, { symbol: 'STUCK', last_status: 'pending', latest_date: null }];
DB.tables.sync_blocklist = [{ symbol: 'BLK' }];
const seeded = await seedBackfill(supa, NOW);
ok(tableSymbols('coverage_backfill').join() === 'EDGE,PENNY,STUCK' && seeded.queued === 3 && DB.tables.coverage_backfill.find(r => r.symbol === 'PENNY').dollars === 1e6, `seed: $0.10–$20, $100K+, no daily prices yet (a stuck pending one counts), not blocklisted, seen since 11/1 → ${tableSymbols('coverage_backfill')}`);
ok((await seedBackfill(supa, NOW)).queued === 0, 'seed twice: nothing queued twice');
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
