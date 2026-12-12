// The XSP tab: the stored 2:00 PM light is the only light column (the old "Risk 2 PM" column is gone). Made-up rows.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const day = (d, extra = {}) => ({ d, spx_1400: 7500, spx_1555: 7485, spx_1600: 7472, xsp_1400: 750.6, xsp_1555: 747, xsp_1600: 745.4, spy_1400: 748.9, spy_1555: 749, spy_1600: 749.1,
  xsp_long: 745, xsp_short: 746, spx_long: 7470, spx_short: 7475, risk_score: 84, risk_light: 'green', risk_reason: 'calm and steady', ...extra });
const ROWS = [
  day('2026-12-08', { light_1400_xsp: 'green', cushion_1400_xsp_em: 2.1932, win_prob_1400_xsp: 0.951, reason_1400_xsp: '95% win chance · learned from 64 days · cushion 2.2× · for: steady trend', light_1400_spx: 'orange', cushion_1400_spx_em: 0.9, win_prob_1400_spx: 0.634, reason_1400_spx: '63% win chance · learned from 64 days · cushion 0.9× · against: VIX +9% since 10:00', light_1400_source: 'live', risk_at_1400: '2026-12-08T19:01:00Z' }),
  day('2026-12-07', { light_1400_xsp: 'yellow', cushion_1400_xsp_em: 1.6, reason_1400_xsp: 'x', light_1400_spx: 'green', cushion_1400_spx_em: null, reason_1400_spx: 'x', light_1400_source: 'backfill', risk_at_1400: '2026-12-10T10:00:00Z' }),
  day('2026-12-04', { risk_score: null, risk_light: null }),   // a day without the light yet
];
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`, browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [];
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (p.endsWith('/xsp_spx_days') && route.request().method() === 'GET') return route.fulfill({ json: ROWS });
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof xspInit === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.evaluate(() => goPage('xsp', null)); await page.waitForSelector('#xsp-table tbody tr', { timeout: 20000 });
  const heads = await page.locator('#xsp-table thead th').allTextContents();
  ok(heads[1].startsWith('2:00 PM light') && heads[2] === '2→4 PM' && !heads.some(t => t.includes('Risk')), `${tag}: one light column, labelled with the time — "${heads[1].replace(/\s*ⓘ$/, '')}"; no "Risk 2 PM"`);
  ok((await page.locator('#xsp-table th.xsp-light1400-head').getAttribute('title')).includes('never changed') && (await page.locator('#xsp-table th.xsp-light1400-head').getAttribute('title')).includes('learned from all finished past days'), `${tag}: the heading explains it is fixed at 2:00 PM and what red means`);
  const cell = d => page.locator(`#xsp-table tbody tr[data-d="${d}"] td.xsp-light1400`);
  ok((await cell('2026-12-08').innerText()).replace(/\s+/g, ' ') === 'XSP 🟢 95% 2.2× SPX 🟠 63% 0.9×', `${tag}: XSP and SPX each get their own light and cushion ("${(await cell('2026-12-08').innerText()).replace(/\s+/g, ' ')}")`);
  ok((await cell('2026-12-08').locator('div').nth(1).getAttribute('title')).includes('63% win chance · learned from 64 days') && (await cell('2026-12-08').locator('div').nth(1).getAttribute('title')).includes('against: VIX +9%') && !(await cell('2026-12-08').locator('div').nth(0).getAttribute('title')).includes('worked out'), `${tag}: hover gives the reason; a live day has no "worked out afterwards" note`);
  ok((await cell('2026-12-07').innerText()).replace(/\s+/g, ' ') === 'XSP 🟡 1.6× SPX 🟢' && (await cell('2026-12-07').locator('div').first().getAttribute('title')).includes('past day, worked out afterwards'), `${tag}: no cushion → just the light; a backfilled day says so on hover`);
  ok((await cell('2026-12-04').innerText()) === '—', `${tag}: a day without the light shows —`);
  ok((await page.locator('#xsp-table td.xsp-risk').count()) === 0, `${tag}: the old Risk cells are gone from every row`);
  const order = await page.locator('#xsp-table tbody tr[data-d="2026-12-08"] td').evaluateAll(tds => tds.slice(1, 3).map(td => td.className.trim()));
  ok(order.join() === 'xsp-light1400,xsp-2to4', `${tag}: cell order 2:00 PM light → 2→4 PM (${order})`);
  ok(await page.locator('#xsp-legend-btn').count() === 1 && (await page.locator('#xsp-table th.xsp-light1400-head #xsp-legend-btn').count()) === 1, `${tag}: the ⓘ legend button now sits in the 2:00 PM light heading`);
  await page.locator('#xsp-legend-btn').click();
  ok(await page.locator('#xsp-legend').isVisible() && (await page.locator('#xsp-legend').innerText()).includes('🔴 under 60% — skip') && (await page.locator('#xsp-legend').innerText()).includes('🟠 60–74% — trade with caution'), `${tag}: ⓘ still opens the legend`);
  // the 15-minute list under a row still spans the whole table
  await page.locator('#xsp-table tbody tr[data-d="2026-12-08"] .xsp-qbtn').click();
  ok(await page.locator('tr.xsp-q td').first().getAttribute('colspan') === '24', `${tag}: the 15-minute rows span all 24 columns`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
