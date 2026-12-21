// STEP 293: a stock listed only for its volume carries the "↓ high volume" / "high volume" chip in the WHY column, and keeps the database's order.
// Fake Supabase routes, made-up stocks, no real keys.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const row = (symbol, o = {}) => ({ symbol, close: 0.2, chg: 12, vol: 3.78e6, rv: 3, dollars: 756000, cl: 0.9, runner: 0, spikes: 0, score: 50, d: TODAY, sess: 'pre-market', ...o });

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) {
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }), errs = [], calls = [];
  await ctx.addInitScript(s => localStorage.setItem('sp-auth', JSON.stringify(s)), SESSION);
  const rows = [row('UPMOVE', { chg: 12, hv: false }), row('FLATVOL', { chg: 0, hv: true }), row('FALLVOL', { chg: -24, hv: true })]
    .concat(Array.from({ length: 900 }, (_, i) => row('Z' + String.fromCharCode(65 + Math.floor(i / 676), 65 + Math.floor(i / 26) % 26, 65 + i % 26), { chg: -1, hv: true })));
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (p.endsWith('/rpc/jr_live_scan')) { calls.push(JSON.parse(route.request().postData() || '{}')); return route.fulfill({ json: rows }); }
    if (p.endsWith('/jr_eod_snaps') && route.request().method() === 'POST') return route.fulfill({ status: 201, json: [{ scanned_at: new Date().toISOString() }] });
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message)); await page.goto(BASE + '/');
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.evaluate(() => jrEodScan('small', 'live'));
  await page.waitForFunction(() => document.querySelector('#jr-eod')?.textContent.includes('FALLVOL'), null, { timeout: 30000 });
  const chips = await page.evaluate(() => ['UPMOVE', 'FLATVOL', 'FALLVOL'].map(s => {
    const tr = [...document.querySelectorAll('#jr-eod tr')].find(t => t.querySelector('b')?.textContent === s);
    return tr ? [...tr.querySelectorAll('td span')].map(x => x.textContent).filter(t => t.includes('high volume')).join() : null;
  }));
  ok(chips[0] === '' && chips[1] === 'high volume' && chips[2] === '↓ high volume', `${bn}: chip only on the volume rows, arrow only when down (${JSON.stringify(chips)})`);
  const order = await page.evaluate(() => { const t = document.querySelector('#jr-eod').textContent; return ['UPMOVE', 'FLATVOL', 'FALLVOL'].map(s => t.indexOf(s)); });
  ok(order[0] < order[1] && order[1] < order[2], `${bn}: the order from the database is kept (movers first)`);
  ok(calls[0]?.p_n === 1000, `${bn}: Small stocks asks for up to 1000 rows (${calls[0]?.p_n})`);
  const ms = await page.evaluate(() => { const a = performance.now(); jrEodRender(); document.body.offsetHeight; return Math.round(performance.now() - a); });
  ok(ms < 3000, `${bn}: 903 rows redraw in ${ms} ms`);
  ok(errs.length === 0, `${bn}: no page errors (${errs.join(' | ')})`);
  await browser.close();
}
srv.close(); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
