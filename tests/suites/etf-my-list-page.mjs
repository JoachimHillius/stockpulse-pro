// STEP 330: "My leveraged ETFs" on the ETFs tab — fold + memory, 19 stocks / 78 funds, bull / bear chips, ONE live call + ONE close call, last-close fallback, a failed load, the 60-second refresh, no grey text in dark and light.
// Mocked data only (made-up prices); the clock is fixed; every outside request is answered locally.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const row = (symbol, o) => ({ symbol, close: 12.34, chg: 3.2, vol: 1e6, rv: 1.1, dollars: 1e7, score: 20, sess: 'regular', d: '2026-12-09', name: symbol + ' fund', leverage: 2, direction: 'bull', underlying: 'NVDA', kind: 'x', und_px: 150.25, und_chg: 1.2, ...o });
const LIVE = [row('NVDL'), row('NVD', { leverage: -1, direction: 'bear', chg: -1.5 }), row('TSLL', { underlying: 'TSLA', und_px: 250.5, und_chg: -0.4 }), row('TSLQ', { leverage: -2, direction: 'bear', underlying: 'TSLA', und_px: 250.5, und_chg: -0.4 })];
const BEARS = new Set('NVD NVDQ NVDS NVDD MUD AAPD AMDD TSLQ TSLZ TSDD TSLS METD MSFD AMZD MSTZ SMST SNDQ GGLS PLTZ PLTD LITZ SSPC SPCQ SPCG SNK LOFD ANS'.split(' '));
const eodRow = (symbol, o) => row(symbol, { direction: BEARS.has(symbol) ? 'bear' : 'bull', leverage: BEARS.has(symbol) ? -2 : 2, sess: null, d: '2026-12-08', close: 5.5, chg: -2.1, und_px: 99.5, und_chg: 0.8, ...o });
let liveCalls = [], eodCalls = [], liveFail = false, eodFail = false;

