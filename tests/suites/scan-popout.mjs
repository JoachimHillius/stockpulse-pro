import { chromium, webkit, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const IGNORE = /Failed to load resource|net::ERR|finance\.yahoo\.com|Access-Control|favicon/;
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const scanRow = (symbol, o = {}) => ({ symbol, close: 3.1, chg: 12, rv: 2.5, dollars: 2e6, vol: 1.2e6, score: 55, sess: 'regular', d: '2026-12-01', ...o });
const LIVE = ['TKA', 'TKB', 'TKC', 'TKD', 'TKE'].map(s => scanRow(s));
const LARGE = ['AVGO', 'TSLA'].map(s => scanRow(s, { close: 200 }));
const MAG = ['AVGO', 'TSLA', 'NVDA'].map((s, i) => scanRow(s, { close: 150, level: 2 - i, step: 1.2, odds: 30 }));
const daily = () => { const rows = []; for (let i = 0; i < 300; i++) { const d = new Date(Date.UTC(2026, 10, 30) - i * 864e5); if ([0, 6].includes(d.getUTCDay())) continue; rows.push({ trading_date: d.toISOString().slice(0, 10), open: 3, high: 3.2, low: 2.8, close: 3.1 + Math.sin(i) * 0.1, volume: 1e6 }); } return rows.reverse(); };

async function newCtx(bt, opts, o = {}) {
  const browser = await bt.launch(); const ctx = await browser.newContext(opts); const st = { WATCH: [], nextId: 1, errs: [], calls: { open: 0 }, writes: 0 };
  if (!o.noSession) await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); } catch (_) {} }, SESSION);
  await ctx.addInitScript(blocked => { window.__opens = 0; if (blocked) { window.open = () => { window.__opens++; return null; }; } else { const o = window.open.bind(window); window.open = (...a) => { window.__opens++; return o(...a); }; } }, !!o.blocked);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    const body = () => { try { return JSON.parse(route.request().postData() || 'null'); } catch (_) { return null; } };
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (p.endsWith('/rpc/jr_live_scan')) return route.fulfill({ json: LIVE });
    if (p.endsWith('/rpc/jr_big_live_scan')) return route.fulfill({ json: (body() || {}).p_list === 'mag' ? MAG : LARGE });
    if (p.endsWith('/rpc/jr_eod_scan')) return route.fulfill({ json: (body() || {}).p_kind === 'penny' ? LIVE : LARGE });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (p.endsWith('/jr_watch')) {
      if (m === 'GET') return route.fulfill({ json: st.WATCH });
      if (m === 'POST') { const rows = [].concat(body() || []).map(r => ({ id: st.nextId++, note: null, ...r })); st.WATCH.push(...rows); st.writes++; return route.fulfill({ status: 201, json: rows }); }
      if (m === 'DELETE') { const id = +(u.searchParams.get('id') || '').replace('eq.', ''); st.WATCH = st.WATCH.filter(w => w.id !== id); st.writes++; return route.fulfill({ status: 204, body: '' }); }
      if (m === 'PATCH') return route.fulfill({ status: 204, body: '' });
    }
    if (m !== 'GET') return route.fulfill({ status: 201, json: [] });
    if (p.endsWith('/price_history')) return route.fulfill({ json: daily() });
    return route.fulfill({ json: [] });
  });
  ctx.on('page', pg => { pg.on('pageerror', e => st.errs.push(e.message)); pg.on('console', mm => { if (mm.type() === 'error' && !IGNORE.test(mm.text())) st.errs.push(mm.text()); }); });
  return { browser, ctx, st };
}
const waitFn = (page, fn, arg, t = 15000) => page.waitForFunction(fn, arg, { timeout: t });
async function mainPage(ctx, path = '/') { const page = await ctx.newPage(); await page.goto(BASE + path); await waitFn(page, () => typeof jrEodScan === 'function' && !document.getElementById('spa-gate')); return page; }
const visible = (page, sel) => page.evaluate(s => { const el = document.querySelector(s); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none'; }, sel);
const syms = page => page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].map(r => r.querySelector('td:nth-child(3) b')?.textContent).filter(Boolean));

