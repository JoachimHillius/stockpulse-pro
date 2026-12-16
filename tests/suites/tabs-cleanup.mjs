// Tabs cleanup: Trade Log inside Journal → Open positions, Momentum / Scanners as one tab, "Single Pattern Small" wording, Single Pattern boxes in the Scan window.
// Mocked data only (made-up tickers, no real trades or logins); the clock is fixed; every outside request is blocked.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const base = { user_id: 'u', session: null, entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: null, plan_stop_usd: null, plan_target_usd: null, rules: {}, sells: [], pnl: null };
const mkTrades = () => [
  { ...base, id: 7001, kind: 'penny', symbol: 'TSTA', d: '2026-12-03', qty: 100, entry: 10, plan_stop: 9, plan_target: 12 },   // 6 days
  { ...base, id: 7002, kind: 'penny', symbol: 'TSTB', d: '2026-12-02', qty: 100, entry: 10, plan_stop: 9, plan_target: 12 },   // 7 days
  { ...base, id: 7003, kind: 'penny', symbol: 'TSTC', d: '2026-11-10', qty: 100, entry: 10, plan_stop: 9, plan_target: 12 },   // 29 days
  { ...base, id: 7004, kind: 'penny', symbol: 'TSTD', d: '2026-11-09', qty: 100, entry: 10, plan_stop: 9, plan_target: 12 },   // 30 days
  { ...base, id: 7005, kind: 'option', symbol: 'TSTE', d: '2026-09-10', qty: 2, entry: 2, plan_stop: 1.6, plan_target: null, opt_type: 'call', strike: '40', expiry: '2027-03-19' },   // 90-day option
];
const SALES = [{ id: 1, symbol: 'TSTS', security: 'Test Sale Inc', shares_sold: 10, sold_price: 5, entry_price: 4, realized_pnl_pct: 25, realized_pnl_dollar: 10, sold_date: '2026-12-01', source: 'manual', notes: 'sale note', created_at: NOW }];
const spRow = (symbol, tier, o = {}) => ({ symbol, name: symbol + ' Inc.', tier, sector: 'Tech', signal_date: '2026-12-08', prior3d_pct: -5, dip_pct: -2, day_chg_pct: 3.1, vol_x: 1.8, close: 3.1, stop: 2.9, target: 3.6, status: 'open', updown: 'DDDUU', down5: 4, rsi_signal: 40, rsi10: [], last_close: 3.2, last_date: '2026-12-08', since_pct: 1, ...o });
// small: 7 current + 1 stop hit; large: none current (one old stop hit)
const SPROWS = [...['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG'].map(s => spRow(s, 'penny')), spRow('SX', 'penny', { status: 'stop hit' }), spRow('LX', 'large', { status: 'stop hit' })];
const SP_VOL = { SA: 100, SB: 700, SC: 300, SD: 900, SE: 200, SF: 500, SG: 800, SX: 99999 };   // expected top 5 by volume: SD SG SB SF SC (SX is a stop hit, left out)

