// Arriving on Journal opens the Scan window (last tab, Live). Shrunk stays shrunk for the session, ✕ holds until you leave
// Journal and come back, and a popped-out Scan is never doubled. Made-up scans, fixed clock (Wed 2026-12-09 12:00 ET).
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http';
import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const row = (symbol) => ({ symbol, close: 2.5, chg: 12, vol: 2e6, rv: 3, dollars: 5e6, cl: 0.9, runner: 0, spikes: 0, level: 1, step: 1, score: 50, d: '2026-12-09', sess: 'regular' });

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`, phone = label === 'iPhone';
  const browser = await bt.launch(), errs = [];
  const newSession = async () => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: phone });
    await ctx.addInitScript((s) => { localStorage.setItem('sp-auth', JSON.stringify(s)); if (!localStorage.getItem('jr_eod_win')) localStorage.setItem('jr_eod_win', JSON.stringify({ tab: 'mag', min: true })); }, SESSION);   // "min: true" is how older versions saved it
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
      if (!u.hostname.endsWith('supabase.co')) return route.continue();
      if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
      if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
      if (/jr_(eod|live|big_live)_scan/.test(p)) return route.fulfill({ json: [row('NVDA')] });
      return route.fulfill({ status: route.request().method() === 'POST' ? 201 : 200, json: [] });
    });
    const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(BASE + '/');
    await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
    return { ctx, page };
  };
  const { ctx, page } = await newSession();
  const nav = async (name) => { await page.click(`.nav-btn:text-is("${name}")`); await page.waitForTimeout(500); };
  const sub = async (name) => { await page.click(`#jr-root .jr-pill:has-text("${name}")`); await page.waitForTimeout(250); };
  const state = () => page.evaluate(() => {
    const m = document.getElementById('jr-eod');
    return { windows: document.querySelectorAll('#jr-eod').length, full: !!m?.querySelector('#jr-eod-tbl'), bar: /^🔎 Scan ·/.test(m?.textContent.trim() || ''), tab: JR.eod?.tab, mode: JR.eod?.mode[JR.eod.tab] };
  });
  const close = async () => { await page.click('#jr-eod button[aria-label="Close the Scan window"]'); await page.waitForTimeout(200); };

  ok((await state()).windows === 0, `${tag}: not open before Journal is visited`);
  await nav('Journal');
  let s = await state();
  ok(s.windows === 1 && s.full && s.tab === 'mag' && s.mode === 'live', `${tag}: clicking Journal opens the Scan window on the last tab, Live (${s.tab} / ${s.mode})`);

  await page.evaluate(() => jrEodScan('small', 'close')); await page.waitForTimeout(400);
  await close(); await sub('Watchlist'); await sub('Plan'); await nav('Journal');
  ok((await state()).windows === 0, `${tag}: after ✕ it stays closed — switching sub-tabs, or clicking Journal while on it`);
  await nav('Watchlist'); await nav('Journal');
  s = await state();
  ok(s.windows === 1 && s.full && s.tab === 'small' && s.mode === 'live', `${tag}: leave Journal and come back → opens again, last tab, Live (${s.tab} / ${s.mode})`);

  await nav('Watchlist');
  s = await state();
  ok(phone ? s.windows === 0 : s.full, `${tag}: leaving Journal → ${phone ? 'the full-screen window closes, the next page is visible' : 'the floating window stays, as before'}`);
  await nav('Journal');
  await page.click('#jr-eod button[aria-label="Shrink"]'); await page.waitForTimeout(250);
  await sub('Today'); await sub('Calendar'); await sub('Watchlist');
  s = await state();
  ok(s.windows === 1 && s.bar && !s.full, `${tag}: shrunk stays shrunk across Journal sub-tabs, the bar stays`);
  await nav('Watchlist'); await nav('Journal');
  s = await state();
  ok(s.windows === 1 && s.bar && !s.full, `${tag}: shrunk stays shrunk after leaving and coming back`);
  await page.reload(); await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await nav('Journal');
  s = await state();
  ok(s.windows === 1 && s.bar, `${tag}: after a reload in the same session it arrives as the bar`);
  await page.click('#jr-eod button'); await page.waitForTimeout(400);
  ok((await state()).full, `${tag}: one click on the bar brings the window back`);

  if (phone) await page.evaluate(() => { jrEodClose(); POP.alive.scan = true; });   // no Pop out button on a phone: as if another window had announced itself
  else {
    const [pop] = await Promise.all([ctx.waitForEvent('page'), page.click('#jr-eod .pop-btn')]);
    await pop.waitForFunction(() => !!document.getElementById('jr-eod'), null, { timeout: 20000 });
  }
  const opens = await page.evaluate(() => { window.__opened = 0; const real = window.open; window.open = (...a) => { window.__opened++; return real.apply(window, a); }; return 0; });
  await nav('Watchlist'); await nav('Journal');
  const opened = await page.evaluate(() => window.__opened);
  ok((await state()).windows === opens && opened === 0 && ctx.pages().length === (phone ? 1 : 2), `${tag}: popped out → no second copy, and the pop-out is not pulled to the front (${ctx.pages().length} windows)`);
  if (!phone) {
    await ctx.pages()[1].close(); await page.waitForTimeout(500);
    await nav('Watchlist'); await nav('Journal');
    ok((await state()).full, `${tag}: pop-out closed → Journal opens the window again`);
  }

  const fresh = await newSession();
  await fresh.page.click('.nav-btn:text-is("Journal")'); await fresh.page.waitForSelector('#jr-eod-tbl');
  ok(true, `${tag}: a new browser session opens it full size`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close();
process.exit(fails ? 1 : 0);
