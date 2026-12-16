// Fold / unfold of the two boxes above the Scan window list ("SINGLE PATTERN SMALL / LARGE" and "SCANNED · N tickers").
// Mocked data only (made-up tickers, no real trades or logins); the clock is fixed; every outside request is blocked.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const spRow = (symbol, tier) => ({ symbol, name: symbol + ' Inc.', tier, sector: 'Tech', signal_date: '2026-12-08', prior3d_pct: -5, dip_pct: -2, day_chg_pct: 3.1, vol_x: 1.8, close: 3.1, stop: 2.9, target: 3.6, status: 'open', updown: 'DDDUU', down5: 4, rsi_signal: 40, rsi10: [], last_close: 3.2, last_date: '2026-12-08', since_pct: 1, crt: false });
const SP = [...['SA', 'SB', 'SC'].map(s => spRow(s, 'penny')), ...['LA', 'LB'].map(s => spRow(s, 'large'))];

async function open(bt, ctxOpts, { blockFoldStorage = false } = {}) {
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [];
  await page.addInitScript(() => { try { localStorage.setItem('jr_eod_info', '1'); } catch (_) { /* phone: show the info and filters the test looks at */ } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errs.push(e.message));
  if (blockFoldStorage) await page.addInitScript(() => {   // the fold keys cannot be read or written (private mode, full disk, blocked storage)
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (k) { if (String(k).startsWith('jr_fold_')) throw new Error('storage blocked'); return get.call(this, k); };
    Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('jr_fold_')) throw new Error('storage blocked'); return set.call(this, k, v); };
  });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    const p = u.pathname;
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_volumes')) return route.fulfill({ json: SP.map(r => ({ symbol: r.symbol, v: [{ v: 100 }] })) });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/single_pattern')) return route.fulfill({ json: SP });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  const boot = async () => {
    await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
    await page.clock.resume();
    await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); });
  };
  await boot();
  return { browser, page, errs, boot };
}
const scanner = async (page, tab = 'small', mode = 'live') => {
  await page.evaluate(async ([t, m]) => { await jrEodScan(t, m); await new Promise(r => setTimeout(r, 500)); }, [tab, mode]);
  await page.waitForFunction(() => Object.keys(_spVol).length > 0).catch(() => {}); await page.evaluate(() => jrEodSpPaint());
};
const sp = page => ({ btn: page.locator('#jr-eod-sp .jr-fold-btn'), body: page.locator('#jr-eod-sp .jr-fold-body') });
const sc = page => ({ btn: page.locator('#jr-eod-scanned .jr-fold-btn'), body: page.locator('#jr-eod-scanned .jr-fold-body') });
const scanTicker = async (page, sym) => { await page.fill('#jr-eod-sym', sym); await page.locator('button.jr-btn.sm', { hasText: /^Scan$/ }).click(); await page.waitForFunction(s => JR.eod.scanned?.some(x => x.sym === s && !x.busy), sym, { timeout: 8000 }); await page.waitForTimeout(150); };
const state = async page => page.evaluate(() => ({ sp: localStorage.getItem('jr_fold_sp_small'), sc: localStorage.getItem('jr_fold_scanned_small'), spL: localStorage.getItem('jr_fold_sp_large') }));

