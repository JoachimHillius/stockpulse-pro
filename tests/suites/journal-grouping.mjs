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


const D = '2026-12-04';
const base = { d: D, session: 'reg', stop_used: '10', rules: {}, exit_date: null, scalp_group: null, sells: null, buys: null, notes: null, broker: null, source: 'app', setup: null };
const P = (id, symbol, qty, entry, exit, pnl, t, result, rules, o) => ({ ...base, id, kind: 'penny', symbol, qty, entry, exit, pnl, entry_time: t, result, rules, ...o });
const K = { _v: 8, plan: true, size: 'na', trail: true, volume: true, nochase: true, followed: true, stop_reg: true };
const OR = { plan: true, expiry: true, market: true, powerhour: true };
const O = (id, symbol, qty, entry, exit, pnl, t, o) => ({ ...base, id, kind: 'option', symbol, qty, entry, exit, pnl, entry_time: t, result: 'fail', rules: { ...OR }, stop_used: '20', notes: 'x', opt_type: 'call', strike: '100', expiry: D, ...o });
const FIX = () => [P(1721, 'AAAX', 30, 7.48, 8.28, 24, '07:31', 'warning', { ...K, trail: false }), P(1722, 'BBBX', 60, 7.1, 6.58, -31.2, '19:43', 'warning', { ...K, trail: false }), P(1723, 'BBBX', 450, 6.34, 7.52, 531, '21:40', 'clean', { ...K }), P(1724, 'BBBX', 300, 5.92, 6.56, 192, '14:05', 'clean', { ...K, size: true }),
  O(1725, 'DDDX', 12, 1, 0.24, -912, '09:45', { scalp_group: 'sgA' }), O(1726, 'DDDX', 12, 1.12, 0.98, -168, '10:45', { scalp_group: 'sgA' }), O(1727, 'DDDX', 15, 1.52, 1.64, 180, '11:30', { scalp_group: 'sgA' }), O(1728, 'CCCX', 12, 3.02, 3.16, 168, '20:50'),
  P(1800, 'HELD', 10, 1, null, null, '10:00', null, {}, { d: '2026-12-02' }), P(1801, 'HELD', 10, 1, 1.2, 2, '11:00', 'clean', { ...K }, { d: '2026-12-02', exit_date: '2026-12-03' }), P(1802, 'HELD', 10, 1, 1.1, 1, '12:00', 'clean', { ...K }, { d: '2026-12-02' })];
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
  const load = async (d = D) => { await page.goto(BASE + '/'); await page.waitForFunction(() => typeof jrGrpSection === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 }); await page.evaluate(() => { JR.tab = 'today'; goPage('journal', null); }); await page.waitForFunction(() => JR.loaded, null, { timeout: 20000 }); await page.evaluate(() => jrEodClose());   /* the Scan window opens by itself on Journal; these checks are about the page under it */ await page.evaluate(d => { JR.d = d; jrRender(); }, d); if (phone) await page.addStyleTag({ content: '.jr-sticky{position:static!important}' }); await wait(500); };
  const view = () => page.evaluate(() => ({
    groups: [...document.querySelectorAll('.jr-grp')].map(g => ({ hd: g.querySelector('.jr-grp-hd').textContent.replace(/\s+/g, ' ').trim(), spaced: [...g.querySelector('.jr-grp-hd').children].map(c => c.textContent).join('|'), keys: g.dataset.keys, nums: [...g.querySelectorAll('.jr-tc')].map(c => c.textContent.match(/#\d+/)[0]).join(), split: g.querySelectorAll('button[title^="Take this trade out"]').length })),
    outside: [...document.querySelectorAll('.jr-tc')].filter(c => !c.closest('.jr-grp')).map(c => c.querySelector('[id^=jr-sym-]')?.value + ' ' + c.textContent.match(/#\d+/)[0] + (c.querySelector('button[title^="Put this trade back"]') ? ' Join' : '')),
    heads: [...document.querySelectorAll('.jr-cards')].map(x => x.previousElementSibling?.textContent.trim()).filter(t => /trade/.test(t || '')) }));
  await load(); let v = await view();
  ok(v.groups.length === 1 && v.groups[0].spaced === 'BBBX|3 rounds|+$691.80|WARNING' && v.groups[0].keys === 't1724,t1722,t1723' && v.groups[0].nums === '#1,#2,#3' && v.groups[0].split === 3, `${tag}: BBBX box → ${JSON.stringify(v.groups)}`);
  ok(JSON.stringify(v.outside) === JSON.stringify(['AAAX #1', 'CCCX #2', 'DDDX #1'].filter(x => !x.startsWith('CCCX') && !x.startsWith('DDDX')).concat(v.outside.slice(1))) && v.outside[0] === 'AAAX #1' && v.outside.slice(1).map(x => x.split(' ')[0]).sort().join() === 'CCCX,DDDX', `${tag}: AAAX and options on their own → ${v.outside.join(' / ')}`);
  ok(v.heads.join() === 'STOCKS · 4 trades,OPTIONS · 4 trades' && !writes.length, `${tag}: headers ${v.heads.join(', ')}; grouping wrote nothing`);
  
  await page.click('#jr-card-t1722 button:text-is("✂ Split")'); await wait(900); v = await view();
  const row = () => trades.find(t => t.id === 1722);
  ok(writes.length === 1 && row().rules._solo === true && row().result === 'warning' && v.groups[0].spaced === 'BBBX|2 rounds|+$723.00|CLEAN' && v.outside.some(x => /^BBBX #\d Join$/.test(x)), `${tag}: Split → ${v.groups[0].spaced}; ${v.outside.join(' / ')}; result stays ${row().result}`);
  await load(); v = await view(); ok(v.groups[0].keys === 't1724,t1723' && v.outside.some(x => x.startsWith('BBBX') && x.endsWith('Join')), `${tag}: still split after reload`);
  await page.click('#jr-card-t1722 button:text-is("Join")'); await wait(900); v = await view();
  ok(row().rules._solo === undefined && v.groups[0].spaced === 'BBBX|3 rounds|+$691.80|WARNING', `${tag}: Join → ${v.groups[0].spaced}`);
  // expanded card: Split also there, header follows an edit
  await page.evaluate(() => { JR.edit.t1723._open = true; jrRender(); }); await wait(300);
  ok(await page.locator('#jr-card-t1723 button:text-is("✂ Split")').count() === 1, `${tag}: Split on the expanded card`);
  await page.evaluate(() => jrSet('t1723', 'exit', '6.34')); await wait(200); v = await view();
  ok(v.groups[0].spaced.startsWith('BBBX|3 rounds|+$160.80|'), `${tag}: header follows an edit (${v.groups[0].spaced})`);
  // a new card with the same ticker joins on the next render, once it has an exit
  await load(); await page.evaluate(() => jrNewCard('penny')); await wait(300);
  const k = await page.evaluate(() => Object.keys(JR.edit).find(x => x[0] === 'n'));
  await page.evaluate(k => { jrSet(k, 'symbol', ' aaax '); jrSet(k, 'qty', '30'); jrSet(k, 'entry', '8'); jrRender(); }, k); await wait(300); v = await view();
  ok(v.groups.length === 1, `${tag}: new AAAX without exit stays on its own`);
  await page.evaluate(k => { jrSet(k, 'exit', '10'); jrRender(); }, k); await wait(300); v = await view();
  ok(v.groups.length === 2 && v.groups.some(g => g.spaced.startsWith('AAAX|2 rounds|+$84.00|')), `${tag}: with an exit it joins → ${v.groups.map(g => g.spaced).join(' / ')}`);
  // held trades never grouped
  await load('2026-12-02'); v = await view(); ok(!v.groups.length && v.outside.length === 3, `${tag}: open and later-exit trades stay separate (${v.outside.join(' / ')})`);
  // rules counters ignore _solo
  ok(await page.evaluate(() => { const t = { ...JR.trades.find(t => t.id === 1722) }, s = { ...t, rules: { ...t.rules, _solo: true } }; return jrAutoResult(t) === jrAutoResult(s) && JSON.stringify(jrBroken(t)) === JSON.stringify(jrBroken(s)) && !jrAnswered({ _solo: true }) && JR_CARD_ONLY.includes('_solo'); }), `${tag}: _solo ignored by result, rule counters and Audit`);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1) || phone, `${tag}: no sideways page scroll`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
