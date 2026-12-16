// ETFs tab of the Scan window (STEP 270): columns, leverage chips, Underlying column, sort, filters, clicks, Scan box, auto refresh.
// Mocked data only (made-up numbers); the clock is fixed; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const mk = (symbol, chg, o = {}) => ({ symbol, close: 25, chg, rv: 1.4, score: 50, vol: 2e6, dollars: 5e7, sess: 'regular', d: '2026-12-09', name: symbol + ' fund', ...o });
// server order is deliberately NOT by change; the page must sort highest first. NOCHG has no change value.
const ETF_ROWS = [
  mk('BULLA', 4.1, { leverage: 2, direction: 'bull', underlying: 'AAPL', und_chg: 2.0, kind: 'single' }),
  mk('BEARB', -6.5, { leverage: -2, direction: 'bear', underlying: 'TSLA', und_chg: 3.2, kind: 'single' }),
  mk('TRIPC', 12.3, { leverage: 3, direction: 'bull', underlying: 'NVDA', und_chg: 4.1, kind: 'single' }),
  mk('NOCHG', null, { leverage: 2, direction: 'bull', underlying: 'MSFT', und_chg: null, kind: 'single' }),
  mk('INDXD', 1.2, { leverage: -3, direction: 'bear', underlying: 'SPY', und_chg: -0.4, kind: 'index' }),
  mk('CRUDE', -0.5, { leverage: 2, direction: 'bull', underlying: 'Crude Oil', und_chg: null, kind: 'index' }),
];
const EXPECT_ORDER = 'TRIPC,BULLA,INDXD,CRUDE,BEARB,NOCHG';

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [], calls = [];
  await page.addInitScript(() => { try { localStorage.setItem('jr_eod_info', '1'); } catch (_) { /* phone: show the info and filters the test looks at */ } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (m === 'POST' && p.includes('/rpc/')) {
      const name = p.split('/').pop(), body = JSON.parse(route.request().postData() || '{}');
      calls.push({ name, body });
      if (name === 'etf_live_scan') return route.fulfill({ json: Array.isArray(body.p_syms) ? ETF_ROWS.filter(r => body.p_syms.includes(r.symbol)) : ETF_ROWS });
      if (name === 'etf_eod_scan') return route.fulfill({ json: (Array.isArray(body.p_syms) ? ETF_ROWS.filter(r => body.p_syms.includes(r.symbol)) : ETF_ROWS).map(r => ({ ...r, sess: null })) });
      return route.fulfill({ json: [] });
    }
    if (m !== 'GET') return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); try { localStorage.removeItem('sp_live_filters_etf'); } catch (_) {} });
  const settle = async () => { await page.waitForTimeout(700); };
  const order = () => page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr[data-etf]')].map(r => r.dataset.etf));
  const lastCall = name => [...calls].reverse().find(c => c.name === name);
  const cell = (sym, n) => page.evaluate(([s, i]) => document.querySelector(`#jr-eod-tbl tr[data-etf="${s}"]`).children[i].innerText.trim(), [sym, n]);

  await page.evaluate(async () => { await jrEodScan('etf', 'live'); }); await settle();
  const tabs = await page.evaluate(() => [...document.querySelectorAll('#jr-eod [data-eod-drag] button')].map(b => b.innerText.replace(/\s+/g, ' ').trim()));
  ok(tabs.some(t => /^ETFs/.test(t)) && /Small stocks.*Large caps.*MAG 7\+.*ETFs/.test(tabs.join('|')), `${tag}: the ETFs tab sits after Small stocks / Large caps / MAG 7+ (${tabs.join(' | ')})`);
  const heads = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr:first-child th')].map(t => t.innerText.trim()));
  ok(heads.join().toLowerCase() === ',#,ticker,price,change,underlying,rel. vol,$ traded,why,score,', `${tag}: columns are the Large caps ones plus Underlying (${heads.join(' / ')})`);
  ok(!/high call flow/i.test(heads.join()), `${tag}: no High call flow column`);
  const got = (await order()).join();
  ok(got === EXPECT_ORDER, `${tag}: sorted by % change, highest first, no change last → ${got}`);
  const lc = lastCall('etf_live_scan');
  ok(lc && lc.body.p_chg_mode === 'both' && lc.body.p_chg === 2 && lc.body.p_min_dollars === 1000000, `${tag}: first Live scan sends Both ±2% · $1M (${JSON.stringify(lc && lc.body)})`);
  ok(!calls.some(c => c.name === 'jr_live_scan' || c.name === 'jr_big_live_scan'), `${tag}: the ETF tab never calls the stock scans`);

  // chips
  const chips = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#jr-eod-tbl tr[data-etf]')].map(r => { const c = r.querySelector('.etf-chip'); return [r.dataset.etf, c ? [c.textContent.trim(), c.classList.contains('etf-bull') ? 'bull' : 'bear', getComputedStyle(c).color] : null]; })));
  ok(chips.BULLA[0] === '2x Bull' && chips.BULLA[1] === 'bull', `${tag}: 2x Bull chip (${chips.BULLA})`);
  ok(chips.BEARB[0] === '2x Bear' && chips.BEARB[1] === 'bear', `${tag}: 2x Bear chip (${chips.BEARB})`);
  ok(chips.TRIPC[0] === '3x Bull' && chips.INDXD[0] === '3x Bear', `${tag}: 3x chips (${chips.TRIPC[0]}, ${chips.INDXD[0]})`);
  ok(chips.BULLA[2] !== chips.BEARB[2], `${tag}: bull and bear chips have different colors`);

  // underlying column
  ok(/AAPL/.test(await cell('BULLA', 5)) && /\+2(\.0)?%/.test(await cell('BULLA', 5)), `${tag}: Underlying shows AAPL and its +2% (${await cell('BULLA', 5)})`);
  ok(/SPY/.test(await cell('INDXD', 5)) && /-0\.4%/.test(await cell('INDXD', 5)), `${tag}: index ETF shows SPY and −0.4% (${await cell('INDXD', 5)})`);
  const crude = await cell('CRUDE', 5);
  ok(/Crude Oil/.test(crude) && !/%/.test(crude), `${tag}: a plain-name underlying shows the name and no % (${crude})`);
  const undColor = await page.evaluate(() => { const r = document.querySelector('tr[data-etf="INDXD"] .etf-und-chg'); return r.className; });
  ok(/jr-neg/.test(undColor), `${tag}: a falling underlying is shown red`);
  ok(await page.evaluate(() => document.querySelector('tr[data-etf="BULLA"] input[type=checkbox]') === null), `${tag}: no list checkbox on ETF rows`);

  // clicks: underlying opens its chart, the row's Chart opens the ETF
  await page.evaluate(() => { window.__opened = []; window.jcOpenFull = s => window.__opened.push(s); });
  await page.locator('tr[data-etf="BULLA"] .etf-und').click();
  await page.locator('tr[data-etf="BULLA"] button', { hasText: 'Chart' }).click();
  const opened = await page.evaluate(() => window.__opened);
  ok(opened.join() === 'AAPL,BULLA', `${tag}: underlying click opens AAPL, Chart button opens the ETF → ${opened}`);

  // filters
  const press = async (txt) => { await page.locator('#jr-eod .jr-seg button', { hasText: txt }).first().click(); await settle(); };
  await press('Up'); ok(lastCall('etf_live_scan').body.p_chg_mode === 'up', `${tag}: Up sends p_chg_mode up`);
  await press('Down'); ok(lastCall('etf_live_scan').body.p_chg_mode === 'down', `${tag}: Down sends down`);
  await press('Any'); ok(lastCall('etf_live_scan').body.p_chg_mode === 'any', `${tag}: Any sends any`);
  await press('Both'); ok(lastCall('etf_live_scan').body.p_chg_mode === 'both', `${tag}: Both sends both`);
  await page.locator('#jr-eod .jr-seg button', { hasText: '$5M' }).click(); await settle();
  ok(lastCall('etf_live_scan').body.p_min_dollars === 5000000, `${tag}: $5M sends p_min_dollars 5000000`);
  ok(await page.evaluate(() => !/Shares/.test(document.getElementById('jr-eod').innerText.split('\n').filter(l => /^Change|^Shares/.test(l)).join(' '))), `${tag}: no Shares row (same as Large caps)`);
  ok(await page.evaluate(() => !!localStorage.getItem('sp_live_filters_etf') && !localStorage.getItem('sp_live_filters_large')), `${tag}: filters are saved under their own key`);
  await page.locator('#jr-eod button', { hasText: 'Reset' }).click(); await settle();
  ok(lastCall('etf_live_scan').body.p_min_dollars === 1000000, `${tag}: Reset goes back to $1M`);

  // Rescan, auto refresh
  const before = calls.filter(c => c.name === 'etf_live_scan').length;
  await page.locator('button', { hasText: '↻ Rescan' }).click(); await settle();
  ok(calls.filter(c => c.name === 'etf_live_scan').length === before + 1, `${tag}: Rescan runs the ETF scan again`);
  await page.clock.fastForward(61000); await settle();
  ok(calls.filter(c => c.name === 'etf_live_scan').length >= before + 2, `${tag}: the 60-second auto refresh runs the ETF scan`);

  // Scan box
  await page.fill('#jr-eod-sym', 'BEARB, TRIPC'); await page.locator('button', { hasText: /^Scan$/ }).click(); await settle();
  const sc = lastCall('etf_live_scan');
  ok(Array.isArray(sc.body.p_syms) && sc.body.p_syms.join() === 'BEARB,TRIPC' && lastCall('etf_eod_scan').body.p_syms.length === 2, `${tag}: Scan box asks both ETF scans for the typed tickers`);
  ok(await page.evaluate(() => document.querySelectorAll('#jr-eod-scanned tr[data-etf]').length === 4), `${tag}: Scan box shows a live and a close row for each`);
  ok(!calls.some(c => c.name === 'jr_live_scan' || c.name === 'jr_eod_scan'), `${tag}: the Scan box on this tab never calls the stock scans`);

  // Last close
  await page.evaluate(async () => { await jrEodScan(null, 'close'); }); await settle();
  ok(lastCall('etf_eod_scan') != null && (await order()).join() === EXPECT_ORDER, `${tag}: Last close uses etf_eod_scan, same sort → ${(await order()).join()}`);

  // other tabs still ask for stocks only
  await page.evaluate(async () => { await jrEodScan('large', 'live'); }); await settle();
  ok(calls.some(c => c.name === 'jr_big_live_scan') && (await order()).length === 0, `${tag}: Large caps still uses its own scan and shows no ETF rows`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
