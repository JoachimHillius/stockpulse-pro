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


// STEP 134: Calendar week rows are full Monday–Friday weeks, also across months (made-up trades)
const T = (id, d, symbol, pnl, result, kind = 'penny') => ({ id, d, kind, symbol, qty: 10, entry: 2, exit: 3, pnl, result, session: 'reg', rules: {}, exit_date: null, scalp_group: null, sells: null, buys: null, notes: null, entry_time: '10:00', exit_time: '11:00' });
const FIX = () => [T(1, '2026-11-30', 'PREVA', 120, 'clean'), T(2, '2026-11-30', 'PREVB', -20, 'warning', 'option'), T(3, '2026-12-01', 'DECA', 40, 'clean'), T(4, '2026-12-04', 'DECB', -15, 'clean')];
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`, phone = w < 600;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], writes = [], trades = FIX(); let nid = 2000;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const table = p.split('/').pop();
    if (p.includes('/rpc/') || table !== 'jr_trades') return route.fulfill({ json: [] });
    if (m === 'GET') return route.fulfill({ json: trades });
    const body = JSON.parse(route.request().postData() || '{}'), id = +(u.searchParams.get('id') || '').replace('eq.', '');
    writes.push({ m, id, body });
    if (m === 'POST') { const row = { id: ++nid, pnl: null, ...(Array.isArray(body) ? body[0] : body) }; trades.push(row); return route.fulfill({ status: 201, json: [row] }); }
    const row = trades.find(x => x.id === id); if (row) Object.assign(row, body); return route.fulfill({ json: row ? [row] : [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
  const wait = ms => page.waitForTimeout(ms);
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof jrCalHtml === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.evaluate(() => { JR.tab = 'calendar'; goPage('journal', null); }); await page.waitForFunction(() => JR.loaded, null, { timeout: 20000 }); await page.evaluate(() => jrEodClose());   /* the Scan window opens by itself on Journal; these checks are about the page under it */
  const show = async (month, filter = 'both') => { await page.evaluate(([m, f]) => { JR.tab = 'calendar'; JR.month = m; JR.filter = f; JR.sel = null; jrRender(); }, [month, filter]); await wait(300);
    return page.evaluate(() => {
      const cells = [...document.querySelectorAll('#jr-root .jr-cal .jr-d')], rows = [];
      for (let i = 0; i < cells.length; i += 6) rows.push(cells.slice(i, i + 6).map(c => ({ n: c.querySelector('.n').textContent.trim().split(' ')[0], pl: c.querySelector('.pl')?.textContent || '', m: c.querySelector('.m')?.textContent || '', out: c.classList.contains('out'), color: c.classList.contains('gr') ? 'gr' : c.classList.contains('rd') ? 'rd' : '', dot: c.querySelector('.dot')?.className.replace('dot ', '') || '' })));
      const kp = [...document.querySelectorAll('#jr-root .jr-kp b')].slice(0, 5).map(b => b.textContent);
      return { rows, kp };
    }); };
  const money = v => page.evaluate(v => jrMoney0(v), v);
  let v = await show('2026-12'), r = v.rows[0];
  ok(r[0].n === '30' && r[0].out && r[0].pl === await money(100) && r[0].m === '2 trades' && r[0].color === 'gr' && r[0].dot === 'warning', `${tag}: Dec first row shows 11/30 dimmed with its trades ${JSON.stringify(r[0])}`);
  ok(r[5].pl === await money(100 + 40 - 15) && r[5].m === '4 trades · warning', `${tag}: Dec Week = 11/30 + 12/1–12/4 → ${r[5].pl} · ${r[5].m}`);
  ok(JSON.stringify(v.kp) === JSON.stringify([await money(25), '2', '50%', '1 / 2', '2 / 2']), `${tag}: Dec KPIs stay month-only ${JSON.stringify(v.kp)}`);
  await page.locator('#jr-root .jr-cal .jr-d').first().click(); await wait(300);
  const side = await page.evaluate(() => { const c = [...document.querySelectorAll('#jr-root .jr-card')].find(c => /Open day/.test(c.textContent)); return c ? c.textContent.replace(/\s+/g, ' ') : ''; });
  ok(/Nov 30/.test(side) && /PREVA/.test(side) && /PREVB/.test(side), `${tag}: clicking 11/30 lists its trades`);
  v = await show('2026-12', 'option'); ok(v.rows[0][0].pl === await money(-20) && v.rows[0][5].m.startsWith('1 trade'), `${tag}: kind filter applies to outside days too`);
  v = await show('2026-11'); r = v.rows[v.rows.length - 1];
  ok(r[0].n === '30' && !r[0].out && r[1].out && r[1].pl === await money(40) && r[4].pl === await money(-15), `${tag}: Nov last row shows 12/1–12/4`);
  ok(r[5].pl === await money(125) && r[5].m === '4 trades · warning', `${tag}: Nov last Week counts all 5 days → ${r[5].pl} · ${r[5].m}`);
  ok(JSON.stringify(v.kp) === JSON.stringify([await money(100), '2', '50%', '1 / 1', '1 / 2']), `${tag}: Nov KPIs stay month-only ${JSON.stringify(v.kp)}`);
  ok(!writes.length && !errs.length, `${tag}: nothing written, no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