async function run(bt, bname) {
  const browser = await bt.launch();
  const open = async (failFirst = false) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage(), errs = []; page.setDefaultTimeout(10000);
    page.on('pageerror', e => errs.push(e.message));
    liveCalls = []; eodCalls = []; liveFail = failFirst; eodFail = false;
    await page.route('**/*', async route => {
      const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
      if (u.hostname.startsWith('localhost') || ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com'].includes(u.hostname)) return route.continue();
      if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
      if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
      if (m === 'POST' && p.includes('/rpc/')) {
        const name = p.split('/').pop(), body = JSON.parse(route.request().postData() || '{}');
        if (name === 'etf_live_scan') {
          if (!body.p_syms || body.p_syms.length < 70) return route.fulfill({ json: [row('TQQQ', { leverage: 3, underlying: 'QQQ' })] });   // the tab's own list
          liveCalls.push(body); return liveFail ? route.fulfill({ status: 500, json: { message: 'boom' } }) : route.fulfill({ json: LIVE });
        }
        if (name === 'etf_eod_scan') {
          if (!body.p_syms || body.p_syms.length < 40) return route.fulfill({ json: [eodRow('TQQQ')] });
          eodCalls.push(body); return eodFail ? route.fulfill({ status: 500, json: { message: 'eod boom' } }) : route.fulfill({ json: body.p_syms.filter(s => s !== 'AIL').map(s => eodRow(s, s.startsWith('MU') ? { underlying: 'MU' } : {})) });
        }
        return route.fulfill({ json: [] });
      }
      return route.fulfill({ json: m === 'GET' ? [] : {} });
    });
    await page.clock.install({ time: new Date(NOW) });
    await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
    await page.clock.resume();
    await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; try { localStorage.removeItem('jr_fold_myetf'); } catch (_) {} await jrInit(); window.jcOpenFull = s => { window.__opened = s; }; });
    await page.evaluate(async () => { await jrEodScan('etf', 'live'); });
    return { ctx, page, errs };
  };
  let { ctx, page, errs } = await open();
  await page.waitForSelector('#jr-myetf .me-chip');
  const info = await page.evaluate(() => { const b = document.getElementById('jr-myetf'), sc = document.querySelector('.eod-scroll');
    const order = [...document.querySelectorAll('#jr-myetf .me-row')].map(r => r.dataset.stock);
    const nv = [...document.querySelectorAll('.me-row[data-stock="NVDA"] .me-chip')].map(c => c.dataset.sym + ':' + c.dataset.dir);
    return { head: b.querySelector('.jr-fold-head').innerText.replace(/\s+/g, ' ').trim(), rows: order, chips: b.querySelectorAll('.me-chip').length, nv, fut: b.querySelector('.me-fut').innerText, noneIntc: [...document.querySelectorAll('.me-row[data-stock="INTC"] .me-grp')].map(g => g.dataset.grp + '=' + g.innerText.replace(/\s+/g, ' ')),
      before: !!(b.compareDocumentPosition(document.getElementById('jr-eod-tbl')) & Node.DOCUMENT_POSITION_FOLLOWING), noScroll: sc.scrollWidth <= sc.clientWidth + 1, text: b.innerText };
  });
  ok(/^▾ My leveraged ETFs · 19 stocks · 78 funds$/.test(info.head), `${bname}: header "${info.head}" (open by default)`);
  ok(info.rows.length === 19 && info.rows.join() === 'NVDA,MU,AAPL,AMD,TSLA,META,MSFT,AMZN,MSTR,SNDK,GOOGL,PLTR,INTC,MRVL,LITE,SPCX,IREN,CRWV,ANT' && info.chips === 78, `${bname}: 19 stocks in the given order, 78 fund chips (${info.rows.length} / ${info.chips})`);
  ok(info.nv.join() === 'NVDL:bull,NVDU:bull,NVDX:bull,NVD:bear,NVDQ:bear,NVDS:bear,NVDD:bear', `${bname}: NVDA chips in the list's order, bull then bear (${info.nv.join(' ')})`);
  ok(/Futures \(names only, no data\): BTX26 Bitcoin · DXH26 US Dollar Index/.test(info.fut), `${bname}: the futures line has names only`);
  ok(info.noneIntc.some(x => /^bear=.*none$/.test(x)), `${bname}: INTC has no bear funds → "none" (${info.noneIntc.join(' | ')})`);
  ok(info.before && info.noScroll, `${bname}: the section sits above the ranked list and nothing scrolls sideways at 1280 px`);
  ok(liveCalls.length === 1 && liveCalls[0].p_n === 100 && liveCalls[0].p_syms.length === 78 && eodCalls.length === 1 && eodCalls[0].p_n === 100 && eodCalls[0].p_syms.length === 74 && !LIVE.some(l => eodCalls[0].p_syms.includes(l.symbol)), `${bname}: ONE live call (78 funds) and ONE close call (only the 74 without a live quote)`);
  const chips = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#jr-myetf .me-chip')].map(c => [c.dataset.sym, c.innerText.replace(/\s+/g, ' ')])));
  ok(/^NVDL 2x \$12\.34 \+3\.2%$/.test(chips.NVDL) && /^NVD −1x \$12\.34 -1\.5%$/.test(chips.NVD) && /^TSLQ −2x /.test(chips.TSLQ), `${bname}: leverage tags come from the database (NVDL "${chips.NVDL}", NVD "${chips.NVD}", TSLQ "${chips.TSLQ}")`);
  ok(/^NVDU 2x \$5\.50 -2\.1% close 12\/8$/.test(chips.NVDU) && /^AIL no data$/.test(chips.AIL), `${bname}: a fund without a live quote shows its last close with a "close 12/8" tag; one with nothing says "no data" (${chips.NVDU} / ${chips.AIL})`);
  const stocks = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#jr-myetf .me-stock')].map(c => [c.dataset.sym, c.innerText.replace(/\s+/g, ' ')])));
  ok(/^NVDA \$150\.25 \+1\.2%$/.test(stocks.NVDA) && /^TSLA \$250\.50 -0\.4%$/.test(stocks.TSLA) && /^MU \$99\.50 \+0\.8% close 12\/8$/.test(stocks.MU), `${bname}: the stock's own price and % (live, or last close with the tag): ${stocks.NVDA} | ${stocks.TSLA} | ${stocks.MU}`);
  await page.click('#jr-myetf .me-chip[data-sym="TSLL"]');
  ok(await page.evaluate(() => window.__opened) === 'TSLL', `${bname}: clicking a chip opens that ticker's chart`);
  await page.click('#jr-myetf .me-stock[data-sym="AMD"]');
  ok(await page.evaluate(() => window.__opened) === 'AMD', `${bname}: clicking the stock opens its chart`);
  const borders = await page.evaluate(() => { const g = s => getComputedStyle(document.querySelector(`#jr-myetf .me-chip[data-sym="${s}"]`)); return [g('NVDL').borderTopColor, g('NVD').borderTopColor, getComputedStyle(document.documentElement).getPropertyValue('--green').trim(), getComputedStyle(document.documentElement).getPropertyValue('--red').trim()]; });
  ok(borders[0] !== borders[1], `${bname}: bull and bear chips have different border colours (${borders.slice(0, 2)})`);

  // contrast / no grey, dark and light
  const CHECK = `(() => {
    const parse = c => { const m = c.match(/rgba?\\(([^)]+)\\)/); const v = m[1].split(',').map(Number); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
    const lin = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    const lum = c => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a >= 0.99) return c; } return { r: 255, g: 255, b: 255 }; };
    const text3 = getComputedStyle(document.body).getPropertyValue('--text3').trim();
    const out = []; const w = document.createTreeWalker(document.getElementById('jr-myetf'), NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim()) continue; const el = n.parentElement, cs = getComputedStyle(el); if (cs.display === 'none') continue;
      let op = 1; for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
      const f = parse(cs.color), b = bgOf(el), a = lum(f), c = lum(b); out.push({ t: n.textContent.trim().slice(0, 20), ratio: (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05), op, size: parseFloat(cs.fontSize), color: cs.color }); }
    return { out, text3 }; })()`;
  for (const light of [false, true]) {
    await page.evaluate(l => document.body.classList.toggle('light-mode', l), light);
    const r = await page.evaluate(CHECK), low = r.out.filter(x => x.ratio < 7 || x.op !== 1 || x.size < 11);
    ok(r.out.length > 300 && low.length === 0, `${bname} ${light ? 'light' : 'dark'}: all ${r.out.length} texts ≥ 7:1, opacity 1, ≥ 11px (lowest ${Math.min(...r.out.map(x => x.ratio)).toFixed(1)}:1)${low.length ? ' → ' + JSON.stringify(low.slice(0, 3)) : ''}`);
  }
  await page.evaluate(() => document.body.classList.remove('light-mode'));

  // fold + memory
  await page.click('#jr-myetf .jr-fold-btn');
  let st = await page.evaluate(() => ({ hidden: document.querySelector('#jr-myetf .jr-fold-body').hidden, head: document.querySelector('#jr-myetf .jr-fold-head').innerText.replace(/\s+/g, ' ').trim(), saved: localStorage.getItem('jr_fold_myetf') }));
  ok(st.hidden && /^▸ My leveraged ETFs · 19 stocks · 78 funds$/.test(st.head) && st.saved === '1', `${bname}: clicking the header folds it ("${st.head}") and the choice is saved`);
  await page.evaluate(() => jrEodRender());
  ok(await page.evaluate(() => document.querySelector('#jr-myetf .jr-fold-body').hidden), `${bname}: it stays folded after the window redraws`);
  await page.evaluate(() => { delete JR_FOLD_MEM.myetf; jrEodRender(); });
  ok(await page.evaluate(() => document.querySelector('#jr-myetf .jr-fold-body').hidden), `${bname}: the folded state is read back from the browser's storage`);
  const n0 = liveCalls.length;
  await page.clock.runFor(61000); await page.waitForTimeout(300);
  ok(liveCalls.length === n0, `${bname}: folded → no more calls, even after a minute (${liveCalls.length})`);
  await page.click('#jr-myetf .jr-fold-btn');
  await page.waitForFunction(() => !document.querySelector('#jr-myetf .jr-fold-body').hidden);
  await page.waitForTimeout(500);
  ok(liveCalls.length === n0 + 1 && await page.evaluate(() => localStorage.getItem('jr_fold_myetf')) === '0', `${bname}: opening it again loads it (${n0} → ${liveCalls.length} live calls) and saves "open"`);
  await page.clock.runFor(61000); await page.waitForTimeout(800);
  ok(liveCalls.length === n0 + 2 && eodCalls.length === n0 + 2, `${bname}: the quiet 60-second refresh reloads it with the tab (${liveCalls.length} live / ${eodCalls.length} close calls)`);
  await page.evaluate(() => { document.getElementById('jr-eod-sym').value = ''; });
  ok(errs.length === 0, `${bname}: no page errors${errs.length ? ' → ' + errs[0] : ''}`);
  await ctx.close();

  // a failed load: one line, the rest of the tab keeps working
  ({ ctx, page, errs } = await open(true));
  await page.waitForSelector('#jr-myetf .me-err');
  const f = await page.evaluate(() => ({ line: document.querySelector('#jr-myetf .me-err').innerText, chips: document.querySelectorAll('#jr-myetf .me-chip').length, tbl: !!document.getElementById('jr-eod-tbl'), tblText: document.getElementById('jr-eod-tbl').innerText, tabs: document.querySelectorAll('.eod-tabs button').length, color: getComputedStyle(document.querySelector('#jr-myetf .me-err')).color }));
  ok(f.line === 'My ETFs not loaded: boom' && f.chips === 0 && f.tbl && /TQQQ/.test(f.tblText) && f.tabs >= 4 && f.color === 'rgb(255, 255, 255)', `${bname}: a failed load shows "${f.line}" in white; the ETF list and tabs still work (${f.tblText.includes('TQQQ') ? 'TQQQ listed' : 'list missing'})`);
  ok(errs.length === 0, `${bname}: no page errors after the failure`);
  await ctx.close();
  await browser.close();
}
await run(chromium, 'chromium');
await run(webkit, 'webkit');
srv.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
