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


const row = (symbol, d, o = {}) => ({ symbol, close: 2.5, chg: 12, vol: 2e6, rv: 3, dollars: 5e6, cl: 0.9, runner: 0, spikes: 0, ig_d: null, rot: null, ah: null, phase: null, score: 50, d, ...o });
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], calls = [], snaps = []; let failIns = false, clock = 0, nid = 0;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const body = () => JSON.parse(route.request().postData() || '{}'), name = p.split('/').pop();
    if (/jr_(eod|live|big_live)_scan/.test(name)) {
      const b = body(); calls.push({ name, b });
      const want = b.p_d || TODAY, dow = new Date(want + 'T12:00:00Z').getUTCDay();
      const d = dow === 6 ? new Date(Date.parse(want + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10) : want;
      return route.fulfill({ json: name === 'jr_eod_scan' ? [row(b.p_d ? 'PASTX' : 'EODX', d)] : [row('LIVEX', TODAY, { sess: 'regular' })] });
    }
    if (name === 'jr_eod_snaps') {
      if (m === 'POST') {
        if (failIns) return route.fulfill({ status: 500, json: { message: 'insert boom' } });
        const x = { id: ++nid, scanned_at: new Date(clock = Math.max(clock + 1, Date.now())).toISOString(), ...body() }; snaps.push(x); return route.fulfill({ status: 201, json: [{ scanned_at: x.scanned_at }] });
      }
      const eq = k => (u.searchParams.get(k) || '').replace('eq.', '');
      const out = snaps.filter(x => x.kind === eq('kind') && (!eq('d') || x.d === eq('d'))).sort((a, b) => b.scanned_at.localeCompare(a.scanned_at)).slice(0, 1);
      return route.fulfill({ json: out });
    }
    return route.fulfill({ json: [] });
  });
  const open = async (path = '/') => { const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message)); await page.goto(BASE + path); await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 }); return page; };
  let page = await open();
  const wait = ms => page.waitForTimeout(ms);
  const view = () => page.evaluate(() => { const m = document.getElementById('jr-eod'); return { t: m.textContent.replace(/\s+/g, ' '), h: m.querySelector('h3')?.textContent.replace(/\s+/g, ' ').trim(), date: document.getElementById('jr-eod-date')?.value, rows: [...m.querySelectorAll('#jr-eod-tbl tr td:nth-child(3) b')].map(b => b.textContent) }; });
  const go = async (a, b) => { await page.evaluate(([a, b]) => jrEodScan(a, b), [a, b]); await wait(500); };
  const rescan = async () => { await page.click('#jr-eod button:text-is("↻ Rescan")'); await wait(600); };
  const pick = async v => { await page.fill('#jr-eod-date', v); await wait(1200); };
  await go('small', 'close'); await wait(500); let v = await view();
  ok(calls.length === 1 && snaps.length === 1 && v.rows[0] === 'EODX' && /Scanned \d+\/\d+ \d+:\d\d [AP]M ET/.test(v.h) && v.date === '', `${tag}: nothing saved → scans once and saves (${v.h})`);
  const s = snaps[0]; ok(s.d === TODAY && s.tab === 'small' && s.mode === 'close' && s.kind === 'penny' && s.filters === null && s.n === 1 && s.rows[0].symbol === 'EODX', `${tag}: saved row fields`);
  await go(null, 'close'); await page.evaluate(() => { JR.eod.data.penny.at = 0; jrEodScan(); }); await wait(500); await page.evaluate(() => jrEodClose()); await go(); 
  ok(calls.length === 1, `${tag}: reopen / old cache → no rescan (${calls.length})`);
  await page.close(); page = await open(); await go('small', 'close'); v = await view(); ok(calls.length === 1 && v.rows[0] === 'EODX', `${tag}: after reload shows saved, no scan`);
  await rescan(); ok(calls.length === 2 && snaps.length === 2 && !('p_d' in calls[1].b), `${tag}: Rescan scans and saves`);
  await go(null, 'live'); ok(calls.length === 3 && snaps[2].kind === 'live' && snaps[2].mode === 'live' && snaps[2].d === TODAY && snaps[2].filters && snaps[2].filters.chg === 5, `${tag}: live first time scans, saves filters`);
  await go(null, 'close'); await go(null, 'live'); ok(calls.length === 3, `${tag}: switching mode → no scan`);
  await page.evaluate(() => jrLiveFSet('mode', 'both')); await wait(600); ok(calls.length === 4 && snaps.length === 4 && snaps[3].filters.mode === 'both', `${tag}: filter change scans and saves`);
  await go('large', 'close'); await go('mag', 'close'); ok(snaps.map(x => x.kind).slice(4).join() === 'large,mclose' && snaps[5].tab === 'mag' && snaps[5].n === 15, `${tag}: large and MAG 7+ save (${snaps[5].n} rows)`);
  await go('small', 'close'); let n = calls.length, ns = snaps.length;
  await pick('2025-06-02'); v = await view();
  ok(calls.length === n + 1 && calls.at(-1).b.p_d === '2025-06-02' && snaps.length === ns && v.rows[0] === 'PASTX' && /Rebuilt from price history — after-hours, float rotation and phase line not available/.test(v.t) && !/Scanned \d/.test(v.h) && /close of 6\/2\/25/.test(v.h), `${tag}: past date with nothing saved → rebuilt, not saved (${v.h})`);
  await rescan(); ok(calls.length === n + 2 && calls.at(-1).b.p_d === '2025-06-02' && snaps.length === ns, `${tag}: Rescan on past date rebuilds the same date, not saved`);
  ok(await page.evaluate(() => { const c = document.querySelector('#jr-eod-tbl input[type=checkbox]'); c.click(); return JR.eod.sel.has('PASTX'); }), `${tag}: checkbox works on a past list`);
  snaps.push({ kind: 'penny', d: '2026-11-25', scanned_at: '2026-11-25T21:00:00Z', rows: [row('OLDER', '2026-11-25')] }, { kind: 'penny', d: '2026-11-25', scanned_at: '2026-11-25T22:00:00Z', rows: [row('SAVEDX', '2026-11-25')] }); ns = snaps.length; n = calls.length;
  await pick('2026-11-25'); v = await view(); ok(calls.length === n && v.rows[0] === 'SAVEDX' && /Scanned 11\/25 5:00 PM ET/.test(v.h) && !/Rebuilt/.test(v.t), `${tag}: saved day → last saved that day (${v.h})`);
  await pick('2026-11-28'); v = await view(); ok(/close of 11\/27/.test(v.h) && v.date === '2026-11-28', `${tag}: Saturday rolls back (${v.h})`);
  await pick(''); v = await view(); ok(v.rows[0] === 'EODX' && !/Rebuilt/.test(v.t), `${tag}: cleared date → latest saved`);
  await go(null, 'live'); n = calls.length; await pick('2026-11-25'); v = await view();
  ok(calls.length === n && /No live scan saved for 11\/25/.test(v.t), `${tag}: live past date with none saved`);
  await rescan(); ok(calls.length === n, `${tag}: no live rebuild of a past day`);
  await pick(''); failIns = true; ns = snaps.length; await rescan(); v = await view();
  ok(v.rows[0] === 'LIVEX' && /not saved/.test(v.h) && snaps.length === ns && await page.evaluate(() => document.body.textContent.includes('Scan not saved: insert boom')), `${tag}: failed save → toast, result stays`);
  n = calls.length; await go(null, 'close'); await go(null, 'live'); v = await view(); ok(calls.length === n && /not saved/.test(v.h), `${tag}: unsaved result survives switching, no rescan`);
  failIns = false;
  await page.evaluate(() => jrEodClose()); n = calls.length;
  const pop = await open('/?view=scan'); await pop.waitForTimeout(1500);
  const pr = await pop.evaluate(() => document.querySelectorAll('#jr-eod-tbl tr').length); ok(calls.length === n && pr > 1, `${tag}: pop-out shows saved, no scan`);
   
  ok(await pop.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${tag}: no sideways page scroll`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
