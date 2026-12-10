import { chromium, webkit, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const S = OUT;
const NEW = fs.readFileSync(APP_FILE);   
let cur = NEW;
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(cur); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z';
const IGNORE = /Failed to load resource|finance\.yahoo\.com|access control|Access-Control-Allow-Origin|net::ERR/;
const base = { user_id: 'u', session: 'reg', entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: null, plan_stop_usd: null, plan_target_usd: null, rules: {}, buys: null, opt_type: null, strike: null, expiry: null, stock_entry: null, scalp_group: null, result: null, notes: null, pnl: null, broker: null, setup: null, sells: null };
const mkTrades = () => [
  { ...base, id: 1700, kind: 'penny', symbol: 'TSTM', d: '2026-11-25', qty: 250, entry: 1.608, buys: [{ qty: 200, price: 1.63 }, { qty: 50, price: 1.52 }], plan_stop: 1.3, plan_stop_pct: 19 },
  { ...base, id: 1710, kind: 'option', symbol: 'TSTO', d: '2026-11-20', qty: 4, entry: 0.71, opt_type: 'call', strike: '5', expiry: '2027-01-15', plan_stop: 0.5, plan_stop_pct: 30 },
  { ...base, id: 1740, kind: 'penny', symbol: 'TSTA', d: '2026-12-01', qty: 100, entry: 1.0, plan_stop: 0.8, plan_stop_pct: 20 },
  { ...base, id: 1750, kind: 'penny', symbol: 'TSTB', d: '2026-11-30', qty: 100, entry: 2.0, exit: 2.4, exit_date: '2026-11-30', exit_time: '10:30', plan_stop: 1.6, plan_stop_pct: 20, result: 'win', pnl: 40 },
];
const magRows = [{ symbol: 'TSLA', close: 250.1, chg: 3.1, vol: 5e7, rv: 1.4, dollars: 1.2e10, score: 3, sess: 'regular', level: 2, step: 1.5, odds: 65, runner: 0, d: '2026-12-01' }];
const rsRows = ['TSTA', 'TSTB', 'TSTC'].map((s, i) => ({ symbol: s, sector: 'Technology', last_close: 1.5 + i, signal: 'AT_HIGH_90', pct_from_hi90: -1.2, pct_above_lo90: 40 + i, last_bar: '2026-12-01', sources: ['watchlist'] }));
const PAGES = ['news', 'morning', 'watchlist', 'momentum', 'scanners', 'flow', 'flowpredict', 'toscsv', 'history', 'earnings', 'tradelog', 'journal', 'settings', 'admin', 'rangescan', 'telegram', 'predictor'];

async function open(bt, opts, html = NEW) {
  cur = html; const browser = await bt.launch(); const ctx = await browser.newContext(opts); const page = await ctx.newPage(); const errs = [], writes = []; const trades = mkTrades();
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.includes('/rpc/')) return route.fulfill({ json: p.endsWith('jr_big_live_scan') ? magRows : [] });
    if (p.endsWith('/jr_trades')) {
      if (m === 'GET') return route.fulfill({ json: trades });
      if (m === 'PATCH') { const id = +u.searchParams.get('id').replace('eq.', ''), body = JSON.parse(route.request().postData()); writes.push({ id, body }); const t = trades.find(x => x.id === id); Object.assign(t, body); return route.fulfill({ json: [t] }); }
      return route.abort();
    }
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/price_live')) return route.fulfill({ json: [{ symbol: 'TSTM', price: 1.75, market_state: 'REGULAR', updated_at: NOW }, { symbol: 'TSTA', price: 1.1, market_state: 'REGULAR', updated_at: NOW }] });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.addStyleTag({ content: '.lg,.lg-host,.wl-symbtns{display:none!important}@media (min-width:951px){.jc-symbtn{display:none!important}}' }); await page.waitForFunction(() => typeof goPage === 'function');
  await page.evaluate(([rows]) => { document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', username: 'tester', first_name: 'Test', features: { all: true } }; spaApply(); _rsResults = rows; JR.d = '2026-12-01'; }, [rsRows]);
  await page.clock.runFor(200); await page.waitForTimeout(300);
  return { browser, ctx, page, errs: () => errs.filter(x => !IGNORE.test(x)), writes, trades };
}
const visit = async (page, pg) => { await page.evaluate(n => { goPage(n, null); if (n === 'journal') { JR.tab = 'today'; jrRender(); } }, pg); await page.clock.runFor(300); await page.waitForTimeout(250); if (pg === 'journal') await page.evaluate(() => jrEodClose()); };
const pageW = page => page.evaluate(() => document.documentElement.scrollWidth);
const widths = async page => { const o = {}; for (const pg of PAGES) { await visit(page, pg); o[pg] = await pageW(page); } return o; };

// ---------- what to inject into each page's main card
const TARGET = { watchlist: '#watchlist-body', history: '#page-history .card', settings: '#page-settings .card', flow: '#page-flow>.card:last-of-type', journal: '#jr-root .jr-card', news: '#page-news .card', rangescan: '#rs-tab-content' };
const INJECT = `<div id="inj-wrap"><table id="inj-tbl" class="jr-tbl" style="width:900px;border-collapse:collapse;"><tr>${Array.from({ length: 12 }, (_, i) => `<td style="padding:4px 10px;white-space:nowrap;border:1px solid #345">Column ${i + 1} value</td>`).join('')}</tr></table><div id="inj-word">${'SUPERCALIFRAGILISTICEXPIALIDOCIOUS'.repeat(4)} and a long sentence that must wrap onto several lines inside the card instead of pushing the page wider.</div></div>`;

async function phone(bt, bname, w, h, label) {
  const tag = `${bname} ${w}x${h}${label ? ' ' + label : ''}`, landscape = w > h;
  const t = await open(bt, { viewport: { width: w, height: h }, hasTouch: true, deviceScaleFactor: 2 }); const { page } = t;
  // ===== A) every page tab is exactly the screen wide
  const wd = await widths(page); const bad = Object.entries(wd).filter(([, x]) => x !== w);
  ok(bad.length === 0, `${tag}: all ${PAGES.length} page tabs are exactly ${w}px wide${bad.length ? ' — NOT: ' + bad.map(([k, v]) => k + ' ' + v).join(', ') : ''}`);
  // ===== B) a 900px table and a very long word in the main card of each of the 7 pages
  for (const pg of ['watchlist', 'history', 'rangescan', 'settings', 'flow', 'journal', 'news']) {
    await visit(page, pg); if (pg === 'watchlist') await page.evaluate(() => renderWatchlist(true));
    if (pg === 'rangescan') { await page.evaluate(() => { _rsSubTab = 'range'; renderRangeScanPage(); }); await page.waitForTimeout(150); }
    const sel = TARGET[pg]; const present = await page.evaluate(s => !!document.querySelector(s), sel);
    if (!present) { ok(false, `${tag}: ${pg}: main card ${sel} not found`); continue; }
    const r = await page.evaluate(([s, html]) => { document.querySelector(s).insertAdjacentHTML('afterbegin', html); const tb = document.getElementById('inj-tbl'), wd = document.getElementById('inj-word'); let sc = tb; while (sc && !(['auto', 'scroll'].includes(getComputedStyle(sc).overflowX) && sc.scrollWidth > sc.clientWidth + 5)) sc = sc.parentElement || null;
      const tr = tb.getBoundingClientRect(), scr = sc ? sc.getBoundingClientRect() : null; const wr = wd.getBoundingClientRect(); const scrolls = !!sc && sc.scrollWidth >= 880;
      let moved = false; if (sc) { const b = sc.scrollLeft; sc.scrollLeft = 150; moved = sc.scrollLeft > b; sc.scrollLeft = 0; }
      return { page: document.documentElement.scrollWidth, vw: innerWidth, scrolls, moved, inPage: !!sc && sc.closest('.page') !== null, wordRight: Math.round(wr.right), wordH: Math.round(wr.height), scrollerW: scr ? Math.round(scr.width) : null, within: scr ? scr.right <= innerWidth + 1 : false }; }, [sel, INJECT]);
    ok(r.page === r.vw && r.scrolls && r.moved && r.within, `${tag}: ${pg}: with a 900px table + a very long word the page is still ${r.page}px; the table scrolls inside its own box (${r.scrollerW}px wide, scrollLeft moves)`);
    ok(r.wordRight <= r.vw + 1 && (pg === 'watchlist' || r.wordH > 30), `${tag}: ${pg}: the long word wraps (ends at ${r.wordRight}px, ${r.wordH}px tall)`);
    await page.evaluate(() => document.getElementById('inj-wrap')?.remove());
  }
  // ===== C) Watchlist: swipeable filter bar, pinned symbol, tapping a ticker
  await visit(page, 'watchlist'); await page.evaluate(() => renderWatchlist(true)); await page.waitForTimeout(300);
  const wr = await page.evaluate(() => { const r = document.querySelector('.wl-scrollrow'); return { sw: r.scrollWidth, cw: r.clientWidth, btns: [...r.querySelectorAll('button')].length }; });
  ok(wr.sw > wr.cw || landscape, `${tag}: Watchlist filter bar is wider than the screen (${wr.sw} vs ${wr.cw}) and scrolls inside its row (${wr.btns} buttons)`);
  await page.evaluate(() => { document.querySelector('.wl-scrollrow').scrollLeft = 0; });
  if (bname === 'chromium' && !landscape) { const cdp = await page.context().newCDPSession(page); const y = await page.evaluate(() => { const r = document.querySelector('.wl-scrollrow').getBoundingClientRect(); return r.top + r.height / 2; });
    await page.evaluate(() => window.scrollTo(0, 0)); await cdp.send('Input.synthesizeScrollGesture', { x: Math.round(w * 0.8), y: Math.round(y), xDistance: -Math.round(w * 0.6), yDistance: 0, gestureSourceType: 'touch', speed: 700 }); await page.waitForTimeout(500);
    ok(await page.evaluate(() => document.querySelector('.wl-scrollrow').scrollLeft) > 40, `${tag}: a touch swipe moves the Watchlist filter bar`); }
  const reach = await page.evaluate(() => { const r = document.querySelector('.wl-scrollrow'); let bad = 0, n = 0; for (const b of r.querySelectorAll('button, input')) { if (b.getBoundingClientRect().width === 0) continue; n++; b.scrollIntoView({ block: 'nearest', inline: 'center' }); const q = b.getBoundingClientRect(), rr = r.getBoundingClientRect(); if (q.left < rr.left - 1 || q.right > rr.right + 1) bad++; } r.scrollLeft = 0; return { n, bad }; });
  ok(reach.bad === 0, `${tag}: every one of the ${reach.n} controls in the Watchlist filter bar can be scrolled to and is fully on screen`);
  await page.evaluate(() => { document.getElementById('watchlist-body').scrollLeft = 400; }); await page.waitForTimeout(250);
  const pin = await page.evaluate(() => { const b = document.getElementById('watchlist-body'), row = b.querySelector('.wl-dense-row'); const bs = b.getBoundingClientRect(), f = row.firstElementChild.getBoundingClientRect(), hd = document.querySelector('.wl-col-hdr'), hf = hd.firstElementChild.getBoundingClientRect(), h2 = hd.children[2].getBoundingClientRect(), r2 = row.children[2].getBoundingClientRect(); const o = { scrolled: b.scrollLeft, symLeft: Math.round(f.left - bs.left), hdrSymLeft: Math.round(hf.left - bs.left), hdrAlign: Math.round(Math.abs(h2.left - r2.left)) }; b.scrollLeft = 0; return o; });
  ok(pin.scrolled > 100 && pin.symLeft <= 12 && pin.hdrSymLeft <= 12 && pin.hdrAlign <= 2, `${tag}: scrolling the rows ${pin.scrolled}px: the ticker column stays pinned (row ${pin.symLeft}px / header ${pin.hdrSymLeft}px from the left) and the header columns stay lined up with the rows (off by ${pin.hdrAlign}px)`);
  await page.evaluate(() => { document.getElementById('hover-popup') && (document.getElementById('hover-popup').style.display = 'none'); window.scrollTo(0, 0); });
  const rowC = await page.evaluate(() => { const row = document.querySelector('#watchlist-body .wl-dense-row'); row.scrollIntoView({ block: 'center' }); { const hb = document.querySelector('.header').getBoundingClientRect().bottom, rt = row.getBoundingClientRect().top; if (rt < hb + 30) window.scrollBy(0, rt - hb - 40); } const q = row.firstElementChild.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2, sym: row.dataset.sym }; });
  await page.touchscreen.tap(rowC.x, rowC.y); await page.waitForTimeout(400);
  ok(await page.evaluate(() => { const p = document.getElementById('hover-popup'); return !!p && p.style.display !== 'none'; }), `${tag}: tapping the ticker ${rowC.sym} opens its popup (with the chart)`);
  await page.evaluate(() => { try { hideHoverPopup(); } catch (_) {} });
  // ===== D) Journal
  await visit(page, 'journal'); await page.evaluate(() => { JR.tab = 'open'; jrRender(); jrOpenRefresh && jrOpenRefresh(false); }); await page.clock.runFor(300); await page.waitForTimeout(300);
  const ot = await page.evaluate(() => { const tb = document.querySelector('#jr-root .jr-tbl'); return tb ? { sw: tb.scrollWidth, cw: tb.clientWidth, page: document.documentElement.scrollWidth, vw: innerWidth } : null; });
  ok(ot && ot.page === ot.vw && (ot.sw > ot.cw || landscape), `${tag}: Open positions: the table (${ot && ot.sw}px) scrolls inside its card (${ot && ot.cw}px), the page stays ${ot && ot.page}px`);
  await page.evaluate(() => { window.scrollTo(0, 0); }); await page.locator('tr[data-open-id="1700"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-cm-card input'); await page.waitForTimeout(300);
  const win = () => page.evaluate(() => { const m = document.getElementById('jr-cm'), bx = m.firstElementChild, vw = innerWidth; const cut = [...bx.querySelectorAll('input,select,textarea,button')].filter(e => e.getBoundingClientRect().width > 0).filter(e => { const r = e.getBoundingClientRect(); return r.right > vw + 1 || r.left < -1; }).map(e => e.tagName + '.' + (e.id || e.className)); const r = bx.getBoundingClientRect(); return { boxL: Math.round(r.left), boxR: Math.round(r.right), sw: bx.scrollWidth, cw: bx.clientWidth, cut: cut.slice(0, 5), vw, pageW: document.documentElement.scrollWidth }; });
  let wn = await win();
  ok(wn.cut.length === 0 && wn.boxL >= 0 && wn.boxR <= wn.vw && wn.sw <= wn.cw + 1 && wn.pageW === wn.vw, `${tag}: trade card window fits: box ${wn.boxL}–${wn.boxR} of ${wn.vw}, content ${wn.sw}px in ${wn.cw}px, no cut-off fields${wn.cut.length ? ' → ' + wn.cut.join(',') : ''}`);
  // add a buy line: the empty add-on line (boxes 5 and 6: Buy 1 qty/price, Add-on 1 qty/price, then the empty line)
  const ad = n => page.locator('#jr-adds-t1700 input').nth(n);
  await ad(4).evaluate(el => el.scrollIntoView({ block: 'center' })); await ad(4).tap(); await page.keyboard.type('40', { delay: 40 }); await ad(5).tap(); await page.keyboard.type('1.7', { delay: 40 }); await page.keyboard.press('Tab'); await page.clock.runFor(40); await page.waitForTimeout(250);
  ok(await page.evaluate(() => document.getElementById('jr-f-t1700-qty').value) === '290', `${tag}: adding a buy line (40 @ 1.70) → SHARES total ${await page.evaluate(() => document.getElementById('jr-f-t1700-qty').value)}`);
  wn = await win(); ok(wn.cut.length === 0 && wn.sw <= wn.cw + 1, `${tag}: the window still fits after adding the buy (content ${wn.sw}px in ${wn.cw}px)`);
  // Sell part
  await page.locator('#jr-cm button[onclick^="jrSellPop"]').first().evaluate(el => { el.scrollIntoView({ block: 'center' }); el.click(); }); await page.waitForSelector('#jr-sl-q'); await page.waitForTimeout(200);
  const sp = await page.evaluate(() => { const r = document.getElementById('jr-sell').getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), vw: innerWidth }; });
  ok(sp.l >= 0 && sp.r <= sp.vw, `${tag}: the Sell part pop-up fits (${sp.l}–${sp.r} of ${sp.vw})`);
  await page.evaluate(() => { const d = document.getElementById('jr-sl-d'), t = document.getElementById('jr-sl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await page.fill('#jr-sl-q', '100'); await page.fill('#jr-sl-p', '1.8'); await page.locator('#jr-sl-go').evaluate(el => el.click()); await page.waitForTimeout(500);
  if (await page.locator('#jr-miss').count()) { await page.fill('#jr-miss-0', 'phone test'); await page.locator('#jr-miss button.g').evaluate(el => el.click()); await page.waitForTimeout(400); }
  await page.waitForTimeout(300);
  const w1 = t.writes.filter(x => x.id === 1700).pop();
  ok(w1 && Array.isArray(w1.body.sells) && w1.body.sells.length === 1 && w1.body.sells[0].qty === 100, `${tag}: Sell part → saved 1 sale (100 @ 1.80)`);
  ok(w1 && Array.isArray(w1.body.buys) && w1.body.buys.length === 3 && w1.body.qty === 290, `${tag}: the added buy was saved with it (${w1 && w1.body.buys && w1.body.buys.length} buys, qty ${w1 && w1.body.qty})`);
  // Save from the card
  await page.locator('#jr-cm button[onclick^="jrSaveCard"]').first().evaluate(el => { el.scrollIntoView({ block: 'center' }); el.click(); }); await page.waitForTimeout(500);
  if (await page.locator('#jr-miss').count()) { await page.fill('#jr-miss-0', 'phone test'); await page.locator('#jr-miss button.g').evaluate(el => el.click()); await page.waitForTimeout(400); }
  wn = await win(); ok(wn.cut.length === 0 && wn.sw <= wn.cw + 1 && wn.pageW === wn.vw, `${tag}: after Save the window still fits (content ${wn.sw}px in ${wn.cw}px, page ${wn.pageW}px)`);
  await page.evaluate(() => jrCmClose(true)); await page.waitForTimeout(200);
  // Audit week / month / reports
  for (const [sub, nm] of [['week', 'Weekly'], ['month', 'Monthly'], ['reports', 'Reports']]) { await page.evaluate(s => { JR.tab = 'audit'; JR.asub = s; jrRender(); }, sub); await page.clock.runFor(200); await page.waitForTimeout(250);
    const aw = await pageW(page); ok(aw === w, `${tag}: Audit → ${nm} fits (${aw}px)`); }
  for (const tab of ['today', 'watch', 'plan', 'calendar', 'analytics']) { await page.evaluate(x => { JR.tab = x; jrRender(); }, tab); await page.clock.runFor(200); await page.waitForTimeout(200); ok(await pageW(page) === w, `${tag}: Journal → ${tab} fits (${await pageW(page)}px)`); }
  // scan window
  await page.evaluate(() => { document.getElementById('jr-eod')?.remove(); JR.eod = null; }); await page.evaluate(() => jrEodScan('mag', 'live')); await page.clock.runFor(200); await page.waitForSelector('#jr-eod-tbl'); await page.waitForTimeout(300);
  const eod = await page.evaluate(() => { const b = document.querySelector('#jr-eod > div').getBoundingClientRect(), sc = document.getElementById('jr-eod-tbl').parentElement; return { l: Math.round(b.left), r: Math.round(b.right), vw: innerWidth, tblScrolls: sc.scrollWidth > sc.clientWidth, pageW: document.documentElement.scrollWidth, over: [...document.querySelectorAll('#jr-eod button, #jr-eod input')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 1; }).length }; });
  ok(eod.l >= 0 && eod.r <= eod.vw && eod.pageW === eod.vw, `${tag}: the scan window fits (${eod.l}–${eod.r} of ${eod.vw}); its table ${eod.tblScrolls ? 'scrolls inside the window' : 'fits'}; controls past the edge: ${eod.over}`);
  await page.evaluate(() => document.getElementById('jr-eod')?.remove());
  ok(t.errs().length === 0, `${tag}: no console errors${t.errs().length ? ' → ' + t.errs()[0].slice(0, 160) : ''}`);
  await t.browser.close();
}

for (const [bt, bname] of [[chromium, 'chromium'], [webkit, 'webkit']]) {
  for (const [w, h] of [[375, 667], [390, 844], [430, 932]]) await phone(bt, bname, w, h);
  await phone(bt, bname, 844, 390, '(phone sideways)');
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
