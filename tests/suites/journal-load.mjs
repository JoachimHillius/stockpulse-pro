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


const rows = n => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
const day = i => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
const DATA = {
  jr_trades: rows(2300).map(x => ({ ...x, d: x.id > 2290 ? TODAY : '2026-01-05', kind: 'penny', symbol: 'T' + x.id, qty: 1, entry: 1, exit: 2, pnl: 1, rules: {}, result: 'clean' })),
  jr_days: rows(1200).map(x => ({ d: day(x.id) })), jr_plans: rows(1000).map(x => ({ ...x, d: '2026-01-05', kind: 'penny', symbol: 'P' })),
  jr_risk: rows(3).map(x => ({ ...x, week_start: day(x.id) })), jr_audit: rows(1).map(() => ({ week_start: '2026-01-05' })), jr_reports: [] };
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) {
  const browser = await bt.launch(), ctx = await browser.newContext(), errs = [], reqs = []; let failPage = false;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const table = p.split('/').pop();
    if (p.includes('/rpc/') || !DATA[table]) return route.fulfill({ json: [] });
    if (m !== 'GET') { errs.push('WRITE ' + m + ' ' + table); return route.fulfill({ json: [] }); }
    const off = +(u.searchParams.get('offset') || 0), lim = Math.min(+(u.searchParams.get('limit') || 1000), 1000);
    if (u.searchParams.get('select') === 'deleted_at') return route.fulfill({ json: [] });   // STEP 282: the one-row check for the soft-delete column is not a data batch
    reqs.push({ table, off, order: u.searchParams.get('order') });
    if (failPage && table === 'jr_trades' && off >= 1000) return route.fulfill({ status: 500, json: { message: 'boom' } });
    return route.fulfill({ json: DATA[table].slice(off, off + lim) });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof jrLoad === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.evaluate(() => goPage('journal', null)); await page.waitForFunction(() => JR.loaded, null, { timeout: 20000 });
  reqs.length = 0; await page.evaluate(() => jrLoad());
  const got = await page.evaluate(() => ({ trades: JR.trades.length, uniq: new Set(JR.trades.map(t => t.id)).size, last: JR.trades.at(-1).id, days: Object.keys(JR.days).length, plans: JR.plans.length, risk: JR.risk.length, audit: Object.keys(JR.audit).length, reports: JR.reports.length }));
  ok(got.trades === 2300 && got.uniq === 2300 && got.last === 2300, `${bn}: all 2300 trades once, newest included`);
  ok(got.days === 1200 && got.plans === 1000 && got.risk === 3 && got.audit === 1 && got.reports === 0, `${bn}: ${JSON.stringify(got)}`);
  const offs = t => reqs.filter(r => r.table === t).map(r => r.off).join();
  ok(offs('jr_trades') === '0,1000,2000' && offs('jr_days') === '0,1000' && offs('jr_plans') === '0,1000', `${bn}: batches ${offs('jr_trades')} | ${offs('jr_days')} | ${offs('jr_plans')}`);
  console.log([...new Set(reqs.map(r => r.table + ' order=' + r.order))].join('\n'));
  await page.evaluate(d => { JR.tab = 'today'; JR.d = d; jrRender(); }, TODAY); await page.waitForTimeout(300);
  const txt = await page.evaluate(() => document.getElementById('jr-root').textContent);
  ok(!txt.includes('No trades on this day yet') && await page.evaluate(() => document.querySelectorAll('[id^=jr-card-]').length === 10 && [...document.querySelectorAll('#jr-root input')].some(i => i.value === 'T2300')), `${bn}: Today page shows the newest day's trades`);
  failPage = true; const kept = await page.evaluate(async () => { await jrLoad(); return JR.trades.length; });
  ok(kept === 2300 && (await page.evaluate(() => document.body.textContent.includes('Load failed: boom'))), `${bn}: failed second batch shows "Load failed", no partial list`);
  ok(!errs.length, `${bn}: no page errors or writes ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
