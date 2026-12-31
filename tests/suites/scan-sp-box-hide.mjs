// STEP 332: the ✕ on the rows of the Single Pattern box in the Scan window — hides a row from THIS box only. Made-up tickers; fixed clock; outside requests answered locally.
// Checks: the 6th signal moves up, the Single Pattern data / tab is untouched, nothing is sent to the database, reload keeps it, a NEW signal date shows again,
// "show hidden (N)" per tier, storage that throws, the old key is dropped when the signal is gone, no grey text in dark and light.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const spRow = (symbol, tier, o = {}) => ({ symbol, name: symbol + ' Inc.', tier, sector: 'Tech', signal_date: '2026-12-08', prior3d_pct: -5, dip_pct: -2, day_chg_pct: 3.1, vol_x: 1.8, close: 3, stop: 2.8, target: 3.6, status: 'open', updown: 'DDDUU', down5: 4, rsi_signal: 40, rsi10: [], last_close: 3.3, last_date: '2026-12-08', since_pct: 1, crt: false, ...o });
const mkSP = () => [1, 2, 3, 4, 5, 6].map(i => spRow('P' + i, 'penny')).concat([spRow('L1', 'large', { close: 50, stop: 47, target: 56 }), spRow('L2', 'large', { close: 50, stop: 47, target: 56 }), spRow('PX', 'penny', { status: 'stopped' })]);
let SP = mkSP(); const writes = []; let dbReads = 0;
// volumes decide the order: P1 biggest … P6 smallest
const VOL = { P1: 600, P2: 500, P3: 400, P4: 300, P5: 200, P6: 100, L1: 900, L2: 800, PX: 50 };

async function openPage(ctx) {
  const page = await ctx.newPage(), errs = []; page.setDefaultTimeout(8000);
  page.on('pageerror', e => errs.push(e.message));
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); });
  return { page, errs };
}
const scan = async (page, tab) => {
  await page.evaluate(async t => { await jrEodScan(t, 'close'); await new Promise(r => setTimeout(r, 600)); }, tab);
  await page.waitForSelector(`#jr-eod-sp[data-sp-box="${tab}"] table, #jr-eod-sp .jr-sp-none`);
};
const boxRows = (page, tab) => page.evaluate(t => [...document.querySelectorAll(`#jr-eod-sp[data-sp-box="${t}"] tr[data-sp-sym]`)].map(r => r.dataset.spSym), tab);
const stored = page => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('sp_box_hidden') || 'null'); } catch (_) { return 'ERR'; } });
const link = page => page.evaluate(() => { const a = document.querySelector('#jr-eod-sp .jr-sp-unhide'); return a ? a.textContent.trim() : null; });

