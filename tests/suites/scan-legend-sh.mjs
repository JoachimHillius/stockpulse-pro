// Scan window Legend: the 'sh = shares' entry shows on Small stocks, Large caps and MAG 7+ (Live). Mocked data only; the clock is fixed; every outside request is answered locally.
// The entry explains the small number under REL. VOL / VOL. PACE.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const mk = (symbol, chg, score, o = {}) => ({ symbol, close: 100, chg, rv: 1.1, level: 1, step: 1.5, score, vol: 1e6, dollars: 1e8, odds: 40, d: '2026-12-08', ...o });
// the server order is by the move vs each stock's own step (NOT by %): NVDA, AMD, TSLA … AMD is the YES stock with the lowest change; AMZN has no change value;
// AVGO, ANT, MU, SNDK, SPCX, TSM are not in the answer at all (the page lists all 14)
const MAG_SERVER = [mk('NVDA', 0.4, 9), mk('AMD', -4.2, 8), mk('TSLA', 3.5, 7), mk('META', -0.3, 6), mk('MSFT', 1.2, 5), mk('AAPL', 1.2, 4), mk('AMZN', null, 3), mk('GOOGL', 0, 2)];
const MAG_EXPECT = 'TSLA,AAPL,MSFT,NVDA,GOOGL,META,AMD,AMZN,ANT,AVGO,MU,SNDK,SPCX,TSM';   // +3.5, +1.2 (AAPL before MSFT: A–Z), +0.4, 0, −0.3, −4.2, then no change A–Z
const LARGE_SERVER = [mk('LA', 5, 9), mk('LB', 3, 8), mk('LC', 1, 7), mk('LD', -2, 6)];   // LC and LD are the YES stocks

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [];
  await page.addInitScript(() => { try { localStorage.setItem('jr_eod_info', '1'); } catch (_) { /* phone: show the info and filters the test looks at */ } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  let magRows = MAG_SERVER;
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (m === 'POST' && p.includes('/rpc/')) {
      const name = p.split('/').pop(), body = JSON.parse(route.request().postData() || '{}');
      if (name === 'jr_big_live_scan') return route.fulfill({ json: body.p_list === 'mag' ? magRows : LARGE_SERVER });
      if (name === 'jr_eod_scan' && Array.isArray(body.p_syms) && body.p_syms.length === 14) return route.fulfill({ json: magRows });
      return route.fulfill({ json: [] });
    }
    if (m !== 'GET') return route.abort();
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit();
    CF.rows = [{ symbol: 'AMD', grp: 'mag' }, { symbol: 'LC', grp: 'large' }, { symbol: 'LD', grp: 'large' }].map(r => ({ ...r, valid_until: '2099-01-01T00:00:00Z' }));   // the High call flow YES stocks (AMD has the lowest change of the MAG 7+ rows)
    CF.at = Date.now() + 1e9;   // no reload of them
    WM.at = Date.now() + 1e9;   // keep the alert marks I set below
    [['NVDA', { meter_level: 2 }], ['META', { meter_level: 1, fifty_d: true }], ['AMD', { fifty_d: true }], ['MSFT', { fifty_d: true }], ['GOOGL', { meter_level: 3 }]].forEach(([s, o]) => WM.map.set(s, o)); });
  const order = () => page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].slice(1).map(r => r.querySelector('b')?.textContent.trim()).filter(Boolean));
  const yesCol = () => page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].slice(1).filter(r => /YES/.test(r.innerText)).map(r => r.querySelector('b').textContent.trim()));
  const settle = async () => { await page.waitForTimeout(700); };
  const want = /sh = shares — e\.g\. 2\.2M sh = 2\.2 million shares traded today so far/;
  for (const [tabName, args] of [['Small stocks', [null, 'live']], ['Large caps', ['large', 'live']], ['MAG 7+', ['mag', 'live']]]) {
    await page.evaluate(async a => { await jrEodScan(a[0], a[1]); }, args); await settle();
    const text = await page.evaluate(() => { const panel = document.querySelector('#jr-eod .lg-panel'); return panel ? panel.textContent : null; });   // the drop-down text counts even when it is folded
    ok(text !== null && want.test(text), `${tag}: ${tabName}: the Legend has the "sh = shares" entry`);
    await page.evaluate(() => { const lg = document.querySelector('#jr-eod .lg'); if (lg && !lg.classList.contains('open')) lg.querySelector('.lg-btn').click(); }); await settle();
    const visible = await page.evaluate(() => { const row = [...document.querySelectorAll('#jr-eod .lg-row')].find(r => /sh = shares/.test(r.textContent)); if (!row) return false; const b = row.getBoundingClientRect(); return b.width > 0 && b.height > 0; });
    ok(visible, `${tag}: ${tabName}: the entry is visible when the Legend is open`);
    await page.evaluate(() => { const lg = document.querySelector('#jr-eod .lg.open'); if (lg) lg.querySelector('.lg-btn').click(); });   // close it again so the next tab starts the same way
  }
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
