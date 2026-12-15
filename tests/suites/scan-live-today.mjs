// STEP 165: a saved Live scan older than 15 minutes is rerun too (14 min → no scan, 16 min → one scan, open window → every 15 min). STEP 159: Live mode never shows an old day's list; the header date: Last close = next trading day after the scan, Live = the scan day itself. Made-up scans, fixed clock (Wed 2026-12-09 12:00 ET).
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const TODAY = '2026-12-09';
const row = (symbol, d, o = {}) => ({ symbol, close: 2.5, chg: 12, vol: 2e6, rv: 3, dollars: 5e6, cl: 0.9, runner: 0, spikes: 0, score: 50, d, ...o });

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], calls = [], snaps = []; let clock = 0, nid = 0;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.addInitScript(() => { const real = window.setInterval; window.__ivs = []; window.setInterval = (f, t, ...a) => { window.__ivs.push({ f, t }); return real(f, t, ...a); }; });   // lets the test see the 15-minute timer
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const body = () => JSON.parse(route.request().postData() || '{}'), name = p.split('/').pop();
    if (/jr_(eod|live|big_live)_scan/.test(name)) {
      const b = body(); calls.push({ name, b });
      return route.fulfill({ json: name === 'jr_eod_scan' ? [row('EODX', b.p_d || TODAY)] : [row('FRESH', TODAY, { sess: 'regular' })] });
    }
    if (name === 'jr_eod_snaps') {
      if (m === 'POST') { const x = { id: ++nid, scanned_at: new Date(clock = Math.max(clock + 1, Date.now())).toISOString(), ...body() }; snaps.push(x); return route.fulfill({ status: 201, json: [{ scanned_at: x.scanned_at }] }); }
      const eq = k => (u.searchParams.get(k) || '').replace('eq.', '');
      return route.fulfill({ json: snaps.filter(x => x.kind === eq('kind') && (!eq('d') || x.d === eq('d'))).sort((a, b) => b.scanned_at.localeCompare(a.scanned_at)).slice(0, 1) });
    }
    return route.fulfill({ json: [] });
  });
  const open = async (path = '/') => { const pg = await ctx.newPage(); pg.on('pageerror', e => errs.push(e.message)); await pg.goto(BASE + path); await pg.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 }); return pg; };
  let page = await open();
  const view = pg => pg.evaluate(() => { const m = document.getElementById('jr-eod'); return { h: m.querySelector('h3')?.textContent.replace(/\s+/g, ' ').trim(), rows: [...m.querySelectorAll('#jr-eod-tbl tr td:nth-child(3) b')].map(b => b.textContent) }; });
  const go = async (a, b) => { await page.evaluate(([a, b]) => jrEodScan(a, b), [a, b]); await page.waitForTimeout(600); };
  const ago = min => new Date(Date.now() - min * 60000).toISOString();
  const saved = (kind, d, sym, at) => snaps.push({ id: ++nid, kind, d, tab: 'small', mode: 'live', scanned_at: at, rows: [row(sym, d)] });

  // 1. Live, newest saved scan is from yesterday → one fresh scan, saved
  saved('live', '2026-12-08', 'OLDLIVE', '2026-12-08T20:00:00Z');
  await go('small', 'live'); let v = await view(page);
  ok(calls.length === 1 && calls[0].name === 'jr_live_scan' && snaps.length === 2 && snaps[1].d === TODAY && snaps[1].kind === 'live' && v.rows[0] === 'FRESH' && !v.rows.includes('OLDLIVE'), `${tag}: Live with yesterday's scan → scans once and saves (${calls.length} scan, ${snaps.length} saved, ${v.rows})`);
  ok(/LIVE.* → list for 12\/9/.test(v.h) && !/12\/8|12\/10/.test(v.h), `${tag}: live scan of today → list for today (${v.h})`);
  // switching away and back, closing, reloading: today's scan is saved → no more scans
  await go(null, 'close'); await go(null, 'live'); await page.evaluate(() => jrEodClose()); await go('small', 'live');
  ok(calls.filter(c => c.name === 'jr_live_scan').length === 1, `${tag}: switch mode / reopen → no second scan`);
  await page.close(); page = await open(); await go('small', 'live'); v = await view(page);
  ok(calls.filter(c => c.name === 'jr_live_scan').length === 1 && v.rows[0] === 'FRESH', `${tag}: after a reload shows today's saved scan, no scan`);

  // 2. Live, saved scan is from today → shown as it is
  saved('llive', TODAY, 'TODAYLG', ago(14)); snaps.at(-1).tab = 'large';
  let n = calls.length; await go('large', 'live'); v = await view(page);
  ok(calls.length === n && v.rows[0] === 'TODAYLG', `${tag}: Live with today's scan → no scan (${v.rows})`);

  // 3. another tab with an old live scan → scanned once on first open
  saved('mlive', '2026-12-04', 'OLDMAG', '2026-12-04T20:00:00Z'); snaps.at(-1).tab = 'mag';
  n = calls.length; await go('mag', 'live'); v = await view(page);
  ok(calls.length === n + 1 && calls.at(-1).name === 'jr_big_live_scan' && v.rows[0] !== 'OLDMAG', `${tag}: MAG 7+ Live with an old scan → one scan`);
  await go('small', 'live'); await go('mag', 'live'); ok(calls.length === n + 1, `${tag}: and not again on switching back`);

  // 4. Last close unchanged: the old saved close scan opens, no scan, header from its own date
  for (let i = snaps.length - 1; i >= 0; i--) if (snaps[i].kind === 'penny') snaps.splice(i, 1);   // (step 1 made a close scan of its own)
  await page.evaluate(() => { delete JR.eod.data.penny; });
  saved('penny', '2026-12-04', 'CLOSEX', '2026-12-04T21:00:00Z'); snaps.at(-1).mode = 'close';
  n = calls.length; await go('small', 'close'); v = await view(page);
  ok(calls.length === n && v.rows[0] === 'CLOSEX' && /close of 12\/4 → list for 12\/7/.test(v.h), `${tag}: Last close Fri 12/4 → list for Mon 12/7 (${v.h})`);

  // 5. a date picked in the box still shows that day's saved live scan, header from its date
  saved('live', '2026-12-07', 'MONDAY', '2026-12-07T10:59:00Z');
  await go('small', 'live'); n = calls.length;
  await page.fill('#jr-eod-date', '2026-12-07'); await page.waitForTimeout(1200); v = await view(page);
  ok(calls.length === n && v.rows[0] === 'MONDAY' && /12\/7 → list for 12\/7/.test(v.h), `${tag}: picked date shows the 12/7 live scan, list for 12/7: "${v.h}"`);

  // 7. STEP 165 — age rule: 14 minutes old → shown; 16 minutes old → one new scan
  snaps.length = 0; await page.evaluate(() => { JR.eod.data = {}; JR.eod.date = ''; }); saved('live', TODAY, 'AGE14', ago(14)); n = calls.length;
  await go('small', 'live'); v = await view(page);
  ok(calls.length === n && v.rows[0] === 'AGE14', `${tag}: saved 14 minutes ago → no scan (${v.rows})`);
  snaps.length = 0; await page.evaluate(() => { JR.eod.data = {}; JR.eod.date = ''; }); saved('live', TODAY, 'AGE16', ago(16)); n = calls.length;
  await go('small', 'live'); v = await view(page);
  ok(calls.length === n + 1 && v.rows[0] === 'FRESH' && snaps.length === 2, `${tag}: saved 16 minutes ago → scans once and saves (${calls.length - n} scan, ${v.rows})`);
  // STEP 257: the open window rescans on its own every 60 seconds (before: 15 minutes); a scan this old is still rerun on opening after 15 minutes
  const iv = await page.evaluate(() => window.__ivs.filter(x => x.t === 60000 && String(x.f).includes('jrEodScan')).length);
  ok(iv === 1, `${tag}: one 60-second refresh timer (STEP 257) (${iv})`);
  n = calls.length; await page.evaluate(() => window.__ivs.find(x => x.t === 60000 && String(x.f).includes('jrEodScan')).f()); await page.waitForTimeout(600);
  ok(calls.length === n + 1 && calls.at(-1).name === 'jr_live_scan', `${tag}: open window → the 60-second timer rescans Live (${calls.length - n})`);
  await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 16 * 60000; });
  // (a fresh scan was just saved, so with the clock 16 minutes on, opening again counts it as old)
  n = calls.length; await go('small', 'live');
  ok(calls.length === n + 1, `${tag}: 16 minutes later, switching back → scans once (${calls.length - n})`);
  // Last close: the timer and reopening leave it alone
  await go('small', 'close'); n = calls.length; await page.evaluate(() => window.__ivs.find(x => x.t === 60000 && String(x.f).includes('jrEodScan')).f()); await page.waitForTimeout(500);
  ok(calls.length === n, `${tag}: Last close → the timer does not scan`);
  await go('small', 'live'); await page.evaluate(() => jrEodClose()); n = calls.length; await page.evaluate(() => window.__ivs.find(x => x.t === 60000 && String(x.f).includes('jrEodScan')).f()); await page.waitForTimeout(500);
  ok(calls.length === n, `${tag}: window closed → the timer does not scan`);

  // 6. the pop-out with an old live scan scans once
  await page.evaluate(() => jrEodClose()); await page.close();
  snaps.length = 0; saved('live', '2026-12-08', 'OLDLIVE', '2026-12-08T20:00:00Z'); n = calls.length;
  const pop = await open('/?view=scan'); await pop.waitForTimeout(1500); v = await view(pop);
  ok(calls.length === n + 1 && v.rows[0] === 'FRESH', `${tag}: pop-out with yesterday's scan → scans once (${v.rows})`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
