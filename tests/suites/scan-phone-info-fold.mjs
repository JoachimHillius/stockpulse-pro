// Phone only: "Show info & filters" folds the description, legend, filters and Single Pattern box in the Scan window.
// Mocked data only (made-up tickers); the clock is fixed; every outside request is blocked.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-09T17:00:00Z';

async function run(bt, name, phone) {
  const browser = await bt.launch(); const ctx = await browser.newContext(phone ? { ...devices['iPhone 13'], defaultBrowserType: undefined } : { viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
  page.setDefaultTimeout(8000); const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.startsWith('localhost') || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (u.pathname.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (u.pathname.includes('/rpc/') || m === 'GET') return route.fulfill({ json: [] });
    return route.abort();
  });
  await page.clock.install({ time: new Date(NOW) });
  const boot = async () => {
    await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 }); await page.clock.resume();
    await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; await jrInit(); JR.eod = jrEodState(); JR.eod.mode.small = 'live'; JR.eod.tab = 'small'; JR.eod.data[jrEodKey()] = { at: Date.now(), d: '2026-12-09', rows: [{ symbol: 'AAAA', close: 2.1, chg: 12.5, rv: 3.2, dollars: 1500000, d: '2026-12-09', sess: 'REG' }] }; await jrEodScan('small', 'live'); });
    await page.waitForSelector('#jr-eod-tbl');
  };
  const snap = () => page.evaluate(() => { const m = document.getElementById('jr-eod'), wrap = m.firstElementChild, btn = m.querySelector('.eod-infobtn');
    return { btn: btn ? btn.textContent.trim() : null, shown: [...m.querySelectorAll('.eod-info')].map(e => e.offsetParent !== null), side: wrap.scrollWidth - wrap.clientWidth, pos: document.getElementById('jr-eod-tbl').getBoundingClientRect().top }; });
  await boot();
  let s = await snap();
  if (!phone) {
    ok(!s.btn && s.shown.every(Boolean) && s.side === 0, `${name} desktop: no button, everything shown, no sideways scroll`);
  } else {
    ok(s.btn === '▾ Show info & filters' && s.shown.every(x => !x), `${name} phone: starts minimized`);
    ok(s.side === 0, `${name} phone: window does not scroll sideways (tab strip fits)`);
    ok(await page.evaluate(() => ['Small stocks', 'Large caps', 'MAG 7+', 'ETFs'].every(t => [...document.querySelectorAll('#jr-eod .eod-tabs button')].some(b => b.textContent.includes(t) && b.getBoundingClientRect().right <= innerWidth))), `${name} phone: all four tabs visible`);
    const minTop = s.pos;
    await page.click('.eod-infobtn'); s = await snap();
    ok(s.btn === '▴ Hide info & filters' && s.shown.every(Boolean) && s.side === 0 && s.pos > minTop, `${name} phone: expanded shows everything, nothing cut off`);
    await page.evaluate(() => jrEodScan(null, null, true, true)); await page.waitForTimeout(400); s = await snap();
    ok(s.btn === '▴ Hide info & filters' && s.shown.every(Boolean), `${name} phone: expanded survives a refresh`);
    await page.reload(); await boot(); s = await snap();
    ok(s.btn === '▴ Hide info & filters', `${name} phone: choice survives a page reload`);
    await page.click('.eod-infobtn'); await page.evaluate(() => jrLiveFSet('chg', 8)); await page.waitForTimeout(400); s = await snap();
    ok(s.btn === '▾ Show info & filters (1 active)' && s.shown.every(x => !x), `${name} phone: minimized control shows the changed filter`);
    ok(await page.evaluate(() => jrLiveF('small').chg === 8 && document.querySelector('.jr-seg') !== null), `${name} phone: hidden filter keeps its value`);
    await page.evaluate(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }); jrEodRender(); });
    ok((await snap().catch(() => ({}))).btn !== undefined && !errs.length, `${name} phone: blocked storage does not break it`);
  }
  ok(!errs.length, `${name}: no page errors ${errs.join(' | ')}`);
  await browser.close();
}
for (const [bt, n] of [[chromium, 'chromium'], [webkit, 'webkit']]) { await run(bt, n + ' 390', true); await run(bt, n + ' 1440', false); }
srv.close(); process.exit(fails ? 1 : 0);
