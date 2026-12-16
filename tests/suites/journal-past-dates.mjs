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


const D = '2026-11-20';
const base = { d: D, session: 'reg', stop_used: '10', rules: {}, exit_date: null, scalp_group: null, sells: null, buys: null, notes: null, broker: null, source: 'app', setup: null };
const P = (id, symbol, qty, entry, exit, pnl, t, result, rules, o) => ({ ...base, id, kind: 'penny', symbol, qty, entry, exit, pnl, entry_time: t, result, rules, ...o });
const K = { _v: 8, plan: true, size: 'na', trail: true, volume: true, nochase: true, followed: true, stop_reg: true };
const OR = { plan: true, expiry: true, market: true, powerhour: true };
const O = (id, symbol, qty, entry, exit, pnl, t, o) => ({ ...base, id, kind: 'option', symbol, qty, entry, exit, pnl, entry_time: t, result: 'fail', rules: { ...OR }, stop_used: '20', notes: 'x', opt_type: 'call', strike: '100', expiry: D, ...o });
const FIX = () => [P(1, 'ABC', 100, 4, null, null, '09:40', null, {}, { notes: 'n' }), P(2, 'ABC', 10, 4, 4.5, 5, '10:00', 'clean', { ...K }, { exit_time: '11:00' }),
  O(3, 'DDDX', 4, .5, null, null, '09:45', { scalp_group: 'sgA', result: null, rules: {} }), P(4, 'SELL', 100, 2, null, null, '09:30', null, {}), P(5, 'OLD', 10, 1, 1.2, 2, '09:30', 'clean', { ...K })];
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
  const row = id => trades.find(x => x.id === id);
  const miss = () => page.evaluate(() => [...document.querySelectorAll('#jr-miss label')].map(x => x.textContent));
  const save = async k => { await page.evaluate(k => jrSaveCard(k), k); await wait(600); };
  const fillMiss = async vals => { for (let i = 0; i < vals.length; i++) await page.fill('#jr-miss-' + i, vals[i]); await page.click('#jr-miss button:text-is("Save")'); await wait(900); };
  const cl = () => page.evaluate(() => [document.getElementById('jr-cl-d').value, document.getElementById('jr-cl-t').value]);
  // 1) Close trade on a past-day trade
  await load(); await page.evaluate(() => jrClosePop(4)); let x = await cl(); ok(x[0] === '' && x[1] === '', `${tag}: close pop-up starts blank`);
  writes.length = 0; await page.fill('#jr-cl-px', '2.5'); await page.click('#jr-cl-go'); await wait(400); let m = await miss(); ok(m.join() === 'EXIT DATE,EXIT TIME' && !writes.length, `${tag}: close blocked, asks ${m.join()}`);
  await fillMiss(['2026-11-23', '']); m = await miss(); ok(m.join() === 'EXIT TIME' && !writes.length, `${tag}: still blocked until both (${m.join()})`);
  await fillMiss(['15:30']); ok(writes.length === 1 && row(4).exit_date === '2026-11-23' && row(4).exit_time === '15:30' && row(4).exit === 2.5, `${tag}: closed ${row(4).exit_date} ${row(4).exit_time}`);
  // close today's trade: as before
  trades.push({ ...row(4), id: 40, d: TODAY, symbol: 'TDY', notes: 'n', rules: {}, exit: null, exit_date: null, exit_time: null, pnl: null });
  await load(); await page.evaluate(() => jrClosePop(40)); x = await cl(); ok(x[0] === TODAY && /^\d\d:\d\d$/.test(x[1]), `${tag}: today close pre-filled`);
  writes.length = 0; await page.fill('#jr-cl-px', '2.5'); await page.fill('#jr-cl-t', ''); await page.click('#jr-cl-go'); await wait(900); ok(writes.length === 1 && /^\d\d:\d\d$/.test(row(40).exit_time) && !(await miss()).length, `${tag}: today close unchanged`);
  // 2) Linked Plan exit
  const send = async (d, trade_id, exit) => { await page.evaluate(([d, trade_id, exit]) => jrPlanToToday({ id: 'p1', d, kind: 'penny', symbol: 'PLN', price: 3, qty: 100, exit_price: exit, trade_id, rules: {}, notes: 'n', _send: true }), [d, trade_id, exit]); await wait(500); };
  const last = () => trades[trades.length - 1];
  await load(); writes.length = 0; await send(D, null, null); let id = last().id;
  ok(!last().entry_time && !last().exit_time, `${tag}: past plan sends open trade with no times`);
  // STEP 282: a plan creates its trade once; a plan with an exit typed (no trade yet) makes a closed trade with no stamped time, and later plan edits never touch it
  await send(D, null, 3.5); id = last().id; ok(row(id).exit === 3.5 && !row(id).exit_time && row(id).rules._askExit, `${tag}: plan exit stamps no time`);
  await send(D, id, 3.6); ok(row(id).exit === 3.5 && !row(id).exit_time && row(id).rules._askExit && row(id).rules._askEntry, `${tag}: a later plan edit leaves the trade (and its blanks) alone`);
  await load(); writes.length = 0; await save('t' + id); await page.evaluate(() => {}); m = await miss(); ok(m.join() === 'ENTRY TIME,EXIT DATE,EXIT TIME' && !writes.length, `${tag}: card Save asks ${m.join()}`);
  await fillMiss(['09:35', D, '15:00']); ok(row(id).entry_time === '09:35' && row(id).exit_time === '15:00' && row(id).exit_date === null && !('_askExit' in row(id).rules) && !('_askEntry' in row(id).rules), `${tag}: filled, marks gone`);
  await load(); writes.length = 0; await save('t' + id); ok(writes.length === 1 && !(await miss()).length, `${tag}: then saves without questions`);
  // plan exit onto an existing open past trade that has an entry time
  Object.assign(row(1), { exit: 3.5, exit_time: null, entry_time: '09:40', rules: { ...(row(1).rules || {}), _askExit: true } }); await load(); writes.length = 0; await save('t1'); m = await miss();
  ok(!row(1).exit_time && m.join() === 'EXIT DATE,EXIT TIME', `${tag}: existing trade + plan exit → asks ${m.join()}`);
  await load(); await send(TODAY, null, 3.5); ok(/^\d\d:\d\d/.test(last().entry_time) && /^\d\d:\d\d/.test(last().exit_time) && !last().rules._askExit, `${tag}: today plan stamps as before`);
  // 3) entry time on a past-day card
  await load(); await page.evaluate(() => jrNewCard('penny')); await wait(300);
  let k = await page.evaluate(() => Object.keys(JR.edit).find(y => y[0] === 'n'));
  await page.evaluate(k => { jrSet(k, 'symbol', 'NEW'); jrSet(k, 'qty', '10'); jrSet(k, 'entry', '4'); jrSet(k, 'notes', 'n'); }, k);
  writes.length = 0; ok(!(await page.evaluate(k => JR.edit[k].entry_time, k)), `${tag}: entry price fills no time`);
  await save(k); m = await miss(); ok(m.join() === 'ENTRY TIME' && !writes.length, `${tag}: new card asks ${m.join()}`);
  await fillMiss(['10:05']); ok(writes.length === 1 && writes[0].body.entry_time === '10:05', `${tag}: saved with typed time`);
  row(5).entry_time = null; row(5).exit_time = null; await load(); writes.length = 0; await page.evaluate(() => { jrSet('t5', 'notes', 'z'); jrSet('t5', 'entry', '1.05'); }); await save('t5');
  ok(writes.length === 1 && !(await miss()).length && row(5).entry_time === null, `${tag}: old saved trade saves as before`);
  await load(); await page.evaluate(() => { JR.edit.gsgA._open = true; jrRender(); jrRoundAdd('gsgA'); jrRound('gsgA', 1, 'entry', '.6'); jrRound('gsgA', 1, 'qty', '2'); }); await save('gsgA'); m = await miss();
  ok(m.join() === 'ROUND 2 · ENTRY TIME', `${tag}: new scalp round asks ${m.join()}`);
  await load(TODAY); await page.evaluate(() => jrNewCard('penny')); await wait(300); k = await page.evaluate(() => Object.keys(JR.edit).find(y => y[0] === 'n'));
  await page.evaluate(k => jrSet(k, 'entry', '4'), k); ok(/^\d\d:\d\d$/.test(await page.evaluate(k => JR.edit[k].entry_time, k)), `${tag}: today card still fills entry time`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
