import { chromium, webkit, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
import { xspStrikes, spxStrikes, alertText } from '../../supabase/functions/xsp-spx/rules.js';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };

// STEP 136: strike rules (made-up prices)
const pair = s => `${s.long}/${s.short}`;
ok(pair(xspStrikes(750.60)) === '745/746', 'XSP 750.60 → 745/746');
ok(pair(xspStrikes(751)) === '746/747', 'XSP exactly on a strike');
ok(pair(spxStrikes(7500)) === '7470/7475', 'SPX 7500 → 7470/7475');
ok(pair(spxStrikes(7800)) === '7770/7775', 'SPX 7800 → 7770/7775');
ok(pair(spxStrikes(7797)) === '7765/7770', 'SPX 7797 → 7765/7770');
ok(alertText({ xsp: 750.6, spx: 7500, spy: 748.9 }) === 'XSP/SPX 2:00 PM — XSP 750.60 → 745 / 746 · SPX 7,500.00 → 7470 / 7475 · SPY 748.90', 'Telegram text');

const row = (d, x, s, extra = {}) => ({ d, spx_1400: 7500, spx_1555: s[0], spx_1600: s[1], xsp_1400: 750.6, xsp_1555: x[0], xsp_1600: x[1], spy_1400: 748.9, spy_1555: 749, spy_1600: 749.1, xsp_long: 745, xsp_short: 746, spx_long: 7470, spx_short: 7475, xsp_entry: null, spx_entry: null, strikes_edited: false, note: null, source: 'backfill', ...extra });
const FIX = () => [row('2026-12-08', [747, 745.4], [7485, 7472], { xsp_entry: 0.8, spx_entry: 4 }), row('2026-12-07', [744, 746], [7465, 7475])];

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`, browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], writes = [];
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (!p.endsWith('/xsp_spx_days')) return route.fulfill({ json: [] });
    if (m === 'GET') return route.fulfill({ json: FIX() });
    writes.push({ m, d: u.searchParams.get('d'), body: JSON.parse(route.request().postData() || '{}') });
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof xspInit === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.evaluate(() => goPage('xsp', null)); await page.waitForSelector('#xsp-table tbody tr', { timeout: 20000 });
  const math = await page.evaluate(() => [xspResult(747, 745, 746, 0.8), xspResult(745.4, 745, 746, 0.8), xspResult(744, 745, 746, 0.8), xspResult(7485, 7470, 7475, 4), xspResult(746, 745, 746, null)].map(x => `${x.status} ${x.value} ${x.pnl}`));
  ok(JSON.stringify(math) === JSON.stringify(['FULL 1 20', 'PARTIAL 0.4 -40', 'WORTHLESS 0 -80', 'FULL 5 100', 'FULL 1 null']), `${tag}: status and P&L math ${JSON.stringify(math)}`);
  const text = sel => page.locator(sel).innerText().then(t => t.replace(/\s+/g, ' '));
  const heads = await page.locator('#xsp-table th').count(), first = await page.locator('#xsp-table tbody tr').first().getAttribute('data-d');
  ok(heads === 18 && first === '2026-12-08', `${tag}: 18 columns, newest first (${heads}, ${first})`);
  let totals = await text('#xsp-totals');
  ok(totals.includes('2 days') && totals.includes('XSP — 3:55: 1 FULL / 0 PARTIAL / 1 WORTHLESS · P&L +$20.00') && totals.includes('4:00: 1 FULL / 1 PARTIAL / 0 WORTHLESS · P&L −$40.00') && totals.includes('P&L +$100.00') && totals.includes('P&L −$200.00'), `${tag}: totals count every day, P&L only days with an entry: ${totals}`);

  const field = (d, f) => page.locator(`#xsp-table input[data-d="${d}"][data-f="${f}"]`);
  const edit = async (d, f, v) => { await field(d, f).fill(v); await field(d, f).dispatchEvent('change'); await page.waitForTimeout(300); };
  await edit('2026-12-08', 'xsp_long', '746');
  ok((await field('2026-12-08', 'xsp_short').inputValue()) === '747' && writes.at(-1)?.body.strikes_edited === true && writes.at(-1)?.d === 'eq.2026-12-08', `${tag}: editing a strike moves the other one and is saved`);
  let line = await text('#xsp-table tbody tr[data-d="2026-12-08"]');
  ok(line.includes('FULL / WORTHLESS') && line.includes('+$20.00 / −$80.00'), `${tag}: strike edit recalculates status and P&L: ${line}`);
  await edit('2026-12-07', 'spx_entry', '3');
  totals = await text('#xsp-totals');
  ok(writes.at(-1)?.body.spx_entry === 3 && totals.includes('P&L −$200.00') && totals.includes('4:00: 1 FULL / 1 PARTIAL'), `${tag}: entry is saved and totals follow: ${totals}`);
  const count = writes.length;
  await edit('2026-12-07', 'spx_long', 'abc');
  ok(writes.length === count && (await field('2026-12-07', 'spx_long').inputValue()) === '7470', `${tag}: junk input is not saved`);
  if (label === 'iPhone') ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${tag}: table scrolls inside its box`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await page.screenshot({ path: OUT + `xsp-${bn}-${label}.png` });
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
