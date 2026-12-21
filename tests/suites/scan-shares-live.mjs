// STEP 257: Small stocks Live — the Shares filter (Off / 500K / 1M / 5M, default 1M; $ traded now starts Off), and the 60-second auto-refresh.
// Fake Supabase routes, made-up stocks, no real keys.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const row = (symbol, o = {}) => ({ symbol, close: 0.2, chg: 12, vol: 3.78e6, rv: 3, dollars: 756000, cl: 0.9, runner: 0, spikes: 0, score: 50, d: TODAY, sess: 'pre-market', ...o });

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], calls = [], snaps = []; let nid = 0, failNext = false, stamp = 0;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); const real = window.setInterval; window.__ivs = []; window.setInterval = (f, t, ...a) => { window.__ivs.push({ f, t }); return real(f, t, ...a); }; }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const body = () => JSON.parse(route.request().postData() || '{}'), name = p.split('/').pop();
    if (/jr_(eod|live|big_live)_scan/.test(name)) {
      calls.push({ name, b: body() });
      if (failNext) { failNext = false; return route.fulfill({ status: 500, json: { message: 'boom' } }); }
      return route.fulfill({ json: Array.from({ length: 70 }, (_, i) => row('TK' + String(i).padStart(2, '0'), { chg: 90 - i })) });
    }
    if (name === 'jr_eod_snaps') {
      if (m === 'POST') { const x = { id: ++nid, scanned_at: new Date(Date.now() + ++stamp).toISOString(), ...body() }; snaps.push(x); return route.fulfill({ status: 201, json: [{ scanned_at: x.scanned_at }] }); }
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ json: [] });
  });
  const open = async () => { const pg = await ctx.newPage(); pg.on('pageerror', e => errs.push(e.message)); await pg.goto(BASE + '/'); await pg.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 }); return pg; };
  let page = await open();
  const go = async (a, b, c, d) => { await page.evaluate(([a, b, c, d]) => jrEodScan(a, b, c, d), [a, b, c, d]); await page.waitForTimeout(700); };
  const bar = () => page.evaluate(() => {
    const grp = label => [...document.querySelectorAll('#jr-eod span')].find(s => s.querySelector(':scope > b')?.textContent.trim() === label);
    const read = g => g ? [...g.querySelectorAll('.jr-seg button')].map(b => b.textContent.trim() + (b.classList.contains('on') ? '*' : '')).join(' ') : null;
    return { shares: read(grp('Shares')), dol: read(grp('$ traded')), reset: [...document.querySelectorAll('#jr-eod button')].some(b => b.textContent.trim() === 'Reset') };
  });
  const click = async (group, label) => { await page.evaluate(([g, l]) => { const s = [...document.querySelectorAll('#jr-eod span')].find(x => x.querySelector(':scope > b')?.textContent.trim() === g); [...s.querySelectorAll('.jr-seg button')].find(b => b.textContent.trim() === l).click(); }, [group, label]); await page.waitForTimeout(700); };
  const last = name => calls.filter(c => c.name === name).at(-1)?.b;

  // 1. defaults: Shares 1M, $ traded Off
  await go('small', 'live'); let b = await bar();
  ok(b.shares === 'Off 500K 1M* 5M' && b.dol === 'Off* $200K $500K $1M', `${tag}: Shares Off/500K/1M/5M with 1M on, $ traded Off on (${b.shares} | ${b.dol})`);
  let q = last('jr_live_scan');
  ok(q && q.p_min_shares === 1000000 && q.p_min_dollars === 0 && q.p_chg_mode === 'up' && q.p_chg === 5 && q.p_n === 1000, `${tag}: the first scan asks for 1M shares, no $ limit (${JSON.stringify(q)})`);
  ok(!b.reset, `${tag}: no Reset button while everything is at the defaults`);
  // 2. every choice, and combined with $ traded
  for (const [lab, val] of [['500K', 500000], ['5M', 5000000], ['Off', 0], ['1M', 1000000]]) { await click('Shares', lab); q = last('jr_live_scan'); ok(q.p_min_shares === val, `${tag}: Shares ${lab} → p_min_shares ${val} (${q.p_min_shares})`); }
  await click('$ traded', '$1M'); q = last('jr_live_scan'); b = await bar();
  ok(q.p_min_dollars === 1000000 && q.p_min_shares === 1000000 && b.reset, `${tag}: $ traded $1M + Shares 1M are sent together, Reset appears`);
  ok(JSON.parse(await page.evaluate(() => localStorage.getItem('sp_live_filters'))).sh === 1000000, `${tag}: both choices are saved with the other filters`);
  await page.evaluate(() => jrLiveFSet('reset')); await page.waitForTimeout(600); q = last('jr_live_scan');
  ok(q.p_min_dollars === 0 && q.p_min_shares === 1000000 && !(await bar()).reset, `${tag}: Reset → 1M shares, $ traded Off`);
  // 3. a filter saved before the Shares row existed
  await page.evaluate(() => localStorage.setItem('sp_live_filters', JSON.stringify({ mode: 'both', chg: 7, dol: 500000 }))); await page.evaluate(() => jrEodScan(null, null, true)); await page.waitForTimeout(600);
  q = last('jr_live_scan'); ok(q.p_chg_mode === 'both' && q.p_chg === 7 && q.p_min_dollars === 0 && q.p_min_shares === 1000000, `${tag}: an old saved $500K default follows the new default (Off) and keeps the % choice (${JSON.stringify(q)})`);
  await page.evaluate(() => localStorage.setItem('sp_live_filters', JSON.stringify({ mode: 'up', chg: 5, dol: 200000 }))); await page.evaluate(() => jrEodScan(null, null, true)); await page.waitForTimeout(600);
  q = last('jr_live_scan'); ok(q.p_min_dollars === 200000 && q.p_min_shares === 1000000, `${tag}: an old $200K choice is kept (and combined with the 1M shares default)`);
  await page.evaluate(() => localStorage.removeItem('sp_live_filters'));
  // 4. Large caps: no Shares row, nothing new sent
  await go('large', 'live'); b = await bar(); q = last('jr_big_live_scan');
  ok(b.shares === null && !('p_min_shares' in q) && q.p_min_dollars === 5000000, `${tag}: Large caps keep their own filters — no Shares row, p_min_dollars 5M (${JSON.stringify(q)})`);
  await go('small', 'live');

  // 5. auto-refresh
  const iv = await page.evaluate(() => ({ n60: window.__ivs.filter(x => x.t === 60000 && String(x.f).includes('jrEodScan')).length, n15: window.__ivs.filter(x => x.t === 900000).length }));
  ok(iv.n60 === 1 && iv.n15 === 0, `${tag}: one 60-second refresh timer, the old 15-minute one is gone (${JSON.stringify(iv)})`);
  const tick = () => page.evaluate(() => window.__ivs.find(x => x.t === 60000 && String(x.f).includes('jrEodScan')).f());
  // state to keep: a changed filter, a folded box, a selected row, the scroll position
  await page.evaluate(() => jrLiveFSet('chg', '8')); await page.waitForTimeout(600);
  const foldKey = await page.evaluate(() => { const bx = document.querySelector('#jr-eod [data-fold-box]'); jrFoldToggle(bx.dataset.foldBox); return bx.dataset.foldBox; });
  await page.evaluate(() => { jrEodTog('TK05'); const sc = document.querySelector('#jr-eod .eod-scroll'); sc.scrollTop = 150; sc.dispatchEvent(new Event('scroll')); });
  await page.waitForTimeout(200);
  const before = await page.evaluate(() => ({ at: document.getElementById('jr-eod-upd')?.textContent, st: document.querySelector('#jr-eod .eod-scroll').scrollTop }));
  ok(/^updated \d{1,2}:\d{2}:\d{2}$/.test(before.at || ''), `${tag}: the header shows "updated h:mm:ss" (${before.at})`);
  const nCalls = calls.length, nSnaps = snaps.length; await page.waitForTimeout(1100); await tick(); await page.waitForTimeout(800);
  const after = await page.evaluate(k => ({ at: document.getElementById('jr-eod-upd')?.textContent, st: document.querySelector('#jr-eod .eod-scroll').scrollTop, folded: document.querySelector(`#jr-eod [data-fold-box="${k}"] .jr-fold-body`)?.hasAttribute('hidden'),
    sel: [...document.querySelectorAll('#jr-eod input[type=checkbox]:checked')].length, rows: document.querySelectorAll('#jr-eod-tbl tr').length }), foldKey);
  q = last('jr_live_scan');
  ok(calls.length === nCalls + 1 && q.p_chg === 8 && q.p_min_shares === 1000000, `${tag}: the timer rescans Live with the same filters (${calls.length - nCalls} scan, ${JSON.stringify(q)})`);
  ok(snaps.length === nSnaps, `${tag}: the quiet refresh saves nothing to the scan history (${snaps.length - nSnaps})`);
  ok(after.at !== before.at && /^updated /.test(after.at || ''), `${tag}: the "updated" time moved on (${before.at} → ${after.at})`);
  ok(Math.abs(after.st - before.st) <= 2 && before.st > 50, `${tag}: the scroll position stays (${before.st} → ${after.st})`);
  ok(after.folded === true, `${tag}: a folded box stays folded`);
  ok(after.sel === 1 && after.rows > 60, `${tag}: the selected row stays selected, the full list is drawn (${after.sel} selected, ${after.rows} rows)`);
  // a failing refresh leaves the list as it was, with no error text in its place
  failNext = true; await tick(); await page.waitForTimeout(700);
  ok(await page.evaluate(() => document.querySelectorAll('#jr-eod-tbl tr').length > 60 && !/Scan failed/.test(document.getElementById('jr-eod').textContent)), `${tag}: a failed refresh keeps the list on screen`);
  // while a field of the window has the cursor: no refresh
  n = calls.length; await page.evaluate(() => document.getElementById('jr-eod-sym').focus()); await tick(); await page.waitForTimeout(500);
  ok(calls.length === n, `${tag}: no refresh while typing in the window`);
  await page.evaluate(() => document.getElementById('jr-eod-sym').blur());
  // a hidden page does not refresh; shown again, it does
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { get: () => true, configurable: true })); n = calls.length; await tick(); await page.waitForTimeout(500);
  ok(calls.length === n, `${tag}: page hidden → the timer does nothing`);
  await page.evaluate(() => { delete document.hidden; }); await tick(); await page.waitForTimeout(600);
  ok(calls.length === n + 1, `${tag}: page visible again → the next tick refreshes`);
  // Rescan by hand still saves
  var n = snaps.length; await go(null, null, true); ok(snaps.length === n + 1 && snaps.at(-1).filters.sh === 1000000, `${tag}: ↻ Rescan still saves the scan, with the shares filter`);
  // Last close: no refresh; closed: no refresh
  await go(null, 'close'); n = calls.length; await tick(); await page.waitForTimeout(500);
  ok(calls.length === n, `${tag}: Last close mode → the timer does nothing`);
  await go(null, 'live'); await page.evaluate(() => jrEodClose()); n = calls.length; await tick(); await page.waitForTimeout(500);
  ok(calls.length === n, `${tag}: window closed → the timer does nothing`);
  ok(errs.length === 0, `${tag}: no page errors (${errs.join(' | ')})`);
  await browser.close();
}
srv.close();
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASSED');