async function run(bt, bname, ctxOpts, label) {
  const tag = `${bname}/${label}`;
  const { browser, page, errs, boot } = await open(bt, ctxOpts);
  await scanner(page);
  await scanTicker(page, 'AAA');
  const S = sp(page), C = sc(page);
  // ── default: both open ────────────────────────────────────────────────
  ok(await S.body.isVisible() && await C.body.isVisible() && await S.btn.getAttribute('aria-expanded') === 'true' && await C.btn.getAttribute('aria-expanded') === 'true', `${tag}: first time: both boxes open, aria-expanded true`);
  ok(/^▾\s*SINGLE PATTERN SMALL/.test(await S.btn.innerText()) && /^▾\s*SCANNED · 1 ticker$/.test(await C.btn.innerText()), `${tag}: arrow ▾ at the left of each title ("${(await S.btn.innerText()).replace(/\s+/g, ' ')}" / "${(await C.btn.innerText()).replace(/\s+/g, ' ')}")`);
  ok(await S.btn.evaluate(b => b.tagName === 'BUTTON' && b.type === 'button'), `${tag}: the title line is a real button`);
  // ── fold / unfold the Single Pattern box ──────────────────────────────
  await S.btn.click();
  ok(!await S.body.isVisible() && await S.btn.getAttribute('aria-expanded') === 'false' && /^▸/.test(await S.btn.innerText()), `${tag}: Single Pattern box folds (rows hidden, aria-expanded false, arrow ▸)`);
  ok(await page.locator('#jr-eod-sp .jr-sp-all').isVisible() && /SINGLE PATTERN SMALL/.test(await S.btn.innerText()), `${tag}: folded: title and "all → Single Pattern Small" link stay visible`);
  ok(await C.body.isVisible(), `${tag}: the other box is not affected`);
  ok((await state(page)).sp === '1', `${tag}: folded state saved for this box`);
  await page.locator('#jr-eod-sp .jr-fold-btn span').last().click();   // the title text itself
  ok(await S.body.isVisible() && await S.btn.getAttribute('aria-expanded') === 'true', `${tag}: clicking the title text opens it again`);
  // ── keyboard ───────────────────────────────────────────────────────────
  await S.btn.focus(); await page.keyboard.press('Enter');
  ok(!await S.body.isVisible() && await S.btn.getAttribute('aria-expanded') === 'false', `${tag}: Enter folds`);
  await page.keyboard.press('Space');
  ok(await S.body.isVisible() && await S.btn.getAttribute('aria-expanded') === 'true', `${tag}: Space opens`);
  // ── fold / unfold the SCANNED box ─────────────────────────────────────
  await C.btn.click();
  ok(!await C.body.isVisible() && await page.locator('#jr-eod-scanned button.jr-btn', { hasText: 'Clear' }).isVisible() && /SCANNED · 1 ticker/.test(await C.btn.innerText()), `${tag}: SCANNED folds to its title with the count; "Clear" stays visible`);
  ok((await state(page)).sc === '1', `${tag}: folded state saved for the SCANNED box`);
  // fold both for the persistence checks
  await S.btn.click();
  ok(!await S.body.isVisible() && !await C.body.isVisible(), `${tag}: both folded`);
  // ── kept after Rescan, Last close / Live, tab switch ───────────────────
  await page.locator('button', { hasText: '↻ Rescan' }).click(); await page.waitForTimeout(600); await page.evaluate(() => jrEodSpPaint());
  ok(!await sp(page).body.isVisible() && !await sc(page).body.isVisible(), `${tag}: still folded after Rescan`);
  await page.locator('button.fbtn', { hasText: 'Last close' }).click(); await page.waitForTimeout(500);
  ok(!await sp(page).body.isVisible() && !await sc(page).body.isVisible(), `${tag}: still folded on Last close`);
  await page.locator('button.fbtn', { hasText: /Live/ }).first().click(); await page.waitForTimeout(500);
  ok(!await sp(page).body.isVisible() && !await sc(page).body.isVisible(), `${tag}: ... and back on Live`);
  await page.evaluate(() => jrEodScan('large')); await page.waitForTimeout(500); await page.evaluate(() => jrEodSpPaint());
  const large = { sp: await sp(page).body.isVisible(), key: await sp(page).btn.getAttribute('data-fold-key'), scKey: await sc(page).btn.getAttribute('data-fold-key'), sc: await sc(page).body.isVisible() };
  ok(large.sp && large.sc && large.key === 'sp_large' && large.scKey === 'scanned_large', `${tag}: Large caps tab: the same two boxes have their own state (open) and their own keys (${large.key}, ${large.scKey})`);
  await sp(page).btn.click();
  ok(!await sp(page).body.isVisible() && (await state(page)).spL === '1' && (await state(page)).sp === '1', `${tag}: folding on Large caps saves only the Large state`);
  await page.evaluate(() => jrEodScan('small')); await page.waitForTimeout(500); await page.evaluate(() => jrEodSpPaint());
  ok(!await sp(page).body.isVisible() && !await sc(page).body.isVisible(), `${tag}: back on Small stocks both are still folded`);
  // ── SCANNED folded: a new scan keeps it folded and updates the count ──
  await scanTicker(page, 'BBB');
  ok(!await sc(page).body.isVisible() && /SCANNED · 2 tickers/.test(await sc(page).btn.innerText()), `${tag}: a new scan keeps SCANNED folded and updates the count ("${(await sc(page).btn.innerText()).replace(/\s+/g, ' ')}")`);
  // ── close and reopen the scanner ──────────────────────────────────────
  await page.evaluate(() => jrEodClose()); await page.waitForTimeout(200);
  await scanner(page); await scanTicker(page, 'CCC');
  ok(!await sp(page).body.isVisible() && !await sc(page).body.isVisible(), `${tag}: still folded after closing and reopening the scanner`);
  // ── page reload ───────────────────────────────────────────────────────
  await boot(); await scanner(page);
  ok(!await sp(page).body.isVisible() && await sp(page).btn.getAttribute('aria-expanded') === 'false', `${tag}: Single Pattern box still folded after a page reload`);
  await scanTicker(page, 'DDD');
  ok(!await sc(page).body.isVisible(), `${tag}: SCANNED box still folded after a page reload`);
  await sp(page).btn.click(); await sc(page).btn.click();
  ok(await sp(page).body.isVisible() && await sc(page).body.isVisible() && (await state(page)).sp === '0' && (await state(page)).sc === '0', `${tag}: unfolded again and saved`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();

  // ── storage that throws ───────────────────────────────────────────────
  const b = await open(bt, ctxOpts, { blockFoldStorage: true });
  await scanner(b.page); await scanTicker(b.page, 'AAA');
  ok(await sp(b.page).body.isVisible() && await sc(b.page).body.isVisible(), `${tag}: storage that throws → both boxes simply open`);
  await sp(b.page).btn.click();
  ok(!await sp(b.page).body.isVisible(), `${tag}: ... and folding still works for the session`);
  await b.page.evaluate(() => jrEodSpPaint());
  ok(b.errs.length === 0, `${tag}: storage that throws → no page error${b.errs.length ? ' → ' + b.errs[0].slice(0, 120) : ''}`);
  await b.browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
