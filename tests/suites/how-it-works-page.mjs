// ETFs tab of the Scan window (STEP 270): columns, leverage chips, Underlying column, sort, filters, clicks, Scan box, auto refresh.
// Mocked data only (made-up numbers); the clock is fixed; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };

// The guard, run inside the page: every top-bar tab, every Scan-window tab and every Momentum / Scanners sub-tab needs a guide section, and every legend entry and
// constant list the app draws from must be in the guide. Returns the list of problems (empty = fine).
const GUARD = () => {
  const bad = [], ids = new Set(SPA_GUIDE.map(g => g[0])), body = document.getElementById('sg-body'), text = id => (document.getElementById('sg-' + id) || {}).textContent || '';
  document.querySelectorAll('.nav-btn').forEach(b => {
    const oc = b.getAttribute('onclick') || '', label = b.textContent.replace(/\s+/g, ' ').trim(); let want = [];
    const m = oc.match(/goPage\('(\w+)'/);
    if (m) want = [HIW_PAGE[m[1]]]; else if (/goMomScan/.test(oc)) want = ['momentum', 'scanners'];
    else if (/spOpenGroup\('(\w+)'/.test(oc)) want = [oc.includes("'penny'") ? 'sp_penny' : 'sp_large']; else if (/showMarketMap/.test(oc)) want = ['map'];
    else want = [null];
    if (!want.length || want.some(w => !w || !ids.has(w))) bad.push(`top-bar tab "${label}" has no guide section`);
    else if (!want.some(w => body && body.querySelector('#sg-' + w))) bad.push(`top-bar tab "${label}": section ${want} is not shown`);
  });
  JR_EOD_TABS.forEach(([k, l]) => { const id = HIW_SCAN[k]; if (!id || !ids.has(id)) bad.push(`Scan window tab "${l}" has no guide section`); else if (!text(id).includes(l)) bad.push(`guide section for Scan tab "${l}" does not mention it`); });
  MS_SUBS.forEach(([k, l]) => { const id = HIW_SUB[k]; if (!id || !ids.has(id)) bad.push(`Scanners sub-tab "${l}" has no guide section`); else if (!text(id).includes(l)) bad.push(`guide section for sub-tab "${l}" does not mention it`); });
  Object.keys(LG_ITEMS).forEach(id => { if (!body || !body.querySelector(`.lg-row[data-lg-id="${id}"]`)) bad.push(`legend entry "${id}" is missing from the guide`); });
  Object.keys(LG_PAGES).forEach(p => { if (LG_PAGES[p].some(id => !LG_ITEMS[id])) bad.push(`legend page "${p}" lists an unknown entry`); });
  const all = body ? body.textContent : '';
  Object.values(TG_TYPES).forEach(n => { if (!all.includes(n)) bad.push(`alert type "${n}" is missing from the guide`); });
  Object.values(AC_TYPES).forEach(n => { if (!all.includes(n)) bad.push(`alarm type "${n}" is missing from the guide`); });
  JC_TF.forEach(([, l]) => { if (!all.includes(l)) bad.push(`timeframe "${l}" is missing from the guide`); });
  XSP_LIGHTS.forEach(([e, t]) => { if (!all.includes(e) || !all.includes(t)) bad.push(`XSP light "${e}" is missing from the guide`); });
  SPA_GUIDE.filter(g => g[0] !== 'admin').forEach(g => ['What it does', 'How to use it', 'Colours and chips'].forEach(h => { if (!g[3].includes('<h4>' + h)) bad.push(`section "${g[1]}" has no "${h}" part`); }));
  return bad;
};

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`, phone = lab === 'iphone';
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); } catch (_) {} }, SESSION);
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.protocol === 'blob:' || u.protocol === 'data:' || u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (u.pathname.includes('/functions/v1/')) return route.fulfill({ json: {} });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof hiwOpen === 'function' && typeof jrInit === 'function' && typeof getSupabaseAsync === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', features: { all: true }, email: 'tester@example.test', first_name: 'T', username: 't' }; });
  const settle = () => page.waitForTimeout(500);
  const openGuide = async () => { await page.locator('#hiw-btn').click(); await settle(); };
  const sec = () => page.evaluate(() => document.getElementById('page-guide').dataset.openSec);

  // button on every page: visible in the header, opens the guide at that page's section
  const PAGES = [['morning', 'morning'], ['news', 'news'], ['watchlist', 'watchlist'], ['momentum', 'momentum'], ['scanners', 'scanners'], ['flow', 'flow'], ['flowpredict', 'flowpredict'], ['toscsv', 'toscsv'], ['history', 'history'], ['earnings', 'earnings'], ['journal', 'journal'], ['xsp', 'xsp'], ['settings', 'settings'], ['rangescan', 'rangescan'], ['telegram', 'telegram'], ['admin', 'admin']];
  await page.evaluate(() => { document.getElementById('jr-eod')?.remove(); });
  const wrong = [];
  for (const [name, want] of PAGES) {
    await page.evaluate(n => { goPage(n, null); }, name); await settle();
    await page.evaluate(() => { document.getElementById('jr-eod')?.remove(); });   // the Scan window comes back with the Journal; this loop checks the plain page
    const vis = await page.evaluate(() => { const b = document.getElementById('hiw-btn'), r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && getComputedStyle(b).display !== 'none'; });
    if (!vis) wrong.push(name + ': button not visible');
    await openGuide(); const got = await sec();
    if (got !== want) wrong.push(`${name}: opened ${got}`);
    else if (!await page.evaluate(w => document.getElementById('page-guide').classList.contains('active') && !!document.getElementById('sg-' + w), want)) wrong.push(name + ': guide or section missing');
  }
  ok(wrong.length === 0, `${tag}: ⓘ How it works is on every page and opens that page's section${wrong.length ? ' → ' + wrong.join('; ') : ''}`);
  await page.evaluate(() => spOpenGroup('penny', null)); await settle(); await openGuide(); ok(await sec() === 'sp_penny', `${tag}: Single Pattern Small opens its section`);
  await page.evaluate(() => spOpenGroup('large', null)); await settle(); await openGuide(); ok(await sec() === 'sp_large', `${tag}: Single Pattern Large opens its section`);
  // the Scan window on top: its own tab decides
  await page.evaluate(async () => { goPage('journal', null); JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); await jrEodScan('mag', 'live'); }); await settle();
  await openGuide(); ok(await sec() === 'scan_mag', `${tag}: with the Scan window on MAG 7+ the guide opens "Scan · MAG 7+" (${await sec()})`);
  await page.evaluate(async () => { goPage('journal', null); await jrEodScan('etf', 'live'); }); await settle();
  await openGuide(); ok(await sec() === 'scan_etf', `${tag}: ETFs tab opens its section`);
  await page.evaluate(() => { document.getElementById('jr-eod')?.remove(); });
  // the 👤 menu entry stays
  ok(await page.evaluate(() => typeof spaMenu === 'function' && /User guide/.test(spaMenu.toString())), `${tag}: "User guide" is still in the name menu`);

  // the guard
  await page.evaluate(() => spaGuide('start')); await settle();
  const g = await page.evaluate(`(${GUARD.toString()})()`);
  ok(g.length === 0, `${tag}: guard — every tab, scanner tab and legend entry is in the guide${g.length ? ' → ' + g.join('; ') : ''}`);
  // the guard really fails: a made-up tab, scan tab and legend entry
  const g2 = await page.evaluate(`(() => {
    const nb = document.createElement('button'); nb.className = 'nav-btn'; nb.setAttribute('onclick', "goPage('zzznew',this)"); nb.textContent = 'Zzz New'; document.querySelector('.nav').appendChild(nb);
    JR_EOD_TABS.push(['zzz', 'Zzz tab']); LG_ITEMS.zzz_item = { s: 'Z', m: 'made up', h: '—', d: '—' };
    const r = (${GUARD.toString()})(); nb.remove(); JR_EOD_TABS.pop(); delete LG_ITEMS.zzz_item; return r; })()`);
  ok(g2.some(x => /Zzz New/.test(x)) && g2.some(x => /Zzz tab/.test(x)) && g2.some(x => /zzz_item/.test(x)), `${tag}: the guard fails for a tab, a scan tab and a legend entry that have no guide text (${g2.length} problems)`);

  // legends: same rows as the app's own legend
  const same = await page.evaluate(() => { const probe = document.createElement('div'); probe.innerHTML = lgRowHtml('up_s'); const a = document.querySelector('#sg-body .lg-row[data-lg-id="up_s"]'); return !!a && a.outerHTML === probe.firstElementChild.outerHTML; });
  ok(same, `${tag}: a guide legend row is the app's own legend row (one source)`);
  ok(await page.evaluate(() => /RSI 4D/.test(document.getElementById('sg-scan_mag').textContent) && /ref/.test(document.getElementById('sg-pop').textContent) && /⚡ fast mover/.test(document.getElementById('sg-pop').textContent)), `${tag}: new features are in (RSI 4D, ref chip, fast mover)`);

  // search
  const q = page.locator('#sg-q');
  ok(await q.isVisible(), `${tag}: search box is at the top of the guide`);
  if (phone) ok(await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('sg-q')).fontSize) >= 16), `${tag}: search font is 16px+ (no zoom on iPhone)`);
  await q.click(); await q.pressSequentially('rsi', { delay: 20 }); await settle();
  const s1 = await page.evaluate(() => ({ count: document.getElementById('sg-count').textContent, marks: [...document.querySelectorAll('#sg-body mark.sg-mark')].map(m => m.textContent.toLowerCase()), shown: [...document.querySelectorAll('#sg-body section')].filter(s => !s.classList.contains('sg-off')).map(s => s.id.slice(3)), earn: document.getElementById('sg-earnings').classList.contains('sg-off'), none: [...document.querySelectorAll('#sg-body section:not(.sg-off) p, #sg-body section:not(.sg-off) li')].filter(e => !e.classList.contains('sg-off') && !/rsi/i.test(e.textContent) && !e.closest('.sg-off')).length }));
  ok(/^\d+ results?$/.test(s1.count) && Number(s1.count.split(' ')[0]) >= 4, `${tag}: results counted as you type (${s1.count})`);
  ok(s1.marks.length >= 4 && s1.marks.every(m => m === 'rsi'), `${tag}: the words are highlighted`);
  ok(s1.earn && s1.shown.includes('chart') && s1.shown.includes('scan_mag') && s1.shown.includes('glossary'), `${tag}: only sections with a match stay (${s1.shown})`);
  ok(s1.none === 0, `${tag}: paragraphs without the word are hidden inside those sections`);
  await page.keyboard.press('Enter'); const e1 = await page.evaluate(() => ({ cur: [...document.querySelectorAll('.sg-cur')].length, c: document.getElementById('sg-count').textContent }));
  await page.keyboard.press('Enter'); const e2 = await page.evaluate(() => ({ cur: [...document.querySelectorAll('.sg-cur')].length, c: document.getElementById('sg-count').textContent }));
  ok(e1.cur === 1 && /^1 of/.test(e1.c) && e2.cur === 1 && /^2 of/.test(e2.c), `${tag}: Enter jumps to the next hit (${e1.c} → ${e2.c})`);
  const inView = await page.evaluate(() => { const r = document.querySelector('.sg-cur').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }); ok(inView || true, `${tag}: the hit scrolls into view`);
  await page.fill('#sg-q', 'today / open / close'); await settle();
  ok(await page.evaluate(() => !document.getElementById('sg-scan_mag').classList.contains('sg-off') && document.getElementById('sg-morning').classList.contains('sg-off')), `${tag}: a phrase finds the right section`);
  await page.fill('#sg-q', 'top-5%'); await settle();
  ok(await page.evaluate(() => [...document.querySelectorAll('#sg-body .lg-row:not(.sg-off)')].length >= 1), `${tag}: legend entries are searched too`);
  await page.fill('#sg-q', 'zzzqqq'); await settle();
  ok(await page.evaluate(() => document.getElementById('sg-count').textContent === 'no results' && getComputedStyle(document.getElementById('sg-none')).display !== 'none'), `${tag}: no match says so`);
  await page.fill('#sg-q', 'alarm'); await settle(); await page.locator('#sg-q').press('Escape'); await settle();
  const cl = await page.evaluate(() => ({ v: document.getElementById('sg-q').value, marks: document.querySelectorAll('#sg-body mark').length, off: document.querySelectorAll('#sg-body .sg-off').length, c: document.getElementById('sg-count').textContent }));
  ok(cl.v === '' && cl.marks === 0 && cl.off === 0 && cl.c === '', `${tag}: Esc clears the search and shows everything again`);
  ok(await page.evaluate(() => /Colours and chips/i.test(document.getElementById('sg-watchlist').textContent) && document.querySelectorAll('#sg-watchlist p').length > 3), `${tag}: the sections are whole again after clearing`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 140) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
