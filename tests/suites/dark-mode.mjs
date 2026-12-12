import { chromium, webkit, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
let CUR = html; const S2 = OUT;
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(CUR); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const IGNORE = /Failed to load resource|net::ERR|finance\.yahoo\.com|Access-Control|favicon/;
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const now = new Date().toISOString();
const SYM = 'AAPL';
const rows = {
  jr_watch: ['AAPL','GOOGL','BRK.B','F','SOFI'].map((s, i) => ({ id: i + 1, d: TODAY, symbol: s, kind: 'penny', note: null })),
  jr_trades: [{ id: 10, d: TODAY, kind: 'penny', symbol: SYM, qty: 10, entry: 2, exit: null, rules: {} }, { id: 11, d: TODAY, kind: 'penny', symbol: '', qty: null, entry: null, exit: null, rules: {} }],
  jr_plans: [{ id: 1, d: TODAY, kind: 'penny', symbol: SYM, price: 2, qty: 100, stop_pct: 15, rules: {}, adds: [] }, { id: 2, d: TODAY, kind: 'penny', symbol: null, rules: {}, adds: [] }],
  single_pattern: [{ symbol: SYM, name: 'Apple', tier: 'penny', signal_date: TODAY, close: 3, stop: 2.8, target: 3.5, status: 'open', rsi10: [], down5: 4 }],
  earnings_manual: [{ symbol: SYM, next_date: TODAY }],
  omen_daily_summary: [{ trading_date: TODAY, symbol: SYM, call_premium: 5e6, put_premium: 1e6, call_contracts: 100, put_contracts: 20, total_premium: 6e6 }],
};
const RPC = {
  sp_compare_rows: [{ symbol: SYM, name: 'Apple', list: 'mag7', close: 200 }],
  tg_feed: [{ id: 1, at: now, text: `🚀 ${SYM} +4% in 1 min · $3.10 (from $2.95) · +12% today` }],
  jr_live_scan: [{ symbol: SYM, close: 3.1, chg: 12, rv: 2, dollars: 1e6, score: 5, sess: 'regular', d: TODAY }],
  current_feed: [{ symbol: SYM, pattern: 'Hammer', pattern_type: 'Hammer', signal_date: TODAY, as_of: TODAY, direction: 'bullish', price: 3, entry_price: 3, outcome: null }],
  get_omen_top_calls: [{ symbol: SYM, call_contracts: 100, put_contracts: 10, call_premium: 1e6, put_premium: 1e5, ratio: 10 }],
  get_omen_top_puts: [{ symbol: SYM, call_contracts: 10, put_contracts: 100, call_premium: 1e5, put_premium: 1e6, ratio: 0.1 }],
};
// Each list: how to fill it with one AAPL row, and the box the rows live in.
const wrap = (page, pageName, html) => `goPage('${pageName}', null); await sleep(500); let box = document.getElementById('tst-box'); if (box) box.remove(); box = document.createElement('div'); box.id = 'tst-box'; document.getElementById('page-${pageName}').prepend(box); box.innerHTML = ${html};`;
const LISTS = [
  ['Watchlist', `goPage('watchlist', null); await sleep(400); document.getElementById('wl-search').value = 'AAPL'; renderWatchlist(true);`, '#watchlist-body'],
  ['Journal → Watchlist', `JR.tab = 'watch'; goPage('journal', null); await sleep(900); jrEodClose(); JR.d = '${TODAY}'; jrRender();`, '#jr-root'],
  ['Journal → Today cards', `JR.tab = 'today'; goPage('journal', null); await sleep(900); jrEodClose(); JR.d = '${TODAY}'; jrRender(); jrCardAll(true);`, '#jr-root'],
  ['Journal → Open positions', `JR.tab = 'open'; goPage('journal', null); await sleep(700); jrEodClose(); jrRender();`, '#jr-root'],
  ['Journal → Plan', `localStorage.setItem('jr_plan_open', '[1]'); JR.tab = 'plan'; goPage('journal', null); await sleep(700); jrEodClose(); JR.d = '${TODAY}'; jrRender();`, '#jr-root'],
  ['Scan window', `goPage('journal', null); await jrEodScan('small', 'live'); await sleep(900);`, '#jr-eod-tbl'],
  ['Single Pattern Small', `spOpenGroup('penny', null); await sleep(1200); _spRender();`, '#page-singlepattern', { newsOnly: true }],
  ['Single Pattern MAG 7 +', `spOpenGroup('large', null); await sleep(500); spSetTier('compare'); await sleep(900);`, '#page-singlepattern', { newsOnly: true }],
  ['Telegram News', `goPage('telegram', null); await sleep(1500); tgRender();`, '#page-telegram'],
  ['News Scanner', `goPage('news', null); await sleep(200); currentNewsFilter = 'all'; newsData = [{ sym: 'AAPL', headline: 'x', url: '#', datetime: Date.now(), sentiment: { label: 'bull', score: .6, impact: 'High' } }]; renderNewsFeed();`, '#news-feed'],
  ['History / Outlook', `goPage('history', null); await sleep(300); await renderHistory(); await sleep(600);`, '#hist-body'],
  ['Momentum row', wrap(0, 'momentum', `_momRow({ id: 1, symbol: 'AAPL', category: 'x' })`), '#tst-box'],
  ['Momentum search', wrap(0, 'momentum', `(_swingData = [{ id: 1, symbol: 'AAPL', security: 'Apple' }], _momSearchResults('AAPL'))`), '#tst-box'],
  ['Scanners row', wrap(0, 'scanners', `_scRow({ id: 1, symbol: 'AAPL' })`), '#tst-box'],
  ['Scanners 10x row', wrap(0, 'scanners', `_scRowTenx({ id: 1, symbol: 'AAPL' })`), '#tst-box'],
  ['Flow Predictor', wrap(0, 'flowpredict', `renderP1Row({ symbol: 'AAPL', direction: 'UP', setupClass: 'SWING', convictionSkew: 70, history: [], days: {}, callPremium: 1, putPremium: 1, totalPremium: 2, targets: [], dates: [] }, 1, [])`), '#tst-box'],
  ['Options Flow feed', `goPage('flow', null); await sleep(500); currentFlowFilter = 'all'; _ofTickerFilter = null; flowData = [{ symbol: 'AAPL', cp: 'Call', strike: 200, expiry: '2027-01-15', premium: '1000000', volume: '100', oi: '10', spread: 'ask', flag: 'S', price: 2, time: '10:00', date: '${TODAY}' }]; renderFlowBody();`, '#flow-body'],
  ['Options Flow top calls', `goPage('flow', null); await sleep(500); await loadOfTopFlow('${TODAY}'); await sleep(300);`, '#of-top-calls-body'],
  ['Closed sales (Journal → Open positions)', `JR.tab = 'open'; goPage('tradelog', null); await sleep(900); jrEodClose(); jrRender(); _tlData = [{ id: 1, symbol: 'AAPL', sold_date: '${TODAY}', shares: 10, entry_price: 1, sold_price: 2, realized_pnl_pct: 100, realized_pnl_dollar: 10 }]; renderTradeLog();`, '#tl-root'],
  ['Earnings logged', `goPage('earnings', null); await sleep(300); await loadEarningsProfiles(); await sleep(500);`, '#earn-list-body'],
  ['Earnings flow', `goPage('earnings', null); await sleep(900); _earnFlowFilter = 'ALL'; _earnFlowRender([{ symbol: 'AAPL', next_date: '${TODAY}', days_to: 0 }]);`, '#eflow-body'],
  ['Earnings calendar', `goPage('earnings', null); await sleep(900); _ecalRender([{ symbol: 'AAPL', report_date: '${TODAY}', days_to: 0 }]);`, '#ecal-body'],
  ['ThinkorSwim swing', wrap(0, 'toscsv', `'<div id="tos-swing-wrap"></div>'`) + ` document.querySelectorAll('#tos-swing-wrap').forEach(e => { if (!e.closest('#tst-box')) e.id = 'x-old'; }); _swingSetupCache = new Map([['AAPL', { ticker: 'AAPL' }]]); _tosRenderSwingTable();`, '#tst-box'],
  ['ThinkorSwim tickers', wrap(0, 'toscsv', `'<div id="tos-ticker-list"></div>'`) + ` document.querySelectorAll('#tos-ticker-list').forEach(e => { if (!e.closest('#tst-box')) e.id = 'x-old2'; }); _tosBatchResults = [{ status: 'ok', ticker: 'AAPL', snapshotDate: '${TODAY}', rows: [], expiries: [], filename: 'a.csv' }]; _tosRenderTickerList();`, '#tst-box'],
  ['Range Scan', wrap(0, 'rangescan', `_rsRenderRow({ symbol: 'AAPL', source_list: '', price: 3 })`), '#tst-box'],
  ['Morning movers', `goPage('morning', null); await sleep(600); MOCK.AAPL = MOCK.AAPL || { p: 200, dp: 1, d: 2 }; renderMoverLists();`, '#gainers, #losers'],
  ['Morning picks', `goPage('morning', null); await sleep(400); predictions = [{ sym: 'AAPL', dir: 'bull', finalScore: 60 }]; renderMorningPicks();`, '#morning-picks'],
  ['Morning alerts', `goPage('morning', null); await sleep(400); alerts = [{ sym: 'AAPL', msg: 'm', time: 't', type: 'bull' }]; renderAlertsMini();`, '#morning-alerts'],
  ['Morning top flow', `goPage('morning', null); await sleep(400); await renderBriefTopFlow(); await sleep(400);`, '#brief-top-flow-list'],
  ['Market Map buy watch', `await showMarketMap(); await sleep(900); document.getElementById('mm-inner').innerHTML = '<div id="mm-buwatch-panel"></div><div id="mm-positions-panel"></div>'; _mmSearch = ''; _mmBuyWatch = [{ sym: 'AAPL', score: 60, listed: true, price: 3, chg: 1, premium: 0 }]; _mmRenderBuyWatchPanel();`, '#mm-buwatch-panel'],
  ['Market Map positions', `await showMarketMap(); await sleep(900); document.getElementById('mm-inner').innerHTML = '<div id="mm-positions-panel"></div>'; _mmPositions = { held: [{ id: 1, symbol: 'AAPL', shares: 10, entry_price: 1, last: 2, remainingShares: 10, soldShares: 0 }], watch: [] }; _mmRenderPositionsPanel();`, '#mm-positions-panel'],
];
async function boot(bt, opts) {
  const browser = await bt.launch(); const ctx = await browser.newContext(opts); const errs = [];
  await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); } catch (_) {} }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (p.endsWith('/rpc/ticker_brief')) return route.fulfill({ json: { symbol: SYM, news: [{ headline: 'Apple headline', url: '#', source: 'w', published_at: now }], news_at: now, tried_at: now, summary: 's' } });
    if (p.includes('/rpc/')) return route.fulfill({ json: RPC[p.split('/').pop()] || [] });
    if (m !== 'GET') return route.fulfill({ status: 201, json: [] });
    const table = p.split('/').pop();
    return route.fulfill({ json: rows[table] || [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push('PAGEERROR ' + e.message)); page.on('console', c => { if (c.type() === 'error' && !IGNORE.test(c.text())) errs.push(c.text()); });
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof openSymNews === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.waitForTimeout(800);
  return { browser, page, errs };
}


const daily = []; for (let i = 300; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5); if ([0, 6].includes(d.getUTCDay())) continue; daily.push({ symbol: 'AAPL', trading_date: d.toISOString().slice(0, 10), open: 200, high: 203, low: 198, close: 201 + Math.sin(i), volume: 1e6 }); }
rows.price_history = daily;
const look = (page, sel) => page.evaluate(s => [...document.querySelectorAll(s)].filter(b => b.getClientRects().length).map(b => { const c = getComputedStyle(b), i = b.querySelector('svg.symico'); let op = 1, fl = []; for (let e = b; e; e = e.parentElement) { const x = getComputedStyle(e); op *= +x.opacity; if (x.filter !== 'none') fl.push(x.filter); if (x.backdropFilter && x.backdropFilter !== 'none' && e !== document.body) fl.push('backdrop'); } return { bg: c.backgroundColor, op, f: fl.join() || 'none', bc: c.borderTopColor, bw: c.borderTopWidth, r: c.borderTopLeftRadius, color: c.color, iw: i ? Math.round(i.getBoundingClientRect().width) : 0, t: b.title }; }), sel);
async function style(page, sel, label) {
  const a = await look(page, sel), x = a[0] || {};
  ok(a.length >= 2 && a.every(v => v.bg === 'rgb(29, 78, 216)' && v.op === 1 && v.f === 'none' && v.bc === 'rgb(30, 58, 138)' && v.bw === '2px' && v.r === '5px' && v.color === 'rgb(255, 255, 255)' && v.iw >= 15 && v.t), `${label}: n=${a.length} bg ${x.bg} · opacity ${x.op} · filter ${x.f} · border ${x.bw} ${x.bc} · text ${x.color} · icon ${x.iw}px`);
}
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h] of [[1400, 900], [390, 844]]) {
  const phone = w < 600;
  const { browser, page, errs } = await boot(bt, { viewport: { width: w, height: h }, hasTouch: phone, deviceScaleFactor: 2 });
  const go = js => page.evaluate(`(async () => { const sleep = ms => new Promise(r => setTimeout(r, ms)); ${js} })()`);
  const shot = async () => {};
  const shown = id => page.evaluate(i => { const e = document.getElementById(i); return !!e && getComputedStyle(e).display !== 'none'; }, id);
  const onTop = s => page.evaluate(q => { const el = document.querySelector(q), r = el.getBoundingClientRect(); const t = document.elementFromPoint(Math.min(innerWidth - 3, Math.max(3, r.left + r.width / 2)), Math.min(innerHeight - 3, Math.max(3, r.top + Math.min(r.height / 2, 60)))); return !!t && !!t.closest(q); }, s);
  const state = () => page.evaluate(() => { const H = JC.full; const r = H && H.ch.timeScale().getVisibleLogicalRange(); return JSON.stringify([JC.sym, JC.tf, JC.yrs, JC.pz, r && [r.from.toFixed(1), r.to.toFixed(1)]]); });
  // news + pattern over a chart: open, close, and the chart is the same one in the same view
  async function overChart(scope, chartId, label, openTools) {
    const before = chartId === 'jc-full' ? await state() : null;
    for (const [title, panel] of [['News', 'sym-news'], ['Single Pattern', 'hover-popup']]) {
      if (openTools) await openTools();
      await page.locator(`${scope} .jc-symbtn[title="${title}"]:visible`).first().click();
      await page.waitForFunction(i => { const e = document.getElementById(i); return e && getComputedStyle(e).display !== 'none'; }, panel, { timeout: 10000 }); await page.waitForTimeout(700);
      ok(await onTop('#' + panel) && await shown(chartId), `${label}: ${title} opens on top, chart stays open`);
      if (panel === 'sym-news') await page.click('#sym-news button[aria-label="Close"]'); else await page.evaluate(() => hideHoverPopup());
      await page.waitForTimeout(250);
      ok(await shown(chartId) && !(await shown(panel)) && (before === null || before === await state()), `${label}: closing ${title} returns to the same chart${before ? ' (time frame + zoom/scroll ' + before + ')' : ''}`);
    }
  }
  for (const light of [false, true]) {
    await page.evaluate(l => document.body.classList.toggle('light-mode', l), light);
    const tag = `${bn} ${w} ${light ? 'light' : 'dark'}`;
    await go("goPage('watchlist', null); await sleep(600); renderWatchlist(true);"); await page.waitForTimeout(300);
    await style(page, '#watchlist-body .wl-symbtn', `${tag} Watchlist row`);
    if (!phone) { const b = page.locator('#watchlist-body .wl-symbtn:visible').first(); await b.hover(); await page.waitForTimeout(150); ok(await b.evaluate(e => getComputedStyle(e).backgroundColor === 'rgb(30, 64, 175)' && getComputedStyle(e).filter === 'none'), `${tag}: hover rgb(30, 64, 175)`); await page.mouse.down(); await page.waitForTimeout(100); ok(await b.evaluate(e => getComputedStyle(e).backgroundColor === 'rgb(30, 64, 175)' && getComputedStyle(e).filter === 'none'), `${tag}: pressed rgb(30, 64, 175), no filter`); await page.mouse.move(0, 0); await page.mouse.up(); await page.evaluate(() => closeSymNews()); }
    await go(LISTS[1][1]); await page.waitForTimeout(500);
    await style(page, '#jr-root .wl-symbtn', `${tag} Journal → Watchlist row`);
    await page.locator('#jr-root .wl-symbtn').first().scrollIntoViewIfNeeded(); if (!light) await shot('journal_watch_row');
    await page.locator('#jr-root button:has-text("📈 Chart")').first().click(); await page.waitForFunction(() => JC.full && JC.full.cs, null, { timeout: 20000 }); await page.waitForTimeout(600);
    await page.evaluate(() => { jcSet('W'); }); await page.waitForFunction(() => JC.full && JC.full.cs && JC.tf === 'W', null, { timeout: 20000 }); await page.waitForTimeout(800);
    await page.evaluate(() => jcZoom(0.7)); await page.waitForTimeout(400);
    const tools = phone ? async () => { if (!(await page.evaluate(() => document.getElementById('jc-full').classList.contains('jc-tools-open')))) { await page.click('#jc-full .jc-toolsbtn'); await page.waitForTimeout(300); } } : null;
    if (tools) await tools();
    await style(page, '#jc-full .jc-symbtn', `${tag} full chart ${phone ? '⚙ Tools' : 'header'}`); if (!light) await shot('journal_chart_header');
    await overChart('#jc-full', 'jc-full', `${tag} Journal → full chart`, tools);
    await page.evaluate(() => { jcCloseFull(); jcSet && (JC.tf = 'D'); showHoverPopup('AAPL'); }); await page.waitForSelector('#hover-popup #jc-pop .jc-symbtn', { state: 'attached' }); await page.waitForTimeout(500);
    await style(page, '#hover-popup .jc-symbtn', `${tag} stock pop-up chart`); await page.evaluate(() => hideHoverPopup());
    await go("JR.tab = 'open'; goPage('journal', null); await sleep(700); jrEodClose(); jrRender(); await jrOpenCardModal(10); await sleep(600);");
    await style(page, '#jr-cm .jc-symbtn', `${tag} Journal trade-card chart`); if (!light) await shot('journal_trade_chart');
    await overChart('#jr-cm', 'jr-cm', `${tag} Journal trade-card chart`); await page.evaluate(() => jrCmClose(true));
    await go("goPage('morning', null); await sleep(800);");
    await style(page, '#page-morning .jc-symbtn', `${tag} Market chart (Morning Brief)`);
    await page.locator('#page-morning .jc-symbtn').first().scrollIntoViewIfNeeded(); if (!light) await shot('market_chart');
    await page.locator('#page-morning .jc-symbtn[title="News"]').click(); await page.waitForTimeout(700); ok(await shown('sym-news') && await page.evaluate(() => /SPY/.test(document.getElementById('sym-news').textContent)), `${tag}: Market chart News opens for its symbol (SPY)`); await page.evaluate(() => closeSymNews());
  }
  // Journal Watchlist pop-out window
  await page.goto(BASE + '/?view=watch'); await page.waitForFunction(() => window.document.querySelector('#jr-root button'), null, { timeout: 20000 }); await page.waitForTimeout(1200);
  await page.evaluate(() => jcOpenFull('AAPL')); await page.waitForFunction(() => JC.full && JC.full.cs, null, { timeout: 20000 });
  if (phone) await page.click('#jc-full .jc-toolsbtn'); await page.waitForTimeout(400);
  await style(page, '#jc-full .jc-symbtn', `${bn} ${w} pop-out window full chart`);
  ok(!errs.length, `${bn} ${w}: no console errors ${errs[0] || ''}`); await browser.close();
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);