async function run(bt, bname, ctxOpts) {
  const browser = await bt.launch();
  const newCtx = async (init) => {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript("try { localStorage.setItem('jr_eod_info', '1'); } catch (_) { /* phone: show the info and the box */ }");
    if (init) await ctx.addInitScript(init);
    await ctx.route('**/*', async route => {
      const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
      if (u.hostname.startsWith('localhost') || ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com'].includes(u.hostname)) return route.continue();
      if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
      if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
      if (p.endsWith('/rpc/sp_volumes')) return route.fulfill({ json: SP.map(r => ({ symbol: r.symbol, v: [{ v: VOL[r.symbol] || 10 }] })) });
      if (m === 'POST' && p.includes('/rpc/')) return route.fulfill({ json: [] });
      if (m !== 'GET') { writes.push(m + ' ' + p); return route.fulfill({ status: 400, json: {} }); }
      dbReads++;
      if (p.endsWith('/single_pattern')) return route.fulfill({ json: SP });
      return route.fulfill({ json: [] });
    });
    return ctx;
  };
  let ctx = await newCtx(); SP = mkSP();
  let { page, errs } = await openPage(ctx);
  await scan(page, 'small');
  ok((await boxRows(page, 'small')).join() === 'P1,P2,P3,P4,P5' && !(await link(page)), `${bname}: the box shows the top 5 (P1..P5), no "show hidden" link yet`);
  const x = await page.evaluate(() => { const b = document.querySelector('#jr-eod-sp .jr-sp-hide'); return { n: document.querySelectorAll('#jr-eod-sp .jr-sp-hide').length, title: b.title, text: b.textContent.trim(), first: b.closest('td') === b.closest('tr').firstElementChild, ths: document.querySelectorAll('#jr-eod-sp th').length, tds: document.querySelector('#jr-eod-sp tr[data-sp-sym]').children.length }; });
  ok(x.n === 5 && x.text === '✕' && x.title === 'Hide from this box (stays on the Single Pattern tab)' && x.first && x.ths === x.tds, `${bname}: every row has a ✕ in the first column with the tooltip "${x.title}" (header and rows have ${x.ths} columns)`);
  const reads0 = dbReads, w0 = writes.length;
  await page.click('#jr-eod-sp tr[data-sp-sym="P2"] .jr-sp-hide');
  ok((await boxRows(page, 'small')).join() === 'P1,P3,P4,P5,P6', `${bname}: ✕ on P2 hides it and the 6th signal (P6) moves up → still 5 rows`);
  ok(await link(page) === '↺ show hidden (1)', `${bname}: the link appears: "${await link(page)}"`);
  ok(JSON.stringify(await stored(page)) === '["penny|P2|2026-12-08"]', `${bname}: saved per browser as tier|symbol|signal date (${JSON.stringify(await stored(page))})`);
  ok(dbReads === reads0 && writes.length === w0, `${bname}: no database call at all for hiding (reads ${dbReads - reads0}, writes ${writes.length - w0})`);
  const tab = await page.evaluate(() => ({ rows: _spRows.length, hasP2: _spRows.some(r => r.symbol === 'P2' && r.status === 'open'), inTab: _spFiltered('penny').some(r => r.symbol === 'P2') }));
  ok(tab.hasP2 && tab.inTab && tab.rows === 9, `${bname}: the Single Pattern data and its tab list still hold P2 (${tab.rows} rows)`);
  // reload keeps it; a new signal date shows it again; the old key is dropped
  await page.close();
  ({ page, errs } = await openPage(ctx)); await scan(page, 'small');
  ok((await boxRows(page, 'small')).join() === 'P1,P3,P4,P5,P6' && await link(page) === '↺ show hidden (1)', `${bname}: after a reload P2 is still hidden`);
  SP = mkSP(); SP.find(r => r.symbol === 'P2').signal_date = '2026-12-09';
  await page.close(); ({ page, errs } = await openPage(ctx)); await scan(page, 'small');
  ok((await boxRows(page, 'small')).join() === 'P1,P2,P3,P4,P5' && !(await link(page)), `${bname}: P2 with a NEW signal date comes back by itself`);
  ok(JSON.stringify(await stored(page)) === '[]', `${bname}: the old key is dropped from the list (${JSON.stringify(await stored(page))})`);
  // a signal that stopped working is dropped on load
  await page.click('#jr-eod-sp tr[data-sp-sym="P3"] .jr-sp-hide');
  SP = mkSP(); SP.find(r => r.symbol === 'P3').status = 'stopped'; SP.find(r => r.symbol === 'P2').signal_date = '2026-12-09';
  await page.close(); ({ page, errs } = await openPage(ctx)); await scan(page, 'small');
  ok(JSON.stringify(await stored(page)) === '[]', `${bname}: a hidden signal that is no longer working / open is dropped on load`);
  // per tier + show hidden
  SP = mkSP(); await page.close(); ({ page, errs } = await openPage(ctx)); await scan(page, 'small');
  await page.click('#jr-eod-sp tr[data-sp-sym="P1"] .jr-sp-hide'); await page.click('#jr-eod-sp tr[data-sp-sym="P3"] .jr-sp-hide');
  ok(await link(page) === '↺ show hidden (2)' && (await boxRows(page, 'small')).join() === 'P2,P4,P5,P6', `${bname}: two hidden on Small → "show hidden (2)" and P2,P4,P5,P6`);
  await scan(page, 'large');
  ok((await boxRows(page, 'large')).join() === 'L1,L2' && !(await link(page)), `${bname}: hiding on Small does not touch Large (L1,L2, no link)`);
  await page.click('#jr-eod-sp tr[data-sp-sym="L1"] .jr-sp-hide');
  ok((await boxRows(page, 'large')).join() === 'L2' && await link(page) === '↺ show hidden (1)', `${bname}: Large has its own count (1)`);
  await page.click('#jr-eod-sp tr[data-sp-sym="L2"] .jr-sp-hide');
  const none = await page.evaluate(() => document.querySelector('#jr-eod-sp .jr-sp-none')?.textContent.trim());
  ok(none === 'no signal today', `${bname}: everything hidden → the existing "no signal today" line`);
  // contrast / no grey while the link and the empty line are on screen
  const CHECK = `(() => {
    const parse = c => { const m = c.match(/rgba?\\(([^)]+)\\)/); const v = m[1].split(',').map(Number); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
    const lin = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    const lum = c => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a >= 0.99) return c; } return { r: 255, g: 255, b: 255 }; };
    const out = []; for (const sel of ['#jr-eod-sp .jr-sp-unhide', '#jr-eod-sp .jr-sp-none']) { const el = document.querySelector(sel); if (!el) { out.push({ sel, missing: true }); continue; }
      let op = 1; for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity); const cs = getComputedStyle(el), a = lum(parse(cs.color)), c = lum(bgOf(el));
      out.push({ sel, ratio: (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05), op, size: parseFloat(cs.fontSize) }); }
    return out; })()`;
  for (const light of [false, true]) {
    await page.evaluate(l => document.body.classList.toggle('light-mode', l), light);
    const r = await page.evaluate(CHECK);
    ok(r.every(v => !v.missing && v.ratio >= 7 && v.op === 1 && v.size >= 11), `${bname} ${light ? 'light' : 'dark'}: "show hidden" link and "no signal today" ≥ 7:1, opacity 1 (${r.map(v => v.missing ? 'missing' : v.ratio.toFixed(1)).join(' / ')})`);
  }
  await page.evaluate(() => document.body.classList.remove('light-mode'));
  await page.click('#jr-eod-sp .jr-sp-unhide');
  ok((await boxRows(page, 'large')).join() === 'L1,L2' && !(await link(page)), `${bname}: "show hidden" restores the Large rows and the link goes away`);
  await scan(page, 'small');
  ok((await boxRows(page, 'small')).join() === 'P2,P4,P5,P6,PX'.replace(',PX', '') && await link(page) === '↺ show hidden (2)', `${bname}: Small is still hidden (2) — restoring Large did not touch it`);
  await page.click('#jr-eod-sp .jr-sp-unhide');
  ok((await boxRows(page, 'small')).join() === 'P1,P2,P3,P4,P5' && !(await link(page)) && JSON.stringify(await stored(page)) === '[]', `${bname}: "show hidden" on Small restores P1,P3 (back to the top 5)`);
  ok(!writes.some(w => /single_pattern/.test(w)) && errs.length === 0, `${bname}: nothing was ever written to the Single Pattern table; no page errors${errs.length ? ' → ' + errs[0] : ''}`);
  await ctx.close();

  // storage that throws: hiding still works for the session, no error shown
  ctx = await newCtx(`(() => { const g = Storage.prototype.getItem, st = Storage.prototype.setItem; Storage.prototype.getItem = function (k) { if (k === 'sp_box_hidden') throw new Error('storage blocked'); return g.apply(this, arguments); }; Storage.prototype.setItem = function (k) { if (k === 'sp_box_hidden') throw new Error('storage blocked'); return st.apply(this, arguments); }; })()`);
  SP = mkSP(); ({ page, errs } = await openPage(ctx));
  await page.evaluate(() => { window.__toasts = []; const o = window.showToast; if (typeof o === 'function') window.showToast = (...a) => { window.__toasts.push(a.join(' ')); return o(...a); }; });
  await scan(page, 'small');
  await page.click('#jr-eod-sp tr[data-sp-sym="P1"] .jr-sp-hide');
  ok((await boxRows(page, 'small')).join() === 'P2,P3,P4,P5,P6' && await link(page) === '↺ show hidden (1)', `${bname}: with storage blocked, hiding still works in the session`);
  const toasts = await page.evaluate(() => window.__toasts || []);
  ok(errs.filter(e => /storage blocked/.test(e)).length === 0 && !toasts.some(t => /hidden|hide|storage/i.test(t)), `${bname}: ...and shows no error (page errors ${errs.length}, toasts ${toasts.length})`);
  await page.click('#jr-eod-sp .jr-sp-unhide');
  ok((await boxRows(page, 'small')).join() === 'P1,P2,P3,P4,P5', `${bname}: "show hidden" works with storage blocked too`);
  await ctx.close();
  await browser.close();
}
await run(chromium, 'chromium', { viewport: { width: 1280, height: 900 } });
await run(webkit, 'webkit', devices['iPhone 13']);
srv.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
