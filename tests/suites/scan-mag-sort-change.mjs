// MAG 7+ tab of the Scan window: highest % change on top, whatever the server order or the High call flow YES stocks.
// Large caps keeps its YES-first order. Mocked data only (made-up numbers); the clock is fixed; every outside request is answered locally.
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

  // ── MAG 7+ · Live ──
  await page.evaluate(async () => { await jrEodScan('mag', 'live'); }); await settle();
  let got = (await order()).join();
  ok(got === MAG_EXPECT, `${tag}: MAG 7+ Live: strictly by change, highest first; no change last, ties A–Z → ${got}`);
  ok(/headline/.test('headline') && /ordered by today.s change, highest first/i.test(await page.evaluate(() => document.getElementById('jr-eod').innerText)), `${tag}: the header says the list is ordered by today's change, highest first`);
  const yes = await yesCol();
  const heads = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl th')].map(t => t.textContent.trim()));   // STEP 317: the old High call flow column is gone from this tab
  ok(heads.includes('Today / Open / Close') && !heads.includes('High call flow') && !yes.length && got.indexOf('AMD') > got.indexOf('META'), `${tag}: MAG 7+ has the Today / Open / Close column, no call-flow YES (${yes}), AMD (−4.2%) is not on top`);
  const changes = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].slice(1).map(r => r.children[4]?.innerText.trim()));
  ok(changes.slice(0, 7).join() === '+3.5%,+1.2%,+1.2%,+0.4%,0%,-0.3%,-4.2%' && changes.slice(7).every(c => c === '—'), `${tag}: the Change column reads +3.5, +1.2, +1.2, +0.4, 0, −0.3, −4.2, then — (${changes.slice(0, 8).join(' ')})`);
  // Rescan keeps the rule even if the server order changes
  magRows = [...MAG_SERVER].reverse();
  await page.locator('button', { hasText: '↻ Rescan' }).click(); await settle();
  ok((await order()).join() === MAG_EXPECT, `${tag}: after Rescan (server order reversed) the order is the same`);
  // search
  await page.fill('#jr-eod-q', 'M'); await settle();
  const sub = s => MAG_EXPECT.split(',').filter(x => x.includes(s));
  ok((await order()).join() === sub('M').join(), `${tag}: search "M": same rule on the matches → ${(await order()).join()}`);
  await page.fill('#jr-eod-q', ''); await settle();
  // alert chip 50-50 (META, AMD, MSFT) and Meter (NVDA, META, GOOGL)
  await page.locator('#jr-eod button', { hasText: /50-50/ }).first().evaluate(el => el.click()); await settle();
  ok((await order()).join() === 'MSFT,META,AMD', `${tag}: chip 50-50: MSFT, META, AMD in change order (${(await order()).join()})`);
  await page.locator('#jr-eod button', { hasText: /Meter/ }).first().evaluate(el => el.click()); await settle();
  ok((await order()).join() === 'NVDA,GOOGL,META', `${tag}: chip Meter: NVDA, GOOGL, META in change order (${(await order()).join()})`);
  await page.locator('#jr-eod button', { hasText: /^All$/ }).first().evaluate(el => el.click()); await settle();
  ok((await order()).join() === MAG_EXPECT, `${tag}: chip All: full list again, same order`);

  // ── MAG 7+ · Last close: same rule ──
  magRows = [mk('MU', 2.2, 1), mk('NVDA', -1, 9), mk('TSM', 2.2, 5), mk('AMD', -6, 8), mk('SNDK', null, 2)];
  await page.evaluate(async () => { await jrEodScan(null, 'close', true); }); await settle();
  got = (await order()).join();
  ok(got === 'MU,TSM,NVDA,AMD,AAPL,AMZN,ANT,AVGO,GOOGL,META,MSFT,SNDK,SPCX,TSLA', `${tag}: MAG 7+ Last close: same rule (ties A–Z, no change last A–Z) → ${got}`);
  await page.evaluate(async () => { await jrEodScan(null, 'live'); }); await settle();
  await page.evaluate(() => { const E = JR.eod; E.sel = new Set(); });

  // ── Large caps: still YES first, then the server order ──
  await page.evaluate(async () => { await jrEodScan('large', 'live'); }); await settle();
  const large = (await order()).join();
  ok(large === 'LC,LD,LA,LB', `${tag}: Large caps keeps YES first, then its own order → ${large}`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