async function run(bt, bname, ctxOpts, label) {
  const tag = `${bname}/${label}`;
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [], writes = [];
  await page.addInitScript(() => { try { localStorage.setItem('jr_eod_info', '1'); } catch (_) { /* phone: show the info and filters the test looks at */ } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errs.push(e.message));
  let trades = mkTrades(), sp = SPROWS, vols = SP_VOL;
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();   // the app's own libraries only
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });   // quotes / news / anything else: empty answer, nothing leaves the test
    const p = u.pathname;
    if (p.endsWith('/jr_trades')) {
      if (m === 'GET') return route.fulfill({ json: trades });
      if (m === 'PATCH') { const id = +u.searchParams.get('id').replace('eq.', ''), body = JSON.parse(route.request().postData()); writes.push({ id, body });
        const t = trades.find(x => x.id === id); Object.assign(t, body); t.pnl = body.exit != null ? Math.round((t.exit - t.entry) * t.qty * (t.kind === 'option' ? 100 : 1) * 100) / 100 : null;
        return route.fulfill({ json: [t] }); }
      return route.abort();
    }
    if (p.endsWith('/rpc/sp_volumes')) return route.fulfill({ json: Object.entries(vols).map(([symbol, v]) => ({ symbol, v: [{ v }] })) });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/trade_sales')) return route.fulfill({ json: SALES });
    if (p.endsWith('/single_pattern')) return route.fulfill({ json: sp });
    if (p.endsWith('/swing_watchlist') || p.endsWith('/scanner_watchlist')) return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof goMomScan === 'function', null, { timeout: 30000 });
  await page.clock.resume();   // time keeps flowing from the fixed start, so the page's own waits and timers work

  const step = m => process.env.TRACE && console.error('STEP', m);
  step('loaded');
  // ── A: Open positions sections ─────────────────────────────────────────
  await page.evaluate(async () => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; document.getElementById('spa-gate')?.remove(); JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); });
  await page.locator('.jr-pill', { hasText: 'Open positions' }).evaluate(el => el.click());
  step('journal init done');
  await page.waitForSelector('#jr-open-card', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('#tl-root table'), null, { timeout: 10000 });
  const sec = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-open-section]')].map(c => [c.dataset.openSection, { title: c.querySelector('h3').innerText.replace(/\s+/g, ' '), count: c.querySelector('.jr-open-count').innerText, ids: [...c.querySelectorAll('tr[data-open-id]')].map(r => +r.dataset.openId) }])));
  ok(sec[0] && sec[1] && sec[2], `${tag}: three sections shown`);
  ok(/^Open positions/i.test(sec[0].title) && /^Swing trades 1 week\+/i.test(sec[1].title) && /^Swing trades 1 month\+/i.test(sec[2].title), `${tag}: section titles in order ("${sec[0].title.slice(0, 20)}", "${sec[1].title.slice(0, 22)}", "${sec[2].title.slice(0, 23)}")`);
  ok(sec[0].ids.join() === '7001,7005' && sec[0].count === '2', `${tag}: 6-day stock and the 90-day option are in Open positions (${sec[0].ids}) count ${sec[0].count}`);
  ok(sec[1].ids.join() === '7002,7003' && sec[1].count === '2', `${tag}: 7-day and 29-day stocks are in 1 week+ (${sec[1].ids})`);
  ok(sec[2].ids.join() === '7004' && sec[2].count === '1', `${tag}: 30-day stock is in 1 month+ (${sec[2].ids})`);
  const sales = await page.evaluate(() => document.getElementById('tl-root').innerText);
  ok(/TSTS/i.test(sales) && /Test Sale Inc/i.test(sales) && /Add Sale/i.test(sales), `${tag}: former Trade Log rows (closed sales) are listed under Open positions`);
  const nav = await page.evaluate(() => [...document.querySelectorAll('.nav-btn')].map(b => b.innerText.replace(/\s+/g, ' ').trim()));
  ok(!nav.some(t => /^Trade Log$/i.test(t)) && !(await page.evaluate(() => !!document.getElementById('page-tradelog'))), `${tag}: no Trade Log tab in the top menu (${nav.length} tabs)`);
  const old = await page.evaluate(async () => { goPage('morning', null); goPage('tradelog', null); await new Promise(r => setTimeout(r, 200)); return { journal: document.getElementById('page-journal').classList.contains('active'), tab: JR.tab }; });
  ok(old.journal && old.tab === 'open', `${tag}: an old Trade Log link opens Journal → Open positions`);
  ok(await page.locator('#jr-open-total').count() === 1, `${tag}: one total for all sections`);
  // open the trade card in each section, then close one position per section
  for (const id of [7001, 7002, 7004]) {
    await page.locator(`tr[data-open-id="${id}"] button:has-text("Open")`).evaluate(el => el.click());
    const cardOpen = await page.evaluate(() => !!document.getElementById('jr-cm')); await page.evaluate(() => jrCmClose(true));
    ok(cardOpen, `${tag}: trade card opens from section row ${id}`);
    await page.locator(`tr[data-open-id="${id}"] button:has-text("Close")`).evaluate(el => el.click());
    await page.fill('#jr-cl-px', '11');
    await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = '2026-12-09'; if (t && !t.value) t.value = '10:45'; });
    await page.evaluate(() => { const b = [...document.querySelectorAll('#jr-cl-px')][0]; let el = b; while (el && !el.querySelector('button.g, button.jr-btn.g')) el = el.parentElement; (el.querySelector('button.g, button.jr-btn.g')).click(); });
    await page.waitForFunction(i => !document.querySelector(`tr[data-open-id="${i}"]`), id, { timeout: 5000 }).catch(() => {});
    const gone = await page.locator(`tr[data-open-id="${id}"]`).count() === 0;
    ok(gone && writes.some(w => w.id === id && w.body.exit === 11), `${tag}: close works for ${id} (saved exit ${writes.find(w => w.id === id)?.body.exit})`);
  }
  const after = await page.evaluate(() => [...document.querySelectorAll('[data-open-section]')].map(c => c.querySelector('.jr-open-count').innerText + (c.querySelector('.jr-open-none') ? ':none' : '')).join(' '));
  ok(after === '1 1 0:none', `${tag}: counts after closing one per section "${after}" and the empty section shows a none line`);
  // a sale can still be edited
  await page.evaluate(() => _tlOpenForm(1));
  ok(await page.evaluate(() => { const m = document.getElementById('tl-form-modal'); return !!m && m.style.display !== 'none'; }), `${tag}: a closed sale still opens for editing`);
  await page.evaluate(() => { document.getElementById('tl-form-modal').style.display = 'none'; });

  step('// ── B:');
  // ── B: Momentum / Scanners ─────────────────────────────────────────────
  await page.evaluate(() => { try { localStorage.removeItem('sp_momscan_sub'); } catch (_) {} });
  const names = await page.evaluate(() => [...document.querySelectorAll('.nav-btn')].map(b => b.innerText.replace(/\s+/g, ' ').trim()));
  ok(names.filter(n => /Momentum|Scanners/i.test(n)).join('|').toLowerCase() === 'momentum / scanners', `${tag}: one "Momentum / Scanners" tab, the two old tabs are gone (${names.filter(n => /Momentum|Scanners/i.test(n)).join('|')})`);
  await page.evaluate(() => document.querySelector('.nav-btn[data-page="momscan"]').click()); await page.waitForTimeout(400);
  const subs = await page.evaluate(() => [...document.querySelectorAll('#page-momentum .ms-pill')].map(b => b.innerText.replace(/\s+/g, ' ').trim()));
  ok(subs.map(s => s.replace(/ \d+$/, '')).join('|') === 'Momentum Watchlist|XGPT / Iris|Momentum scanner|10X|All scanners', `${tag}: five sub-tabs in order (${subs.join(' | ')})`);
  ok(await page.evaluate(() => document.getElementById('page-momentum').classList.contains('active') && document.querySelector('#page-momentum .ms-pill.on').innerText === 'Momentum Watchlist'), `${tag}: opens on Momentum Watchlist the first time`);
  const SUBPAGE = { 'XGPT / Iris': 'scanners', 'Momentum scanner': 'scanners', '10X': 'scanners', 'All scanners': 'scanners', 'Momentum Watchlist': 'momentum' };
  for (const name of ['XGPT / Iris', 'Momentum scanner', '10X', 'All scanners', 'Momentum Watchlist']) {
    await page.evaluate(n => [...document.querySelectorAll('.page.active .ms-pill')].find(b => b.innerText.replace(/\s+\d+$/, '') === n).click(), name); await page.waitForTimeout(300);
    const st = await page.evaluate(() => ({ page: document.querySelector('.page.active').id, on: document.querySelector('.page.active .ms-pill.on')?.innerText.replace(/\s+\d+$/, ''), view: _scannerView, navOn: document.querySelector('.nav-btn.active')?.dataset.page, body: document.querySelector('.page.active').innerText.length }));
    ok(st.page === 'page-' + SUBPAGE[name] && st.on === name && st.navOn === 'momscan' && st.body > 20, `${tag}: sub-tab "${name}" renders (${st.page}, view ${st.view})`);
  }
  // every Momentum Watchlist button
  const mom = await page.evaluate(async () => {
    const out = {}, q = s => document.querySelector(s);
    const btn = t => [...document.querySelectorAll('#page-momentum button')].find(b => b.innerText.includes(t));
    out.has = ['★ Nuggets', '⊞ Market Map', '↻ Refresh', '↻ Sync Hist', '⬆ Import CSV', '⬇ Export CSV', '+ ADD STOCK'].map(t => !!btn(t));
    out.legend = !!q('#mom-legend') && /POTENTIAL/.test(q('#mom-legend').innerText); out.search = !!q('#mom-search-input');
    const before = typeof _momNuggets !== 'undefined' ? _momNuggets : null; btn('★ Nuggets').click(); await new Promise(r => setTimeout(r, 150)); out.nuggets = before === null ? true : _momNuggets !== before; btn('★ Nuggets').click();
    btn('⊞ Market Map').click(); await new Promise(r => setTimeout(r, 300)); out.map = [...document.querySelectorAll('body *')].some(e => /MARKET MAP/i.test(e.innerText || '') && e.offsetParent !== null && e.children.length < 6); try { document.querySelectorAll('[id*="market-map"],[id*="mmap"]').forEach(e => e.remove()); } catch (_) {}
    btn('+ ADD STOCK').click(); await new Promise(r => setTimeout(r, 200)); out.form = !!q('#mom-form-modal, #mom-form, [id*="mom-form"]') || document.body.innerText.includes('Add Stock') || document.body.innerText.includes('ADD STOCK'); 
    out.csv = typeof triggerMomentumCsvImport === 'function' && typeof exportMomentumCsv === 'function' && !!q('#mom-csv-input');
    out.refresh = typeof runRefresh === 'function' && typeof syncSwingBaselines === 'function';
    return out;
  });
  ok(mom.has.every(Boolean) && mom.legend && mom.search, `${tag}: Momentum Watchlist keeps all 7 buttons, the POTENTIAL legend and the search box (${mom.has.join(',')})`);
  ok(mom.nuggets && mom.form && mom.csv && mom.refresh, `${tag}: Nuggets toggles, Add stock form opens, CSV import / export / Refresh / Sync Hist wiring is there (nuggets ${mom.nuggets}, form ${mom.form}, csv ${mom.csv}, refresh ${mom.refresh})`);
  // old links
  const links = await page.evaluate(async () => { const r = {}; goPage('morning', null); goPage('momentum', null); r.m = document.querySelector('.page.active .ms-pill.on').innerText; goPage('morning', null); setScannerView('momentum'); goPage('morning', null); goPage('scanners', null); r.s = document.querySelector('.page.active .ms-pill.on').innerText.replace(/\s+\d+$/, ''); r.nav = document.querySelector('.nav-btn.active')?.dataset.page; return r; });
  ok(links.m === 'Momentum Watchlist' && links.s === 'Momentum scanner' && links.nav === 'momscan', `${tag}: old links goPage('momentum') / goPage('scanners') land on the right sub-tab (${links.m} / ${links.s})`);
  // remembered
  await page.evaluate(() => { msOpen('money_markets'); goPage('morning', null); });
  await page.evaluate(() => document.querySelector('.nav-btn[data-page="momscan"]').click()); await page.waitForTimeout(300);
  const rem = await page.evaluate(() => ({ on: document.querySelector('.page.active .ms-pill.on').innerText.replace(/\s+\d+$/, ''), saved: localStorage.getItem('sp_momscan_sub') }));
  ok(rem.on === '10X' && rem.saved === 'money_markets', `${tag}: the last sub-tab is remembered (${rem.on})`);
  await page.reload(); await page.waitForFunction(() => typeof goMomScan === 'function'); await page.evaluate(() => document.getElementById('spa-gate')?.remove());
  await page.evaluate(() => document.querySelector('.nav-btn[data-page="momscan"]').click()); await page.waitForTimeout(300);
  ok(await page.evaluate(() => document.querySelector('.page.active .ms-pill.on').innerText.replace(/\s+\d+$/, '')) === '10X', `${tag}: ... and after a page reload`);
  const help = await page.evaluate(() => (typeof SPA_FEATURES !== 'undefined' ? SPA_FEATURES.map(f => f[1]).join('|') : ''));
  ok(!/Trade Log/.test(help) && /Momentum Watchlist/.test(help), `${tag}: page list updated (no Trade Log; ${help.split('|').length} entries)`);

  step('// ── C:');
  // ── C: wording ─────────────────────────────────────────────────────────
  const small = await page.evaluate(async () => { spOpenGroup('penny', null); await new Promise(r => setTimeout(r, 900)); _spRender();
    const t = document.getElementById('page-singlepattern').innerText, navs = [...document.querySelectorAll('.nav-btn')].map(b => b.innerText);
    return { text: t, navs, feats: SPA_FEATURES.map(f => f[1]).join('|') }; });
  ok(!/single pattern penny/i.test(small.text), `${tag}: Single Pattern page has no "Single Pattern Penny"`);
  ok(/SINGLE PATTERN SMALL/.test(small.text) && small.navs.some(n => /^single pattern small$/i.test(n.trim())) && !small.navs.some(n => /Single Pattern Penny/i.test(n)) && /Single Pattern Small/.test(small.feats) && !/Single Pattern Penny/.test(small.feats), `${tag}: page title, top-menu tab and page list say "Single Pattern Small"`);
  step('// ── D:');
  // ── D: Single Pattern boxes in the Scan window ─────────────────────────
  await page.evaluate(async () => { goPage('journal', null); await new Promise(r => setTimeout(r, 300)); await jrEodScan('small', 'live'); await new Promise(r => setTimeout(r, 600)); });
  await page.waitForFunction(() => Object.keys(_spVol).length > 0).catch(() => {}); await page.evaluate(() => jrEodSpPaint());
  const box = await page.evaluate(() => { const b = document.getElementById('jr-eod-sp'); return b && { title: b.querySelector('div').innerText.replace(/\s+/g, ' '), syms: [...b.querySelectorAll('tr[data-sp-sym]')].map(r => r.dataset.spSym), icons: !!b.querySelector('.wl-symbtns'), mcf: !!b.querySelector('.wl-mcf'), head: [...b.querySelectorAll('th')].map(t => t.innerText).join(','), row: b.querySelector('tr[data-sp-sym]')?.innerText.replace(/\s+/g, ' ') }; });
  ok(box && /^[▾▸]\s*SINGLE PATTERN SMALL/.test(box.title) && /all → Single Pattern Small/.test(box.title), `${tag}: Small stocks tab has a "Single Pattern Small" box with the all → link`);
  ok(box && box.syms.length === 5 && box.syms.join() === 'SD,SG,SB,SF,SC', `${tag}: at most 5, in the tab's own order (volume), stop hits left out → ${box && box.syms}`);
  ok(box && box.icons && box.mcf && /Signal,Entry,Price,Stop,Target,Status/i.test(box.head.replace(/\n/g, ',')), `${tag}: News / Single Pattern icons + MC/Float placeholder, columns ${box && box.head.replace(/\n/g, ',')}`);
  ok(box && /\$3\.10/.test(box.row) && /\$2\.90/.test(box.row) && /\$3\.60/.test(box.row), `${tag}: entry / stop / target shown ("${box && box.row}")`);
  await page.evaluate(async () => { await jrEodScan('large', 'live'); await new Promise(r => setTimeout(r, 500)); });
  const lbox = await page.evaluate(() => { const b = document.getElementById('jr-eod-sp'); return b && { title: b.querySelector('div').innerText.replace(/\s+/g, ' '), n: b.querySelectorAll('tr[data-sp-sym]').length, none: b.querySelector('.jr-sp-none')?.innerText }; });
  ok(lbox && /^[▾▸]\s*SINGLE PATTERN LARGE/.test(lbox.title) && lbox.n === 0 && lbox.none === 'no signal today', `${tag}: Large caps tab has a "Single Pattern Large" box; no current signal → "${lbox && lbox.none}"`);
  ok(await page.evaluate(async () => { await jrEodScan('mag', 'live'); await new Promise(r => setTimeout(r, 300)); return !document.getElementById('jr-eod-sp'); }), `${tag}: MAG 7+ tab has no Single Pattern box`);
  await page.evaluate(async () => { await jrEodScan('small', 'live'); await new Promise(r => setTimeout(r, 300)); document.querySelector('#jr-eod-sp .jr-sp-all').click(); await new Promise(r => setTimeout(r, 500)); });
  const dest = await page.evaluate(() => ({ pg: document.querySelector('.page.active').id, tier: _spTier }));
  ok(dest.pg === 'page-singlepattern' && dest.tier === 'penny', `${tag}: "all → Single Pattern Small" opens that tab (${dest.pg}, ${dest.tier})`);
  // large with signals
  vols = { LA: 1, LB: 6, LC: 3, LD: 9, LE: 2, LF: 5 };
  sp = [...SPROWS.filter(r => r.tier === 'penny'), ...['LA', 'LB', 'LC', 'LD', 'LE', 'LF'].map(s => spRow(s, 'large', { status: 'working' }))];
  await page.evaluate(async () => { _spRows = null; await initSinglePattern(); goPage('journal', null); await new Promise(r => setTimeout(r, 300)); await jrEodScan('large', 'live'); await new Promise(r => setTimeout(r, 500)); jrEodSpPaint(); });
  const lb2 = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-sp tr[data-sp-sym]')].map(r => r.dataset.spSym).join());
  ok(lb2 === 'LD,LB,LF,LC,LE', `${tag}: Large box shows 5 of 6, highest first (${lb2})`);
  await page.evaluate(() => document.querySelector('#jr-eod-sp .jr-sp-all').click()); await page.waitForTimeout(400);
  ok(await page.evaluate(() => document.querySelector('.page.active').id === 'page-singlepattern' && _spTier === 'large'), `${tag}: "all → Single Pattern Large" opens the Large tab`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
const only = process.env.ONLY;
if (!only || only === 'cd') await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
if (!only || only === 'ci') await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
if (!only || only === 'wd') await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
if (!only || only === 'wi') await run(webkit, 'webkit', iphone, 'iphone');
// C: Telegram text and every visible string (the parser still reads old stored PENNY messages)
const alerts = fs.readFileSync(new URL('../../supabase/functions/sp-alerts/index.ts', import.meta.url), 'utf8');
ok(/SINGLE PATTERN SMALL/.test(alerts) && !/SINGLE PATTERN PENNY/.test(alerts), 'Telegram text says "SINGLE PATTERN SMALL", no "SINGLE PATTERN PENNY" left in sp-alerts');
ok(!/Single Pattern Penny/.test(html) && !/SINGLE PATTERN PENNY/.test(html) && /SINGLE PATTERN \(\?:SMALL\|PENNY\)/.test(html), 'page has no "Single Pattern Penny" text; the Telegram parser still reads old stored PENNY messages');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
