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

const OLD = { plan: true, stop_reg: true, size: true, trail: true, nochase: true };
const mk = o => Object.assign({ d: TODAY, kind: 'penny', symbol: 'AAA', session: 'reg', qty: 100, entry: 2, exit: 2.5, pnl: 50, stop_used: '10', rules: { ...OLD }, result: 'clean', notes: null, setup: null, buys: null, scalp_group: null, sells: null, source: null }, o);
const TRADES = () => [mk({ id: 50, symbol: 'OLDC' }), mk({ id: 51, symbol: 'OLDO', exit: null, pnl: null }), mk({ id: 52, kind: 'option', symbol: 'SPY', opt_type: 'call', setup: 'scalp', strike: '500', expiry: TODAY, rules: { market: true, plan: true, stoporder: true, twoloss: true, dailymax: true, powerhour: true } }), mk({ id: 53, symbol: 'PAST', rules: { ...OLD, _v: 8, volume: true, followed: true, setup_kind: 'other', setup_text: 'Gap and go' } })];
async function boot(bt, opts) {
  const browser = await bt.launch(); const ctx = await browser.newContext({ ...opts, acceptDownloads: true }); const errs = [], writes = [], trades = TRADES(), plans = []; let nid = 900;
  await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); } catch (_) {} }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    const table = p.split('/').pop(), list = table === 'jr_trades' ? trades : table === 'jr_plans' ? plans : null;
    if (m === 'GET') return route.fulfill({ json: list || [] });
    const body = JSON.parse(route.request().postData() || '{}'), id = +(u.searchParams.get('id') || '').replace('eq.', '');
    writes.push({ table, m, id, body });
    if (!list) return route.fulfill({ status: 201, json: [] });
    if (m === 'POST') { const row = { id: ++nid, ...(Array.isArray(body) ? body[0] : body) }; list.push(row); return route.fulfill({ status: 201, json: [row] }); }
    if (m === 'PATCH') { const row = list.find(x => x.id === id); if (row) Object.assign(row, body); return route.fulfill({ json: row ? [row] : [] }); }
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push('PAGEERROR ' + e.message)); page.on('console', c => { if (c.type() === 'error' && !IGNORE.test(c.text())) errs.push(c.text()); }); page.on('dialog', d => d.accept());
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof jrOpenCardModal === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  await page.evaluate(async () => { JR.tab = 'today'; goPage('journal', null); }); await page.waitForFunction(() => JR.loaded && JR.trades.length === 4, null, { timeout: 15000 }); await page.evaluate(() => jrEodClose());   /* the Scan window opens by itself on Journal; these checks are about the page under it */
  await page.evaluate(d => { JR.d = d; jrRender(); }, TODAY); await page.waitForTimeout(300);
  return { browser, page, errs, writes, trades, plans };
}
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`, phone = w < 600;
  const { browser, page, errs, writes, trades, plans } = await boot(bt, { viewport: { width: w, height: h }, hasTouch: phone });
  const wait = ms => page.waitForTimeout(ms);
  if (phone) await page.addStyleTag({ content: '.jr-sticky{position:static!important}' });   // existing phone bug: the pinned Today block covers the cards
  const res = k => page.evaluate(k => document.getElementById('jr-res-' + k).textContent.replace(/\s+/g, ' ').trim(), k);
  const seg = async (k, rule, label) => { const b = page.locator(`#jr-card-${k} .jr-yn[data-rule="${rule}"] button:text-is("${label}")`).first(); await b.evaluate(e => e.scrollIntoView({ block: 'end' })); await b.click(); };
  const tick = (k, n) => page.evaluate(([k, n]) => { const row = [...document.querySelectorAll(`#jr-card-${k} .jr-chk`)].find(r => new RegExp('^\\s*(N/A)?\\s*' + n + ' ').test(r.textContent)); row.querySelector('input[type=checkbox]').click(); }, [k, n]);
  const rows = k => page.evaluate(k => [...document.querySelectorAll(`#jr-card-${k} .jr-chk`)].map(r => ({ t: r.textContent.replace(/\s+/g, ' ').trim(), seg: [...r.querySelectorAll('.jr-yn button')].map(b => b.textContent + (b.classList.contains('on') ? '*' : '')).join('/'), box: r.querySelectorAll('input[type=checkbox]').length })), k);
  // ---- new stock trade
  await page.evaluate(() => jrNewCard('penny')); await wait(300);
  const k = await page.evaluate(() => Object.keys(JR.edit).find(x => x[0] === 'n'));
  await page.evaluate(k => { jrSet(k, 'symbol', 'NEWX'); jrSet(k, 'qty', '100'); jrSet(k, 'entry', '2'); JR.edit[k]._open = true; jrRender(); }, k); await wait(300);
  let r = await rows(k);
  ok(r.length === 8 && /7 Volume criteria: at least 1M shares traded and volume increasing/.test(r[6].t) && /8 Setup followed/.test(r[7].t), `${tag}: new stock card shows 8 rules (${r.length})`);
  ok(r[1].seg === 'Yes/No/N/A' && r[4].seg === 'Yes/No' && r[6].seg === 'Yes/No' && r[7].seg === 'Yes/No' && !r[1].box && !r[4].box && !/N\/A/.test(r[4].t.replace(/^.*?5 /, '')), `${tag}: rule 2 Yes/No/N/A; rules 5, 7, 8 Yes/No only (no N/A box on 5)`);
  const opts = await page.evaluate(k => [...document.querySelector(`#jr-card-${k} .jr-setup`).options].map(o => o.textContent), k);
  ok(JSON.stringify(opts) === JSON.stringify(['—', 'ABCD', 'RCT', 'Dip buy', 'Gap and go', 'Other – describe it']), `${tag}: setup list ${opts.join(' | ')}`);
  for (const n of [1, 3, 6]) { await tick(k, n); await wait(120); }
  await seg(k, 'stop_pre', 'N/A'); await seg(k, 'trail', 'Yes'); await seg(k, 'volume', 'Yes'); await seg(k, 'followed', 'Yes'); await wait(250);
  ok((await res(k)).startsWith('CLEAN'), `${tag}: all kept, rule 2 N/A → ${await res(k)}`);
  await seg(k, 'volume', 'No'); await wait(150); ok(/^WARNING rule 7 not kept/.test(await res(k)), `${tag}: rule 7 No → ${await res(k)}`);
  await seg(k, 'volume', 'Yes'); await seg(k, 'followed', 'No'); await wait(150); ok(/^WARNING rule 8 not kept/.test(await res(k)), `${tag}: rule 8 No → ${await res(k)}`);
  await seg(k, 'followed', 'Yes'); await seg(k, 'trail', 'No'); await wait(150); ok(/^WARNING rule 5 not kept/.test(await res(k)), `${tag}: rule 5 No → ${await res(k)}`);
  await seg(k, 'trail', 'Yes'); await seg(k, 'stop_pre', 'No'); await wait(150); ok((await res(k)).startsWith('CLEAN'), `${tag}: rule 2 No with rule 3 kept → ${await res(k)} (as before)`);
  await tick(k, 3); await wait(150); ok((await res(k)).startsWith('FAIL'), `${tag}: no stop at all → ${(await res(k)).slice(0, 40)}`);
  await seg(k, 'stop_pre', 'N/A'); await wait(150); ok((await res(k)).startsWith('FAIL'), `${tag}: rule 2 N/A and rule 3 not kept → still FAIL (N/A is not a kept stop)`);
  await seg(k, 'stop_pre', 'Yes'); await wait(150); ok((await res(k)).startsWith('CLEAN'), `${tag}: rule 2 Yes counts as the stop → ${await res(k)}`);
  await tick(k, 3); await seg(k, 'stop_pre', 'N/A'); await seg(k, 'trail', 'No'); await seg(k, 'volume', 'No');
  await page.selectOption(`#jr-card-${k} .jr-setup`, 'other'); await wait(250);
  await page.fill(`#jr-card-${k} .jr-setup-text`, 'Red to green <b>'); await wait(150);
  writes.length = 0; await page.evaluate(k => jrSaveCard(k), k); await wait(900);
  const ins = writes.find(x => x.table === 'jr_trades' && x.m === 'POST'); const sv = ins && (Array.isArray(ins.body) ? ins.body[0] : ins.body);
  ok(sv && sv.rules.stop_pre === 'na' && sv.rules.trail === false && sv.rules.volume === false && sv.rules.followed === true && sv.rules.setup_kind === 'other' && sv.rules.setup_text === 'Red to green <b>' && sv.rules._v === 8 && sv.result === 'warning' && sv.setup === null, `${tag}: saved → ${sv && JSON.stringify(sv.rules)} result ${sv && sv.result}`);
  const id = trades.find(t => t.symbol === 'NEWX').id;
  await page.evaluate(id => { JR.edit['t' + id]._open = true; jrRender(); }, id); await wait(300);
  r = await rows('t' + id);
  ok(r[1].seg === 'Yes/No/N/A*' && r[4].seg === 'Yes/No*' && r[6].seg === 'Yes/No*' && r[7].seg === 'Yes*/No' && await page.inputValue(`#jr-card-t${id} .jr-setup-text`) === 'Red to green <b>', `${tag}: reopened card shows the saved choices and typed setup`);
  for (const v of ['abcd', 'rct', 'dip']) { await page.selectOption(`#jr-card-t${id} .jr-setup`, v); await wait(150); await page.evaluate(id => jrSaveCard('t' + id), id); await wait(600); ok(trades.find(t => t.id === id).rules.setup_kind === v && trades.find(t => t.id === id).rules.setup_text === undefined, `${tag}: setup ${v} saved`); await page.evaluate(id => { JR.edit['t' + id]._open = true; jrRender(); }, id); await wait(200); }
  // ---- linked plan: Plan tab unchanged, editing it keeps rules 7/8 and the setup
  const pl = plans.find(x => x.trade_id === id);
  if (pl) {
    await page.evaluate(([pid, d]) => { localStorage.setItem('jr_plan_open', JSON.stringify([pid])); JR.d = d; jrTab('plan'); }, [pl.id, TODAY]); await wait(900);
    const n = await page.evaluate(pid => document.querySelectorAll(`#jr-pg-${pid} details .jr-chk`).length, pl.id);
    ok(n === 0 && await page.locator(`#jr-pg-${pl.id} button:has-text("Open trade")`).count() === 1, `${tag}: STEP 282 — a plan with a trade lists no rules (${n}); they live in the trade card (Open trade)`);
    await page.evaluate(pid => jrPlanRule(pid, 'plan', true), pl.id); await wait(900);
    const t = trades.find(x => x.id === id);
    ok(t.rules.followed === true && t.rules.volume === false && t.rules.setup_kind === 'dip' && t.rules._v === 8, `${tag}: a Plan edit keeps rules 7, 8 and the setup on the trade`);
    await page.evaluate(() => jrTab('today')); await wait(400);
  } else ok(false, `${tag}: no linked plan line made`);
  // ---- old trade: unchanged
  writes.length = 0;
  await page.evaluate(() => { jrTab('today'); JR.edit['t50'] = jrEditOf(JR.trades.find(t => t.id === 50)); JR.edit['t50']._open = true; jrRender(); }); await wait(500);
  r = await rows('t50');
  ok(r.length === 8 && r[6].seg === 'Yes/No' && r[7].seg === 'Yes/No' && !/N\/A/.test(r[6].t + r[7].t) && (await res('t50')).startsWith('CLEAN') && !writes.length, `${tag}: old trade opens with 7/8 empty (nothing selected), result ${await res('t50')}, nothing written`);
  const br = await page.evaluate(() => jrBroken(JR.trades.find(t => t.id === 50)).map(x => x.k));
  ok(br.length === 0 || (br.length === 1 && br[0] === 'stop_pre') , `${tag}: reports count no broken 7/8 on the old trade (${br.join()})`);
  await page.evaluate(() => jrSaveCard('t50')); await wait(700);
  ok(trades.find(t => t.id === 50).result === 'clean' && !('volume' in trades.find(t => t.id === 50).rules) && !('_v' in trades.find(t => t.id === 50).rules), `${tag}: pressing Save on the old trade keeps it CLEAN, no 7/8 added`);
  // ---- open positions window
  await page.evaluate(async () => { jrTab('open'); }); await wait(500); await page.evaluate(() => jrOpenCardModal(51)); await wait(800);
  r = await page.evaluate(() => [...document.querySelectorAll('#jr-cm-card .jr-yn')].map(s => s.dataset.rule));
  ok(r.join() === 'stop_pre,trail,volume,followed', `${tag}: Open positions window has the button rules`);
  await page.locator('#jr-cm-card .jr-yn[data-rule="volume"] button:text-is("No")').click(); await wait(300);
  const cmRes = await page.evaluate(() => document.querySelector('#jr-cm-card [id^="jr-res-"]').textContent);
  ok(await page.locator('#jr-cm-card .jr-yn[data-rule="volume"] button.on').textContent() === 'No' && /WARNING/.test(cmRes), `${tag}: window: rule 7 No highlights, result ${cmRes.trim().slice(0, 40)}`);
  await page.selectOption('#jr-cm-card .jr-setup', 'abcd'); await wait(300);
  ok(await page.inputValue('#jr-cm-card .jr-setup') === 'abcd', `${tag}: window: setup choice stays`);
  const fits = await page.evaluate(() => { const c = document.querySelector('#jr-cm-card'); const r = c.getBoundingClientRect(); return [...c.querySelectorAll('.jr-yn, .jr-setup')].every(e => { const x = e.getBoundingClientRect(); return x.left >= r.left - 1 && x.right <= r.right + 1; }); });
  ok(fits, `${tag}: buttons and dropdown stay inside the card`);
  
  await page.evaluate(() => jrCmClose(true));
  // ---- options card unchanged
  await page.evaluate(() => { jrTab('today'); JR.edit['t52'] = jrEditOf(JR.trades.find(t => t.id === 52)); JR.edit['t52']._open = true; jrRender(); }); await wait(400);
  const o = await page.evaluate(() => ({ yn: document.querySelectorAll('#jr-card-t52 .jr-yn, #jr-card-t52 .jr-setup').length, n: document.querySelectorAll('#jr-card-t52 .jr-chk').length }));
  ok(o.yn === 0 && o.n === 7, `${tag}: options card unchanged (${o.n} tick rules, no buttons)`);
  // ---- PDF
  await page.evaluate(d => { JR.d = d; jrRender(); }, TODAY);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.evaluate(() => { jrPdf('day'); })]);
  const pdf = fs.readFileSync(await dl.path()).toString('latin1');
  const txt = [...pdf.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1]).join(' ').replace(/\\([()])/g, '$1').replace(/\s+/g, ' ');
  ok(/Volume criteria: at least 1M shares/.test(txt) && /Setup followed/.test(txt) && /Rules kept \(1-8\)/.test(txt), `${tag}: PDF lists rules 7 and 8, column "Rules kept (1-8)"`);
  ok(/\[ \]7 \[ \]8/.test(txt), `${tag}: PDF shows 7/8 empty on older trades`);
  ok(!errs.length, `${tag}: no console errors ${errs[0] || ''}`);
  await browser.close();
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);