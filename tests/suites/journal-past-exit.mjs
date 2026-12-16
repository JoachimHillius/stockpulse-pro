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
  // STEP 282: waits follow the app, not the clock — count fetches in the page and wait until they are done (fixed sleeps made this suite flaky under load)
  await page.addInitScript(() => { window.__net = 0; window.__netN = 0; const f = window.fetch; window.fetch = function (...a) { window.__net++; window.__netN++; return f.apply(this, a).finally(() => { window.__net--; }); }; });
  const idle = async ms => { await page.waitForTimeout(ms);   // at least ms, then until no request is running AND none has started for 400 ms (a save can chain a second one)
    for (let r = 0; r < 40; r++) { const a = await page.evaluate(() => window.__netN || 0);
      for (let i = 0; i < 200 && (await page.evaluate(() => window.__net || 0)); i++) await page.waitForTimeout(50);
      await page.waitForTimeout(400);
      if ((await page.evaluate(() => window.__netN || 0)) === a && !(await page.evaluate(() => window.__net || 0))) break; } };
  const until = async (cond, ms = 15000) => { for (let t = 0; t < ms; t += 100) { if (cond()) return true; await page.waitForTimeout(100); } return cond(); };   // wait for the (fake) database to show the result
  const wait = ms => idle(ms);
  const load = async (d = D) => { await page.goto(BASE + '/'); await page.waitForFunction(() => typeof jrGrpSection === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 }); await page.evaluate(() => { JR.tab = 'today'; goPage('journal', null); }); await page.waitForFunction(() => JR.loaded, null, { timeout: 20000 }); await page.evaluate(() => jrEodClose());   /* the Scan window opens by itself on Journal; these checks are about the page under it */ await page.evaluate(d => { JR.d = d; jrRender(); }, d); if (phone) await page.addStyleTag({ content: '.jr-sticky{position:static!important}' }); await wait(500); };
  const view = () => page.evaluate(() => ({
    groups: [...document.querySelectorAll('.jr-grp')].map(g => ({ hd: g.querySelector('.jr-grp-hd').textContent.replace(/\s+/g, ' ').trim(), spaced: [...g.querySelector('.jr-grp-hd').children].map(c => c.textContent).join('|'), keys: g.dataset.keys, nums: [...g.querySelectorAll('.jr-tc')].map(c => c.textContent.match(/#\d+/)[0]).join(), split: g.querySelectorAll('button[title^="Take this trade out"]').length })),
    outside: [...document.querySelectorAll('.jr-tc')].filter(c => !c.closest('.jr-grp')).map(c => c.querySelector('[id^=jr-sym-]')?.value + ' ' + c.textContent.match(/#\d+/)[0] + (c.querySelector('button[title^="Put this trade back"]') ? ' Join' : '')),
    heads: [...document.querySelectorAll('.jr-cards')].map(x => x.previousElementSibling?.textContent.trim()).filter(t => /trade/.test(t || '')) }));
  const row = id => trades.find(x => x.id === id);
  const cur = k => page.evaluate(k => { const e = JR.edit[k]; return { d: e.exit_date ?? null, t: e.exit_time ?? null, box: document.querySelector(`#jr-card-${k} input[oninput*="'exit_date'"]`)?.value ?? null }; }, k);
  const miss = () => page.evaluate(() => [...document.querySelectorAll('#jr-miss label')].map(x => x.textContent));
  const save = async k => { await page.evaluate(k => jrSaveCard(k), k); await wait(600); };
  const open = async k => { await page.evaluate(k => { JR.edit[k]._open = true; jrRender(); }, k); await wait(200); };
  await load(); await open('t1'); await page.evaluate(() => jrSet('t1', 'exit', '4.10')); await wait(200);
  let c = await cur('t1'); ok(c.d === null && c.t === null && c.box === '', `${tag}: past card, exit typed → date/time empty ${JSON.stringify(c)}`);
  await save('t1'); let m = await miss(); ok(m.join() === 'EXIT DATE,EXIT TIME' && !writes.length, `${tag}: pop-up asks ${m.join()}`);
  await page.fill('#jr-miss-0', '2026-11-23'); await page.fill('#jr-miss-1', '15:30'); await page.click('#jr-miss button:text-is("Save")'); await wait(900);
  ok(writes.length === 1 && row(1).exit_date === '2026-11-23' && row(1).exit_time === '15:30' && row(1).d === D && row(1).exit === 4.1, `${tag}: saved 11/23 15:30, counted on ${row(1).d}`);
  // same-day date typed → null, box shows the entry date after reload, groups with the other ABC
  row(1).exit = null; row(1).exit_date = null; row(1).exit_time = null; writes.length = 0;
  await load(); await open('t1'); await page.evaluate(() => jrSet('t1', 'exit', '4.10'));
  await page.locator(`#jr-card-t1 input[oninput*="'exit_date'"]`).fill('11/20/26'); await page.locator('#jr-tm-t1-exit_time').fill('15:30'); await page.locator('#jr-tm-t1-exit_time').dispatchEvent('change'); await save('t1');
  ok(writes.length === 1 && row(1).exit_date === null && row(1).exit_time === '15:30' && !(await miss()).length, `${tag}: same day typed → stored null`);
  await load(); await open('t1'); c = await cur('t1'); const g = await page.evaluate(() => [...document.querySelectorAll('.jr-grp')].map(g => g.dataset.keys));
  ok(c.box === '11/20/26' && g.some(x => x.split(',').sort().join() === 't1,t2'), `${tag}: box shows ${c.box}; grouped ${g}`);
  writes.length = 0; await save('t1'); ok(writes.length === 1 && row(1).exit_date === null && !(await miss()).length, `${tag}: re-save of saved same-day exit asks nothing`);
  // clearing the box on purpose asks again
  writes.length = 0; await load(); await open('t1'); await page.locator(`#jr-card-t1 input[oninput*="'exit_date'"]`).fill(''); await save('t1'); ok(!(await miss()).length && writes.length === 1 && row(1).exit_date === null, `${tag}: STEP129 saved exit, date box cleared → no pop-up`);
  // scalp round on a past day
  await load(); await page.evaluate(() => { JR.edit.gsgA._open = true; jrRender(); jrRound('gsgA', 0, 'exit', '.8'); }); let r = await page.evaluate(() => JR.edit.gsgA.rounds[0].exit_time);
  writes.length = 0; await save('gsgA'); m = await miss(); ok(!r && m.join() === 'ROUND 1 · EXIT TIME' && !writes.length, `${tag}: scalp round time empty, asked (${m.join()})`);
  await page.fill('#jr-miss-0', '14:05'); await page.click('#jr-miss button:text-is("Save")'); await wait(900); ok(row(3).exit_time === '14:05' && row(3).exit_date === null, `${tag}: scalp saved ${row(3).exit_time}`);
  // Sell part on a past-day trade
  await load(); await page.evaluate(() => jrSellPop(4)); const sv = () => page.evaluate(() => [document.getElementById('jr-sl-d').value, document.getElementById('jr-sl-t').value]);
  let x = await sv(); ok(x[0] === '' && x[1] === '', `${tag}: Sell part starts empty`);
  writes.length = 0; await page.fill('#jr-sl-q', '100'); await page.fill('#jr-sl-p', '2.5'); await page.fill('#jr-sl-d', '2026-11-20'); await page.click('#jr-sl-go'); await wait(500); ok(!writes.length, `${tag}: no sale without a time`);
  await page.fill('#jr-sl-t', '10:15'); await page.click('#jr-sl-go'); await wait(900); await until(() => row(4).exit === 2.5); ok(row(4).exit === 2.5 && row(4).exit_date === null && row(4).exit_time === '10:15' && !(await miss()).length, `${tag}: all sold same day → saved, nothing asked`);
  // saved same-day exit without a time asks only for the time
  await load(); await open('t5'); writes.length = 0; await save('t5'); ok(!(await miss()).length && writes.length === 1 && writes[0].body.exit_time === null, `${tag}: STEP129 old trade without exit time saves, no pop-up`);
  // STEP 129: old closed trades without exit time — note, Split / Join, scalp rounds
  row(2).exit_time = null; row(2).rules._solo = undefined; await load(); await open('t2'); writes.length = 0;
  await page.evaluate(() => jrSet('t2', 'notes', 'edited note')); await save('t2');
  ok(!(await miss()).length && writes.length === 1 && row(2).notes === 'edited note' && row(2).exit_time === null, `${tag}: note change saves without pop-up`);
  await load(); writes.length = 0; await page.click('#jr-card-t2 button:text-is("✂ Split")'); await wait(900);
  ok(!(await miss()).length && writes.length === 1 && row(2).rules._solo === true, `${tag}: Split without pop-up`);
  writes.length = 0; await page.click('#jr-card-t2 button:text-is("Join")'); await wait(900);
  ok(!(await miss()).length && writes.length === 1 && !row(2).rules._solo && row(2).exit_time === null, `${tag}: Join without pop-up`);
  Object.assign(row(3), { exit: .8, exit_time: null }); trades.push({ ...row(3), id: 6, exit: null, pnl: null, entry_time: '11:00' });
  await load(); await page.evaluate(() => { JR.edit.gsgA._open = true; jrRender(); jrRound('gsgA', 0, 'entry', '.55'); jrRound('gsgA', 1, 'exit', '.9'); }); await save('gsgA'); m = await miss();
  ok(m.join() === 'ROUND 2 · EXIT TIME', `${tag}: scalp asks only the round gaining an exit (${m.join()})`);
  trades.splice(trades.findIndex(x => x.id === 6), 1);
  // today card: as before
  await load(TODAY); await page.evaluate(() => jrNewCard('penny')); await wait(300);
  const k = await page.evaluate(() => Object.keys(JR.edit).find(x => x[0] === 'n'));
  await page.evaluate(k => { jrSet(k, 'symbol', 'NOW'); jrSet(k, 'qty', '10'); jrSet(k, 'entry', '4'); jrSet(k, 'exit', '5'); }, k); c = await cur(k);
  ok(/^\d\d:\d\d$/.test(c.t) && c.d === null && c.box === '', `${tag}: today card fills the time only ${JSON.stringify(c)}`);
  writes.length = 0; await save(k); ok(writes.length === 1 && writes[0].body.exit_date === null && writes[0].body.exit_time === c.t && !(await miss()).length, `${tag}: today card saves without questions`);
  await load(); await page.evaluate(() => jrNewCard('penny')); await wait(100);
  await page.evaluate(() => { jrSellPop; }); 
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
