// etf-universe-sync: the function with a fake database and fake directory files (the saved sample). Nothing leaves the test.
import fs from 'node:fs';
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true };
  if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true };
  return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : k === 'ETF_MIN_ROWS' ? '20' : k === 'NASDAQ_DIRECTORY_BASE' ? 'http://directory.invalid/SymDir' : 'x' } };
const fx = f => fs.readFileSync(new URL('../fixtures/etf-directory/' + f, import.meta.url), 'utf8');
const realFetch = globalThis.fetch;
let asked = [], files = { 'nasdaqlisted.txt': fx('nasdaqlisted.txt'), 'otherlisted.txt': fx('otherlisted.txt') }, status = 200;
globalThis.fetch = async url => { url = String(url); asked.push(url); if (!url.startsWith('http://directory.invalid/SymDir/')) throw new Error('no network in tests: ' + url);
  return status === 200 ? new Response(files[url.split('/').pop()], { status }) : new Response('', { status }); };
await import('../../supabase/functions/etf-universe-sync/index.ts');
const run = async () => (await handler(new Request('http://stub.invalid', { method: 'POST', headers: { 'x-cron-secret': 'x' } }))).json();
const T = () => DB.tables.etf_symbols;

DB.tables.etf_symbols = [
  { symbol: 'OLDGONE', name: 'Direxion Daily OLD Bull 2X Shares', active: true, added_at: '2026-01-01T00:00:00Z' },
  { symbol: 'TSLL', name: 'old name', active: false, added_at: '2026-02-02T00:00:00Z' },
  { symbol: 'ORCU', name: 'old', active: true, added_at: '2026-03-03T00:00:00Z' }];
const r1 = await run();
ok(r1.ok === true && r1.kept === 42 && r1.etf_rows === 57, `first run: reads both files, keeps 42 (${JSON.stringify({ ok: r1.ok, kept: r1.kept, etf_rows: r1.etf_rows })})`);
ok(asked.length === 2 && asked.every(u => u.startsWith('http://directory.invalid/SymDir/')) && asked.some(u => u.endsWith('nasdaqlisted.txt')) && asked.some(u => u.endsWith('otherlisted.txt')), 'only the two directory files are fetched');
ok(T().length === 43 && T().find(r => r.symbol === 'OLDGONE'), 'rows are never deleted: the one that disappeared is still there');
ok(T().find(r => r.symbol === 'OLDGONE').active === false, 'a fund the directory no longer lists is set to active = false');
ok(T().find(r => r.symbol === 'TSLL').active === true && r1.reactivated === 1, 'a fund that comes back is active again (1 reactivated)');
ok(T().find(r => r.symbol === 'ORCU').added_at === '2026-03-03T00:00:00Z' && T().find(r => r.symbol === 'TSLL').added_at === '2026-02-02T00:00:00Z', 'a returning fund keeps its first added_at date');
const orcu = T().find(r => r.symbol === 'ORCU');
ok(orcu.name === 'Direxion Daily ORCL Bull 2X Shares' && orcu.exchange === 'NASDAQ' && orcu.issuer === 'Direxion' && orcu.leverage === 2 && orcu.direction === 'bull' && orcu.underlying === 'ORCL' && orcu.kind === 'single', `ORCU row: ${JSON.stringify(orcu)}`);
ok(T().find(r => r.symbol === 'SQQQ').leverage === -3 && T().find(r => r.symbol === 'SQQQ').direction === 'bear', 'a bear fund is stored with a negative multiple');
ok(r1.added === 40 && r1.deactivated === 1 && r1.unreadable.includes('BEAR') && r1.unreadable.includes('INNO'), `answer: added ${r1.added}, deactivated ${r1.deactivated}, unreadable ${r1.unreadable}`);
ok(!T().some(r => ['TSLY', 'YMAX', 'QYLD', 'SPY', 'TEST'].includes(r.symbol)), 'income funds, plain funds and test issues never reach the table');
const r2 = await run();
ok(r2.ok && r2.added === 0 && r2.reactivated === 0 && r2.deactivated === 0 && T().length === 43, 'a second run changes nothing');
// a directory that looks wrong changes nothing
const before = JSON.stringify(T());
files = { 'nasdaqlisted.txt': 'Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares\n', 'otherlisted.txt': 'ACT Symbol|x\n' };
const r3 = await run();
ok(r3.ok === false && /looks wrong/.test(r3.reason) && JSON.stringify(T()) === before, 'an empty / broken directory file changes nothing (no mass deactivation)');
files = { 'nasdaqlisted.txt': fx('nasdaqlisted.txt'), 'otherlisted.txt': fx('otherlisted.txt') }; status = 503;
const r4 = await run(); status = 200;
ok(r4.error && /HTTP 503/.test(r4.error) && JSON.stringify(T()) === before, 'a directory server error is reported and changes nothing');
globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
