// STEP 283: the Live scan when the volume feed fails: unknown volume is listed and marked "volume n/a", and a warning shows in the Scan window.
// Fake Supabase routes, made-up stocks, no real keys. Chromium + WebKit, 390px and 1440px.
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
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1440, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], calls = []; let feed = { down: false }, noFeedRpc = false, nid = 0;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const body = () => JSON.parse(route.request().postData() || '{}'), name = p.split('/').pop();
    if (name === 'vol_feed_state') return noFeedRpc ? route.fulfill({ status: 404, json: { message: 'function not found' } }) : route.fulfill({ json: [feed] });
    if (name === 'jr_live_scan') {
      calls.push(body());
      return route.fulfill({ json: [row('KNOWN1', { chg: 40, vol: 5.2e6, rv: 4, dollars: 1040000 }), row('NOVOL1', { chg: 35, vol: null, rv: null, dollars: null, vol_na: true }), row('KNOWN2', { chg: 20, vol: 1.5e6, rv: 2, dollars: 300000 }), row('NOVOL2', { chg: 12, vol: null, rv: null, dollars: null, vol_na: true })] });
    }
    if (name === 'jr_eod_snaps') { if (m === 'POST') { const x = { id: ++nid, scanned_at: new Date(Date.now() + nid).toISOString(), ...body() }; return route.fulfill({ status: 201, json: [{ scanned_at: x.scanned_at }] }); } return route.fulfill({ json: [] }); }
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message)); await page.goto(BASE + '/');
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  const scan = async () => { await page.evaluate(() => jrEodScan('small', 'live', true)); await page.waitForTimeout(800); };
  const view = () => page.evaluate(() => {
    const rowOf = s => [...document.querySelectorAll('#jr-eod-tbl tbody tr')].find(r => r.querySelector('b')?.textContent.trim() === s);
    const w = document.querySelector('.jr-feed-warn'), vw = document.documentElement.clientWidth, wr = w && w.getBoundingClientRect(), info = document.querySelector('#jr-eod .eod-info');
    return { rows: [...document.querySelectorAll('#jr-eod-tbl tbody tr')].map(r => r.querySelector('b')?.textContent.trim()).filter(Boolean).join(),
      n1: rowOf('NOVOL1')?.innerText.replace(/\s+/g, ' '), k1: rowOf('KNOWN1')?.innerText.replace(/\s+/g, ' '), naCount: document.querySelectorAll('#jr-eod-tbl .vol-na').length,
      warn: w ? w.innerText.replace(/\s+/g, ' ') : null, warnVisible: !!w && wr.width > 0 && wr.height > 0 && getComputedStyle(w).visibility !== 'hidden', warnFits: !!w && wr.left >= 0 && wr.right <= vw + 1,
      warnInFold: !!w && !!info && info.contains(w), infoShown: !!info && getComputedStyle(info).display !== 'none' && info.getBoundingClientRect().height > 0 };
  });
  await scan(); let v = await view();
  ok(v.rows === 'KNOWN1,NOVOL1,KNOWN2,NOVOL2' && v.naCount === 2, `${tag}: stocks with unknown volume are listed next to the others (${v.rows}), two marked`);
  ok(/volume n\/a/.test(v.n1) && !/ sh\b/.test(v.n1) && !/\b0 sh\b/.test(v.n1), `${tag}: an unknown volume says "volume n/a", never "0 sh" (${v.n1 && v.n1.slice(0, 90)})`);
  ok(/5\.2M sh/.test(v.k1) && !/volume n\/a/.test(v.k1), `${tag}: a known volume shows its shares and no n/a mark`);
  ok(calls.at(-1).p_min_shares === 1000000, `${tag}: the Shares 1M filter is on and these rows still show (the database keeps unknown volume)`);
  ok(v.warn === null, `${tag}: feed working: no warning`);
  // the feed goes down
  const at = async hhmm => { await page.clock.setFixedTime(new Date(`2026-12-17T${hhmm}:00-05:00`)); };   // a fixed ET time of day (December: UTC-5)
  await at('07:00'); feed = { down: true, down_since: new Date(Date.now() - 20 * 60e3).toISOString() }; await scan(); v = await view();
  ok(v.warn && /volume is not answering/.test(v.warn) && /volume n\/a/.test(v.warn) && /not affected/.test(v.warn), `${tag}: feed down: a clear warning (${v.warn && v.warn.slice(0, 120)})`);
  ok(/since \d{1,2}:\d{2} (AM|PM) ET/.test(v.warn || ''), `${tag}: the warning says since when`);
  ok(v.warnVisible && v.warnFits && !v.warnInFold, `${tag}: the warning is visible, fits the width, and is outside the foldable filter box`);
  ok(v.naCount === 2, `${tag}: movers are still listed while the feed is down`);
  if (w < 600) { const open = await page.evaluate(() => { const b = [...document.querySelectorAll('#jr-eod button, #jr-eod a, #jr-eod span')].find(x => /Show info|Hide info/.test(x.textContent || '')); return !!b; }); ok(open, `${tag}: (phone) the info fold exists, and the warning is shown without opening it`); }
  ok(/^Pre-market volume is not answering/.test((v.warn || '').replace(/^⚠\s*/, '')), `${tag}: before the open the warning says PRE-MARKET volume`);
  // the same feed state at other times of day: only pre-market (4:00-9:30) and after-hours (16:00-20:00) volume come from Nasdaq
  for (const [t, want] of [['03:59', ''], ['04:00', 'Pre-market'], ['09:29', 'Pre-market'], ['09:30', ''], ['10:31', ''], ['15:59', ''], ['16:00', 'After-hours'], ['19:59', 'After-hours'], ['20:00', '']]) {
    await at(t); await scan(); const w = (await view()).warn || '';
    ok(want ? new RegExp('^' + want + ' volume is not answering').test(w.replace(/^⚠\s*/, '')) : w === '', `${tag}: feed down at ${t} ET: ${want ? 'warning says ' + want : 'NO warning (Yahoo carries the volume)'}`);
  }
  await at('07:00'); await scan();
  // back
  feed = { down: false }; await scan(); v = await view(); ok(v.warn === null && v.naCount === 2, `${tag}: feed back: the warning is gone`);
  // an older database without the state function: no warning, no error
  noFeedRpc = true; feed = { down: true }; await scan(); v = await view(); ok(v.warn === null && v.rows.includes('KNOWN1'), `${tag}: database without vol_feed_state: no warning and the scan works`);
  // other tabs have no volume warning
  noFeedRpc = false; feed = { down: true }; await scan(); await page.evaluate(() => jrEodScan('large', 'live', true)); await page.waitForTimeout(600);
  ok(await page.evaluate(() => !document.querySelector('.jr-feed-warn')), `${tag}: Large caps (volume from Yahoo) shows no feed warning`);
  ok(errs.length === 0, `${tag}: no page errors ${errs.join(' | ').slice(0, 200)}`);
  await browser.close();
}
srv.close(); process.exit(fails ? 1 : 0);