async function run(bt, bname) {
  const tag = `${bname} 1400x900`;
  const { browser, ctx, st } = await newCtx(bt, { viewport: { width: 1400, height: 900 } });
  const main = await mainPage(ctx);
  ok(await main.evaluate(() => !!SPA.me && SPA.me.role === 'admin'), `${tag}: the main app signs in from the stored session`);
  await main.evaluate(() => goPage('journal', null)); await main.waitForTimeout(300);
  await main.evaluate(() => jrEodScan('small', 'live')); await waitFn(main, () => document.querySelectorAll('#jr-eod-tbl tr').length > 3);
  ok(await visible(main, '#jr-eod .pop-btn') && /Pop out/.test(await main.textContent('#jr-eod .pop-btn')), `${tag}: the Scan window has a "⧉ Pop out" button`);
  // ===== pop out the Scan window
  const [pop] = await Promise.all([ctx.waitForEvent('page'), main.click('#jr-eod .pop-btn')]);
  await pop.waitForLoadState(); await waitFn(pop, () => document.querySelectorAll('#jr-eod-tbl tr').length > 3);
  ok(/view=scan/.test(pop.url()) && await pop.title() === 'StockPulse · Scan', `${tag}: opened ${pop.url().replace(BASE, '')} with the title "${await pop.title()}"`);
  ok(await pop.evaluate(() => !document.getElementById('spa-gate') && !!SPA.me), `${tag}: the session carries over — no login prompt in the pop-out`);
  const v = await pop.evaluate(() => { const vis = s => [...document.querySelectorAll(s)].some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).display !== 'none'; }); const w = document.getElementById('jr-eod').getBoundingClientRect(); return { header: vis('.header'), pages: vis('.page'), tape: vis('.tape-wrap'), full: Math.abs(w.width - innerWidth) < 2 && Math.abs(w.height - innerHeight) < 2, tabs: [...document.querySelectorAll('#jr-eod [onclick^="jrEodScan("]')].length, winbtn: vis('#jr-eod .eod-winbtn'), rs: vis('#jr-eod .eod-rs'), pw: document.documentElement.scrollWidth, vw: innerWidth }; });
  ok(!v.header && !v.pages && !v.tape && v.full && v.tabs >= 3 && !v.winbtn && !v.rs && v.pw === v.vw, `${tag}: the pop-out shows only the Scan view (no menu / pages / tape), fills its window, same tabs, no shrink / close / resize`);
  ok(await main.evaluate(() => !document.getElementById('jr-eod')), `${tag}: the in-app floating window closed after popping out`);
  // controls inside the pop-out
  await pop.evaluate(() => jrEodScan('large', null)); await waitFn(pop, () => JR.eod.tab === 'large' && document.querySelectorAll('#jr-eod-tbl tr').length > 1);
  const s1 = await syms(pop); await pop.evaluate(() => jrEodScan('mag', 'live')); await waitFn(pop, () => JR.eod.tab === 'mag' && !!document.getElementById('jr-eod-q'));
  ok(s1.includes('AVGO') && await visible(pop, '#jr-eod-q') && await visible(pop, '#jr-eod .lg-btn'), `${tag}: tabs work in the pop-out (Large: ${s1}; MAG 7+ has its search and ▾ Legend)`);
  await pop.click('#jr-eod .lg-btn'); await pop.waitForTimeout(150); ok(await pop.evaluate(() => document.querySelector('#jr-eod .lg').classList.contains('open')), `${tag}: ▾ Legend opens in the pop-out`);
  await pop.click('#jr-eod .lg-btn');
  await pop.evaluate(() => jrEodScan('small', 'live')); await waitFn(pop, () => JR.eod.tab === 'small' && document.querySelectorAll('#jr-eod-tbl tr').length > 3);
  await pop.evaluate(() => jrEodScan(null, 'close')); await pop.waitForTimeout(500); await pop.evaluate(() => jrEodScan(null, 'live')); await pop.waitForTimeout(500);
  await pop.fill('#jr-eod-sym', 'DKI'); await pop.click('button[onclick="jrEodOne()"]'); await pop.waitForTimeout(700);
  ok(await pop.evaluate(() => /SCANNED/.test(document.getElementById('jr-eod').textContent)), `${tag}: Live / Last close and "Scan tickers" work in the pop-out`);
  await pop.click('button[onclick*="jrEodScan(null,null,true)"]'); await pop.waitForTimeout(400);   // ↻ Rescan
  await pop.evaluate(() => document.querySelector('#jr-eod-tbl button[onclick^="jcOpenFull"]').click()); await waitFn(pop, () => !!document.getElementById('jc-full'), null, 20000); await pop.waitForTimeout(500);
  const ch = await pop.evaluate(() => { const c = document.getElementById('jc-full').getBoundingClientRect(); return { l: c.left, t: c.top, w: c.width, h: c.height, vw: innerWidth, vh: innerHeight }; });
  ok(ch.l === 0 && ch.t === 0 && ch.w === ch.vw && Math.round(ch.h) === ch.vh, `${tag}: 📈 Chart opens inside the pop-out, filling it (${Math.round(ch.w)}×${Math.round(ch.h)})`);
  await pop.evaluate(() => jcCloseFull()); await pop.waitForTimeout(200);
  // ===== second click focuses the same window
  const pagesBefore = ctx.pages().length;
  const r2 = await main.evaluate(() => { const a = popOpen('scan'); return { a, opens: window.__opens }; });
  await main.evaluate(() => jrEodScan()); await main.waitForTimeout(400);
  ok(r2.a === true && r2.opens === 1 && ctx.pages().length === pagesBefore && await main.evaluate(() => !document.getElementById('jr-eod')), `${tag}: a second click / 🔎 Scan in the main app focuses the pop-out (window.open calls ${r2.opens}, windows ${ctx.pages().length}, no second in-app copy)`);
  // ===== sync: add in the pop-out → main Journal Watchlist
  await main.evaluate(() => { JR.tab = 'watch'; JR.d = jrNextTD(); jrInit(); }); await waitFn(main, () => JR.loaded && document.getElementById('jr-root').textContent.length > 50, null, 15000);
  const next = await main.evaluate(() => jrNextTD());
  await pop.evaluate(() => { const cb = document.querySelector('#jr-eod-tbl input[type=checkbox]:not(:disabled)'); cb.click(); });
  await pop.waitForTimeout(150); const addSym = await pop.evaluate(() => [...JR.eod.sel][0]);
  const t0 = Date.now(); await pop.click('button[onclick="jrEodAdd()"]');
  await waitFn(main, s => JR.watch.some(w => w.symbol === s) && document.getElementById('jr-root').textContent.includes(s), addSym, 3000).catch(() => {});
  const dt = Date.now() - t0;
  ok(await main.evaluate(s => JR.watch.some(w => w.symbol === s) && document.getElementById('jr-root').textContent.includes(s), addSym) && dt < 1500, `${tag}: adding ${addSym} to the Tomorrow list in the pop-out shows in the main Journal Watchlist in ${dt} ms (${next})`);
  ok(await pop.evaluate(() => !!document.getElementById('jr-eod')), `${tag}: the pop-out stays open after an add`);
  // remove in the main window → gone in the pop-out
  const wid = await main.evaluate(s => JR.watch.find(w => w.symbol === s).id, addSym); const t1 = Date.now();
  await main.evaluate(id => jrWatchDel(id), wid);
  await waitFn(pop, s => !JR.watch.some(w => w.symbol === s), addSym, 3000).catch(() => {});
  ok(await pop.evaluate(s => !JR.watch.some(w => w.symbol === s), addSym) && Date.now() - t1 < 1500, `${tag}: removing it in the main window removes it in the pop-out in ${Date.now() - t1} ms`);
  // fresh scan results reach the main app
  await pop.evaluate(() => { JR.eod.data.live = null; jrEodScan(); }); await main.waitForTimeout(800);
  ok(await main.evaluate(() => !!(JR.eod && JR.eod.data.live && JR.eod.data.live.rows.length)), `${tag}: a fresh scan in the pop-out is also known to the main app`);
  // ===== closing the pop-out
  await pop.close(); await main.waitForTimeout(500);
  await main.evaluate(() => goPage('journal', null)); await main.evaluate(() => jrEodScan('small', 'live')); await waitFn(main, () => !!document.getElementById('jr-eod') && document.querySelectorAll('#jr-eod-tbl tr').length > 3);
  ok(await main.evaluate(() => !!document.getElementById('jr-eod') && getComputedStyle(document.getElementById('jr-eod')).position === 'fixed'), `${tag}: after closing the pop-out the main app works and 🔎 Scan opens the in-app window again`);
  // ===== Journal Watchlist pop-out
  await main.evaluate(() => { jrEodClose(); JR.tab = 'watch'; JR.d = jrNextTD(); jrRender(); });
  ok(await visible(main, '#jr-root .pop-btn'), `${tag}: the Journal Watchlist tab has a "⧉ Pop out" button`);
  await main.evaluate(() => jrWatchAdd('penny', ['TKX'], false, jrNextTD()));
  const [wp] = await Promise.all([ctx.waitForEvent('page'), main.click('#jr-root .pop-btn')]);
  await wp.waitForLoadState(); await waitFn(wp, () => JR.loaded && document.getElementById('jr-root') && document.getElementById('jr-root').textContent.includes('TKX'), null, 20000);
  const wv = await wp.evaluate(() => { const vis = s => [...document.querySelectorAll(s)].some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).display !== 'none'; }); return { header: vis('.header'), tabs: vis('.jr-hd [onclick^="jrTab("]'), other: [...document.querySelectorAll('.page')].filter(p => getComputedStyle(p).display !== 'none').map(p => p.id), pw: document.documentElement.scrollWidth, vw: innerWidth, gate: !!document.getElementById('spa-gate'), tab: JR.tab }; });
  ok(/view=watch/.test(wp.url()) && await wp.title() === 'StockPulse · Watchlist' && !wv.header && !wv.tabs && wv.other.join() === 'page-journal' && !wv.gate && wv.tab === 'watch' && wv.pw === wv.vw, `${tag}: Watchlist pop-out "${await wp.title()}" shows only the Watchlist, no menu or tabs, TKX is on its list, no login`);
  await main.evaluate(() => jrWatchAdd('penny', ['TKY'], false, jrNextTD())); await waitFn(wp, () => document.getElementById('jr-root').textContent.includes('TKY'), null, 3000).catch(() => {});
  ok(await wp.evaluate(() => document.getElementById('jr-root').textContent.includes('TKY')), `${tag}: an add in the main window shows in the Watchlist pop-out at once`);
  const wid2 = await wp.evaluate(() => JR.watch.find(w => w.symbol === 'TKY').id); await wp.evaluate(id => jrWatchDel(id), wid2);
  await waitFn(main, () => !JR.watch.some(w => w.symbol === 'TKY'), null, 3000).catch(() => {});
  ok(await main.evaluate(() => !JR.watch.some(w => w.symbol === 'TKY')), `${tag}: a remove in the pop-out reaches the main window`);
  const wopens = await main.evaluate(() => window.__opens), wpages = ctx.pages().length; await main.evaluate(() => popOpen('watch')); ok(ctx.pages().length === wpages && await main.evaluate(() => window.__opens) === wopens, `${tag}: a second Pop out of the Watchlist focuses the same window`);
  await wp.close();
  const e = st.errs; ok(e.length === 0, `${tag}: no console errors${e.length ? ' → ' + e[0].slice(0, 160) : ''}`);
  await browser.close();
  // ===== no session: the pop-out shows the normal login and nothing breaks
  const n = await newCtx(bt, { viewport: { width: 1000, height: 700 } }, { noSession: true });
  const np = await n.ctx.newPage(); await np.goto(BASE + '/?view=scan'); await np.waitForTimeout(1500);
  const lg = await np.evaluate(() => ({ gate: !!document.getElementById('spa-gate'), form: !!document.querySelector('#spa-gate input[type=password]'), scan: !!document.getElementById('jr-eod') }));
  ok(lg.gate && lg.form && !lg.scan && n.st.errs.length === 0, `${tag}: with no session the pop-out shows the normal sign-in and nothing breaks${n.st.errs.length ? ' → ' + n.st.errs[0] : ''}`);
  await n.browser.close();
  // ===== blocked pop-up
  const b = await newCtx(bt, { viewport: { width: 1400, height: 900 } }, { blocked: true });
  const bp = await mainPage(b.ctx); await bp.evaluate(() => goPage('journal', null)); await bp.evaluate(() => jrEodScan('small', 'live')); await waitFn(bp, () => document.querySelectorAll('#jr-eod-tbl tr').length > 3);
  await bp.click('#jr-eod .pop-btn'); await bp.waitForTimeout(400);
  const msg = await bp.evaluate(() => document.getElementById('toasts').textContent);
  ok(/Your browser blocked the pop-out — allow pop-ups for propsst\.evolutionx4u\.com/.test(msg) && await bp.evaluate(() => !!document.getElementById('jr-eod')), `${tag}: a blocked pop-up shows "Your browser blocked the pop-out — allow pop-ups for propsst.evolutionx4u.com" and keeps the in-app window`);
  await b.browser.close();
  // ===== phone: no button, widths unchanged
  const ph = await newCtx(bt, { viewport: { width: 375, height: 667 }, hasTouch: true, deviceScaleFactor: 2 });
  const pp = await mainPage(ph.ctx); await pp.evaluate(() => goPage('journal', null)); await pp.evaluate(() => jrEodScan('small', 'live')); await waitFn(pp, () => document.querySelectorAll('#jr-eod-tbl tr').length > 3);
  const w1 = await pp.evaluate(() => ({ btn: [...document.querySelectorAll('.pop-btn')].some(e => e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none'), doc: document.documentElement.scrollWidth, vw: innerWidth }));
  await pp.evaluate(() => { jrEodClose(); JR.tab = 'watch'; jrRender(); }); const w2 = await pp.evaluate(() => ({ btn: [...document.querySelectorAll('.pop-btn')].some(e => e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none'), n: document.querySelectorAll('.pop-btn').length, doc: document.documentElement.scrollWidth, vw: innerWidth }));
  ok(!w1.btn && !w2.btn && w1.doc === w1.vw && w2.doc === w2.vw, `${tag.replace('1400x900', '375x667')}: phone: no Pop out button on the Scan window or the Watchlist tab (${w2.n} hidden), page width ${w1.doc}/${w2.doc}`);
  ok(ph.st.errs.length === 0, `${tag.replace('1400x900', '375x667')}: no console errors`);
  await ph.browser.close();
}
for (const [bt, bname] of [[chromium, 'chromium'], [webkit, 'webkit']].filter(x => !process.env.ONLY || x[1] === process.env.ONLY)) await run(bt, bname);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
