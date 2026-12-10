// STEP 156: float / shares-out change alerts (function with a fake database) and the pop-up line (browser). All data is made up.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
import { register } from 'node:module';
import { alertText, bigChange, staleFloat, inUniverse, filingText } from '../../supabase/functions/float-sync/rules.js';

let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const OLD = '2026-11-16T15:00:00+00:00', NEW = '2026-12-02T15:00:00+00:00';
const hist = (symbol, floatShares, sharesOut, seen = OLD, checked = OLD) => ({ symbol, float_shares: floatShares, shares_out: sharesOut, seen_at: seen, checked_at: checked });
const FILINGS = [{ d: '2026-10-07', form: '424B5', kind: 'high' }, { d: '2026-12-01', form: '424B5', kind: 'high' }];

// rules
const up = alertText('OMH', hist('OMH', 1.2e6, 1.7e6), hist('OMH', 20e6, 31e6, NEW), FILINGS);
ok(up === '⚠ OMH shares out 1.7M → 31.0M (+1,724%) since Nov 16 — dilution · last offering 424B5 12/1', `up: ${up}`);
const down = alertText('XYZ', hist('XYZ', 12e6, 14e6), hist('XYZ', 3e6, 14e6, NEW), []);
ok(down === '🔥 XYZ float 12.0M → 3.0M (−75%) since Nov 16 — smaller float, squeeze risk · reverse split / buyback?', `down: ${down}`);
ok(alertText('AAA', hist('AAA', 10e6, 20e6), hist('AAA', 8e6, 24.9e6, NEW), FILINGS) === null, 'under 25% (float −20%, shares out +24.5%): no alert');
ok(bigChange({ shares_out: 100 }, { shares_out: 125 }) !== null && bigChange({ shares_out: 100 }, { shares_out: 75 }) !== null && bigChange({ shares_out: null }, { shares_out: 5 }) === null, 'exactly 25% counts, either way; a missing value never does');
ok(staleFloat(458020, 35311893) && !staleFloat(2e6, 35e6) && !staleFloat(null, 35e6), 'stale float: under 5% of shares out');
const stale = alertText('OMH', hist('OMH', 458020, 1.7e6), hist('OMH', 458020, 35311893, NEW), FILINGS);
ok(stale.endsWith('· float may be outdated (458K vs 35.3M shares out)'), `stale flag in the alert: ${stale}`);
ok(inUniverse(0.1) && inUniverse(20) && !inUniverse(20.01) && !inUniverse(null), 'universe: $0.10–$20');
ok(filingText([{ d: '2026-11-02', form: 'S-3', kind: 'shelf' }]) === 'last shelf S-3 11/2' && filingText(null) === '', 'filing wording');

// the function with a fake database
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true };
  if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true };
  return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler, outboxCalls = 0;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
const realFetch = globalThis.fetch;
globalThis.fetch = async url => { if (!String(url).includes('/functions/v1/telegram-outbox')) throw new Error('no network in tests: ' + url); outboxCalls++; return new Response('{}'); };
DB.rpc = { float_sync_list: [] };
DB.tables.symbol_float_hist = [
  hist('UPP', 1.2e6, 1.7e6), hist('UPP', 20e6, 31e6, NEW, null),
  hist('DWN', 12e6, 14e6), hist('DWN', 3e6, 14e6, NEW, null),
  hist('FLT', 10e6, 20e6), hist('FLT', 10.5e6, 22e6, NEW, null),
  hist('BIG', 100e6, 120e6), hist('BIG', 300e6, 400e6, NEW, null),
  hist('NEW', 5e6, 6e6, NEW, null),
];
DB.tables.price_live = [{ symbol: 'UPP', price: 0.8 }, { symbol: 'DWN', price: 6 }, { symbol: 'FLT', price: 3 }, { symbol: 'BIG', price: 250 }, { symbol: 'NEW', price: 2 }];
DB.tables.sp_dilution = [{ symbol: 'UPP', items: FILINGS }];
await import('../../supabase/functions/float-sync/index.ts');
const first = await (await handler(new Request('http://stub.invalid', { method: 'POST', headers: { 'x-cron-secret': 'x' } }))).json();
const sentTexts = () => (DB.tables.telegram_outbox || []).map(r => r.text);
ok(first.alerts === 2 && outboxCalls === 1 && sentTexts().length === 2, `function: 2 alerts queued and Telegram kicked once (${JSON.stringify(first)})`);
ok(sentTexts().some(t => t.startsWith('⚠ UPP shares out 1.7M → 31.0M') && t.includes('last offering 424B5 12/1')) && sentTexts().some(t => t.startsWith('🔥 DWN float 12.0M → 3.0M')), 'function: up and down texts, with the filing');
ok(!sentTexts().some(t => /FLT|BIG|NEW/.test(t)), 'function: nothing for under 25%, a $250 stock, or a first-ever row');
const second = await (await handler(new Request('http://stub.invalid', { method: 'POST', headers: { 'x-cron-secret': 'x' } }))).json();
ok(second.alerts === 0 && sentTexts().length === 2 && outboxCalls === 1, 'function: each change is alerted once only');
ok(DB.tables.symbol_float_hist.every(r => r.checked_at), 'function: every change is marked as checked');
globalThis.fetch = realFetch;

// the pop-up line
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const ROWS = { OMH: [hist('OMH', 1.2e6, 1697000), hist('OMH', 458020, 35311893, NEW)], DWN: [hist('DWN', 12e6, 14e6), hist('DWN', 3e6, 14e6, NEW)], NIL: [] };
for (const [type, name, options] of [[chromium, 'chromium desktop', { viewport: { width: 1400, height: 900 } }], [webkit, 'webkit iPhone', devices['iPhone 13']]]) {
  const browser = await type.launch(), ctx = await browser.newContext(options), errs = [];
  await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); } catch (_) {} }, SESSION);
  await ctx.route('**/*', route => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const symbol = (u.searchParams.get('symbol') || '').replace('eq.', '');
    if (p.endsWith('/symbol_float_hist')) return route.fulfill({ json: ROWS[symbol] || [] });
    if (p.endsWith('/sp_dilution')) return route.fulfill({ json: symbol === 'OMH' ? [{ items: FILINGS }] : [] });
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof _hpLoadFloat === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  const line = async symbol => {
    await page.evaluate(s => showHoverPopup(s), symbol);
    await page.waitForFunction(s => { const el = document.getElementById('hp-float'); return el?.dataset.sym === s && el.style.display === 'block'; }, symbol, { timeout: 10000 });
    return (await page.locator('#hp-float').innerText()).replace(/\s+/g, ' ');
  };
  const omh = await line('OMH');
  ok(omh === 'FLOAT / SHARES OUT Shares out 35.3M (+1,981% since Nov 16) · Float 458K float may be outdated · last offering 424B5 12/1', `${name}: pop-up line with the stale-float flag → ${omh}`);
  const dwn = await line('DWN');
  ok(dwn === 'FLOAT / SHARES OUT Shares out 14.0M · Float 3.0M (−75% since Nov 16)', `${name}: smaller float, no filing, no flag → ${dwn}`);
  await page.evaluate(() => showHoverPopup('NIL')); await page.waitForTimeout(400);
  ok(await page.locator('#hp-float').evaluate(el => el.style.display === 'none'), `${name}: no history → no line`);
  ok(!errs.length, `${name}: no page errors ${errs.join(' | ')}`);
  await browser.close();
}
srv.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
