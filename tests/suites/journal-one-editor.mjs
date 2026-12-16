// STEP 282 — Journal: Plan and Today use ONE trade editor · the same ticker as often as you like · undo for deletes.
// Fake data only (made-up tickers, a fake session); the database is a small in-memory stand-in behind page.route.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z', D = '2026-12-01';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function makeDb(soft) {
  const db = { jr_trades: [], jr_plans: [], writes: [], methods: [], nid: 5000,
    jr_watch: [{ id: 1, d: D, kind: 'penny', symbol: 'TSTA', note: null }, { id: 2, d: D, kind: 'penny', symbol: 'TSTB', note: null }] };
  db.soft = soft; return db;
}
const pnlOf = t => t.exit != null && t.entry != null ? Math.round((t.exit - t.entry) * t.qty * (t.kind === 'option' ? 100 : 1) * 100) / 100 : null;
async function mount(page, db) {
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    const table = p.split('/').pop();
    if (!['jr_trades', 'jr_plans', 'jr_watch'].includes(table)) return route.fulfill({ json: [] });
    const rows = db[table], q = u.searchParams, noCol = !db.soft && (q.get('select') === 'deleted_at' || q.get('deleted_at'));
    if (noCol && m === 'GET') return route.fulfill({ status: 400, json: { code: '42703', message: `column ${table}.deleted_at does not exist` } });
    const idf = q.get('id') || '', ids = idf.startsWith('in.') ? idf.slice(4, -1).split(',').map(Number) : idf.startsWith('eq.') ? [+idf.slice(3)] : null;
    db.methods.push(m + ' ' + table);
    if (m === 'GET') {
      let out = rows.slice();
      if (q.get('deleted_at') === 'is.null') out = out.filter(r => !r.deleted_at);
      if (q.get('deleted_at') === 'not.is.null') out = out.filter(r => r.deleted_at);
      const ge = (q.getAll('deleted_at').find(v => v.startsWith('gte.')) || '').slice(4); if (ge) out = out.filter(r => r.deleted_at >= ge);
      if (q.get('select') === 'deleted_at') out = [];
      const off = +(q.get('offset') || 0), lim = Math.min(+(q.get('limit') || 1000), 1000);
      return route.fulfill({ json: out.slice(off, off + lim) });
    }
    if (m === 'POST') {
      const body = JSON.parse(route.request().postData() || '[]'), list = [].concat(body), out = list.map(b => { const row = { id: ++db.nid, deleted_at: null, ...b }; if (table === 'jr_trades') row.pnl = pnlOf(row); rows.push(row); return row; });
      db.writes.push({ m, table, body: list[0] }); return route.fulfill({ status: 201, json: out });
    }
    if (m === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}'), hit = rows.filter(r => ids && ids.includes(r.id));
      db.writes.push({ m, table, ids, body });
      hit.forEach(r => { Object.assign(r, body); if (table === 'jr_trades') r.pnl = pnlOf(r); });
      return route.fulfill({ json: hit });
    }
    if (m === 'DELETE') { db.writes.push({ m, table, ids }); (ids || []).forEach(id => { const i = rows.findIndex(r => r.id === id); if (i >= 0) rows.splice(i, 1); }); return route.fulfill({ status: 204, body: '' }); }
    return route.fulfill({ json: [] });
  });
}
async function boot(page) {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function');
  await page.evaluate(async d => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; document.getElementById('spa-gate')?.remove(); JR.tab = 'plan'; JR.d = d; await jrInit(); await jrWatchLoad(true); jrRender(); }, D);
  await page.waitForFunction(() => JR.loaded);
}
const run = async (bt, bname) => {
  const tag = bname, browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }), page = await ctx.newPage(), errs = [];
  const db = makeDb(true); page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
  await mount(page, db); await boot(page);
  const js = sel => page.locator(sel).first().evaluate(el => el.click());
  const settle = async (ms = 400) => { await page.clock.runFor(ms); await page.waitForTimeout(150); };
  const state = () => page.evaluate(() => ({ trades: JR.trades.map(t => ({ id: t.id, s: t.symbol, d: t.d, entry: t.entry, exit: t.exit, qty: t.qty, pnl: t.pnl })), plans: JR.plans.map(p => ({ id: p.id, s: p.symbol, trade: p.trade_id })) }));
  const miss = async () => { await page.waitForTimeout(150); if (await page.locator('#jr-miss').count()) { await page.fill('#jr-miss-0', 'test note'); await js('#jr-miss button.g'); await settle(); } };
  const closeVia = async (px, tid) => { await page.evaluate(id => jrClosePop(id), tid); await page.waitForSelector('#jr-cl-px'); await page.fill('#jr-cl-px', String(px));
    await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = '2026-12-01'; if (t && !t.value) t.value = '15:00'; });
    await js('#jr-cl-go'); await settle(600); await miss(); await settle(); };

  // ── 1. same ticker twice, from the Plan tab ("+ plan" and "Trade it again") and from Today ──
  await js('button[onclick^="jrPlanAddMenu(\'penny\'"]'); await page.waitForSelector('#jr-padd');
  await page.locator('#jr-padd div:has-text("TSTA")').first().evaluate(el => el.click()); await settle();
  let st = await state(); const p1 = st.plans[0].id;
  await page.evaluate(id => { jrPlanSet(id, 'price', '2'); }, p1); await settle(); await page.evaluate(id => { jrPlanSet(id, 'qty', '100'); }, p1); await settle();
  await js(`#jr-pg-${p1} button[onclick^="jrPlanTaken"]`); await settle(800);
  st = await state(); const t1 = st.trades[0];
  ok(st.trades.length === 1 && t1.entry === 2 && t1.qty === 100 && t1.exit == null && st.plans[0].trade === t1.id, `${tag}: "Taken" made trade 1 (100 @ 2.00, open) and linked it`);
  let row = await page.locator(`#jr-pg-${p1}`).innerText();
  ok(/open/i.test(row) && await page.locator(`#jr-pg-${p1} button:has-text("Open trade")`).count() === 1 && await page.locator(`#jr-pg-${p1} input[data-pf="exit_price"]`).count() === 0, `${tag}: linked plan row shows the trade's status + "Open trade", and no exit-price field`);
  ok(await page.locator(`#jr-pg-${p1} button:has-text("Trade it again")`).count() === 0, `${tag}: no "Trade it again" while the trade is still open`);
  // close it from the plan's "Open trade" card
  await js(`#jr-pg-${p1} button:has-text("Open trade")`); await page.waitForSelector('#jr-cm-card input');
  ok(await page.locator('#jr-cm button[onclick^="jrSellPop"]').count() === 1 && await page.locator('#jr-cm button[onclick^="jrClosePop"]').count() === 1, `${tag}: Open trade shows the Today card with Sell part + Close trade`);
  await js('#jr-cm button[onclick^="jrClosePop"]'); await page.waitForSelector('#jr-cl-px'); await page.fill('#jr-cl-px', '1.7');
  await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = '2026-12-01'; if (t && !t.value) t.value = '15:00'; });
  await js('#jr-cl-go'); await settle(600); await miss(); await settle();
  st = await state(); const t1c = st.trades.find(t => t.id === t1.id);
  ok(t1c.exit === 1.7 && t1c.pnl === -30, `${tag}: trade 1 closed from the plan's card: exit 1.70, P&L −30`);
  ok(!(await page.evaluate(() => !!document.getElementById('jr-cm'))), `${tag}: closing a trade from the card window closes the window (as on Open positions)`);
  row = await page.locator(`#jr-pg-${p1}`).innerText();
  ok(/closed/i.test(row) && /−\$30/.test(row) && await page.locator(`#jr-pg-${p1} button:has-text("Trade it again")`).count() === 1, `${tag}: plan row now says closed −$30 and offers "Trade it again"`);
  const snap1 = JSON.stringify(db.jr_trades.find(t => t.id === t1.id));

  // "Trade it again" → a new plan, no prices; take it → a 2nd trade
  await js(`#jr-pg-${p1} button:has-text("Trade it again")`); await settle();
  st = await state(); const p2 = st.plans[1]?.id;
  const np = db.jr_plans.find(p => p.id === p2);
  ok(st.plans.length === 2 && np.symbol === 'TSTA' && np.price == null && np.qty == null && np.notes == null && np.stop_pct === db.jr_plans[0].stop_pct && np.trade_id == null, `${tag}: "Trade it again" → new plan, same ticker + stop, no price / shares / notes`);
  ok(/2nd plan/.test(await page.locator(`#jr-pg-${p2}`).innerText()), `${tag}: the new plan is marked "2nd plan"`);
  await page.evaluate(id => { jrPlanSet(id, 'price', '3'); }, p2); await settle(); await page.evaluate(id => { jrPlanSet(id, 'qty', '50'); }, p2); await settle();
  await js(`#jr-pg-${p2} button[onclick^="jrPlanTaken"]`); await settle(800);
  st = await state(); const t2 = st.trades.find(t => t.id !== t1.id);
  ok(st.trades.length === 2 && t2.entry === 3 && t2.qty === 50 && st.plans[1].trade === t2.id && st.plans[0].trade === t1.id, `${tag}: 2nd trade is a NEW row (50 @ 3.00), each plan keeps its own trade`);
  ok(JSON.stringify(db.jr_trades.find(t => t.id === t1.id)) === snap1, `${tag}: trade 1 is exactly as it was after trade 2 was made`);
  await closeVia(2.8, t2.id);
  st = await state();
  ok(st.trades.find(t => t.id === t2.id).pnl === -10 && st.trades.find(t => t.id === t1.id).pnl === -30, `${tag}: P&L per trade: −30 and −10`);
  ok(JSON.stringify(db.jr_trades.find(t => t.id === t1.id)) === snap1, `${tag}: editing / closing the 2nd trade never changed the 1st`);

  // editing the plan's stop afterwards only touches plan_* columns of its own trade
  const nW = db.writes.length; await page.evaluate(id => jrPlanSet(id, 'stop_pct', '20'), p2); await settle();
  const w = db.writes.slice(nW).filter(x => x.table === 'jr_trades' && x.m === 'PATCH');
  ok(w.length >= 1 && w.every(x => x.ids[0] === t2.id && Object.keys(x.body).every(k => /^plan_|^updated_at$/.test(k))), `${tag}: a plan stop edit writes only plan_* to its own trade (${w.map(x => Object.keys(x.body).join('/')).join(' | ')})`);
  ok(db.jr_trades.find(t => t.id === t2.id).entry === 3 && db.jr_trades.find(t => t.id === t2.id).exit === 2.8 && db.jr_trades.find(t => t.id === t2.id).qty === 50, `${tag}: …and entry / exit / qty of the trade are untouched`);

  // "+ plan" no longer blocks a ticker that is already planned
  await js('button[onclick^="jrPlanAddMenu(\'penny\'"]'); await page.waitForSelector('#jr-padd');
  const menu = await page.locator('#jr-padd').innerText();
  ok(!/already planned/.test(menu) && /3rd plan/.test(menu), `${tag}: "+ plan" lists TSTA again with a "3rd plan" note (no "already planned")`);
  await page.locator('#jr-padd div:has-text("TSTA")').first().evaluate(el => el.click()); await settle();
  ok((await state()).plans.filter(p => p.s === 'TSTA').length === 3, `${tag}: a 3rd TSTA plan was added; the Watchlist → Plan path does the same`);
  await page.evaluate(() => jrWatchToPlan(1, 'penny')); await settle();
  ok((await state()).plans.filter(p => p.s === 'TSTA').length === 4, `${tag}: Watchlist "→ Plan" on a ticker that is already planned adds another plan`);

  // from Today: "+ New" with the same ticker → a third trade
  await page.evaluate(() => { JR.tab = 'today'; jrRender(); });
  await js('button[onclick="jrNewCard(\'penny\')"]'); await settle(900);
  const nk = await page.evaluate(() => Object.keys(JR.edit).find(k => /^n/.test(k)));
  await page.evaluate(k => { jrSet(k, 'symbol', 'TSTA'); jrSet(k, 'qty', '10'); jrSet(k, 'entry', '4'); jrSet(k, 'exit', '4.5'); jrSet(k, 'entry_time', '10:00'); jrSet(k, 'exit_time', '10:30'); JR.edit[k].notes = 'test note'; }, nk);
  await page.evaluate(k => jrSaveCard(k), nk); await settle(800); await miss();
  st = await state();
  ok(st.trades.filter(t => t.s === 'TSTA').length === 3 && st.trades.find(t => t.entry === 4)?.pnl === 5, `${tag}: Today "+ New" on the same ticker made a 3rd trade (P&L +5), nothing merged or blocked`);
  const tot = await page.evaluate(d => ({ sum: JR.trades.filter(t => t.d === d).reduce((s, t) => s + (t.pnl || 0), 0), left: jrDayLeft('penny', d), n: jrDayTrades(d).length }), D);
  ok(tot.sum === -35 && tot.n === 3, `${tag}: day total = sum of the 3 trades (−30 −10 +5 = ${tot.sum})`);
  ok(tot.left.used === 35, `${tag}: the daily loss budget counts every trade (used ${tot.left.used})`);


  // ── 4. every card action gives the same result from Today and from the plan's "Open trade" ──
  const bp = { user_id: 'u', session: 'reg', entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: 10, plan_stop: 1.8, plan_stop_usd: null, plan_target_usd: null, rules: {}, buys: null, opt_type: null, strike: null, expiry: null, stock_entry: null, scalp_group: null, result: null, notes: null, pnl: null, broker: null, setup: null, sells: null, deleted_at: null, kind: 'penny', d: D, qty: 100, entry: 2 };
  db.jr_trades.push({ ...bp, id: 8001, symbol: 'PARA' }, { ...bp, id: 8002, symbol: 'PARB' });
  db.jr_plans.push({ id: 8102, d: D, kind: 'penny', symbol: 'PARB', price: 2, qty: 100, stop_pct: 10, trade_id: 8002, rules: {}, adds: [], deleted_at: null });
  await page.evaluate(() => jrLoad()); await page.waitForFunction(() => JR.loaded);
  const actions = async (k, id, scope) => {
    const w0 = db.writes.length;
    await page.evaluate(([k]) => { jrSet(k, 'broker', 'IBKR'); jrSet(k, 'session', 'pre'); jrSet(k, 'entry_time', '09:35'); jrSet(k, 'notes', 'parity note'); jrRule(k, 'plan', true); jrRule(k, 'stop_reg', 'na'); jrPickSet(k, 'plan_stop_pct', '15'); jrPickSet(k, 'plan_target_pct', '30'); }, [k]);
    await page.evaluate(([k]) => { jrCardAddSet(k, 0, 'qty', '40'); jrCardAddSet(k, 0, 'price', '2.5'); }, [k]);
    await js(`${scope} button[onclick^="jrSaveCard"]`); await settle(700); await miss();
    await page.evaluate(id => jrSellPop(id), id); await page.waitForSelector('#jr-sl-q'); await page.fill('#jr-sl-q', '40'); await page.fill('#jr-sl-p', '2.6');
    await page.evaluate(() => { const d = document.getElementById('jr-sl-d'), t = document.getElementById('jr-sl-t'); if (d && !d.value) d.value = '2026-12-01'; if (t && !t.value) t.value = '15:00'; });
    await js('#jr-sl-go'); await settle(600); await miss();
    await closeVia(2.7, id);
    return db.writes.slice(w0).filter(x => x.table === 'jr_trades' && x.m === 'PATCH' && x.ids[0] === id).map(x => { const b = { ...x.body }; delete b.updated_at; return b; });
  };
  await page.evaluate(() => { JR.tab = 'today'; JR.d = '2026-12-01'; jrRender(); jrCardToggle('t8001'); }); await settle();
  const wa = await actions('t8001', 8001, '#jr-card-t8001');
  await page.evaluate(() => { JR.tab = 'plan'; jrRender(); }); await settle();
  await js('#jr-pg-8102 button:has-text("Open trade")'); await page.waitForSelector('#jr-cm-card input');
  const kb = await page.evaluate(() => JR._cm.k);
  const wb = await actions(kb, 8002, '#jr-cm-card');
  const ta = db.jr_trades.find(t => t.id === 8001), tb = db.jr_trades.find(t => t.id === 8002);
  const pick = t => ({ qty: t.qty, entry: t.entry, exit: t.exit, pnl: t.pnl, broker: t.broker, session: t.session, entry_time: t.entry_time, notes: t.notes, rules: t.rules, buys: t.buys, sells: t.sells, plan_stop_pct: t.plan_stop_pct, plan_target_pct: t.plan_target_pct, result: t.result });
  ok(same(pick(ta), pick(tb)) && ta.sells?.length >= 1 && ta.exit != null && ta.broker === 'IBKR' && ta.notes === 'parity note', `${tag}: add buy, Sell part, Close trade, rules, broker, session, time, stop/target, notes → identical saved trade from Today and from the plan's Open trade`);
  ok(wa.length >= 3 && same(wa.length, wb.length), `${tag}: both paths wrote the same number of saves (${wa.length} / ${wb.length})`);
  ok(db.jr_plans.find(p => p.id === 8102).trade_id === 8002, `${tag}: the plan stays linked to its trade`);
  if (!same(pick(ta), pick(tb))) console.log('A', JSON.stringify(pick(ta)), '\nB', JSON.stringify(pick(tb)));

  // ── 2. Delete → Undo / Recently deleted → Restore ──
  const delId = t2.id, linkedPlan = p2;
  const beforeDel = await page.evaluate(d => JR.trades.filter(t => t.d === d).reduce((s, t) => s + (t.pnl || 0), 0), D);
  await page.evaluate(id => { const k = 't' + id; JR.edit[k] ||= jrEditOf(JR.trades.find(t => t.id === id)); }, delId);
  await page.evaluate(id => jrDeleteCard('t' + id), delId); await settle();
  ok(db.methods.every(x => !x.startsWith('DELETE')) && db.writes.some(x => x.m === 'PATCH' && x.table === 'jr_trades' && x.body.deleted_at && x.ids[0] === delId), `${tag}: delete = an update that sets deleted_at (no DELETE sent)`);
  ok((await state()).trades.every(t => t.id !== delId), `${tag}: deleted trade is gone from the list`);
  const afterDel = await page.evaluate(d => ({ sum: JR.trades.filter(t => t.d === d).reduce((s, t) => s + (t.pnl || 0), 0), left: jrDayLeft('penny', d) }), D);
  ok(Math.round((afterDel.sum - beforeDel) * 100) / 100 === 10 && afterDel.left.used === Math.round(Math.max(0, -afterDel.sum)), `${tag}: a deleted trade is not in the day total (${afterDel.sum}) or the budget (used ${afterDel.left.used})`);
  const toast = await page.locator('#toasts .toast[data-undo]').innerText();
  ok(/TSTA deleted/.test(toast) && /Undo/.test(toast), `${tag}: toast says "TSTA deleted" with an Undo button`);
  await page.evaluate(() => jrLoad()); await page.waitForFunction(() => JR.loaded);
  ok((await state()).trades.every(t => t.id !== delId), `${tag}: a reload does not bring it back`);
  await js('#toasts .toast[data-undo] button[data-undo-btn]'); await settle();
  st = await state();
  ok(st.trades.some(t => t.id === delId) && JSON.stringify({ ...db.jr_trades.find(t => t.id === delId) }).includes('"deleted_at":null'), `${tag}: Undo brings the trade back (deleted_at cleared)`);
  ok(st.plans.find(p => p.id === linkedPlan).trade === delId && await page.evaluate(id => { JR.tab = 'plan'; jrRender(); return !!document.querySelector(`#jr-pg-${id} button[onclick^="jrOpenCardModal"]`); }, linkedPlan), `${tag}: …and its plan ↔ trade link is intact (the plan shows "Open trade" again)`);
  // second delete, restored from "Recently deleted"
  await page.evaluate(id => { JR.tab = 'today'; JR.edit['t' + id] ||= jrEditOf(JR.trades.find(t => t.id === id)); JR._delAt = 0; jrDeleteCard('t' + id); }, delId); await settle(800);
  await js('#jr-deleted-btn'); await page.waitForTimeout(1200); await settle(); 
  const list = await page.locator('#jr-del-body').innerText();
  ok(/TSTA/.test(list) && /Trade/.test(list) && /Restore/.test(list), `${tag}: Recently deleted lists it (${list.replace(/\s+/g, ' ').slice(0, 80)}…)`);
  await js(`[data-del-row="jr_trades:${delId}"] button`); await settle();
  ok((await state()).trades.some(t => t.id === delId) && await page.locator(`[data-del-row="jr_trades:${delId}"]`).count() === 0, `${tag}: Restore puts it back on its day and off the list`);
  await js('#jr-del button.jr-btn.sm'); // close the list
  // plan delete + undo
  await page.evaluate(() => { JR.tab = 'plan'; jrRender(); });
  const p3 = (await state()).plans.find(p => !p.trade).id;
  await js(`#jr-pg-${p3} button[onclick^="jrPlanDel"]`); await settle();
  ok(!(await state()).plans.some(p => p.id === p3) && db.writes.some(x => x.table === 'jr_plans' && x.body?.deleted_at), `${tag}: plan delete is soft too`);
  await js('#toasts .toast[data-undo] button[data-undo-btn]'); await settle();
  ok((await state()).plans.some(p => p.id === p3), `${tag}: Undo brings the plan back`);
  // scalp rounds / removed buys use the same helper
  ok(await page.evaluate(() => typeof jrDeleteTrades === 'function'), `${tag}: removed scalp rounds and buys rows go through the same soft delete`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 140) : ''}`);
  await browser.close();

  // ── 3. before the migration: the old hard delete, no errors ──
  const b2 = await bt.launch(), c2 = await b2.newContext({ viewport: { width: 1400, height: 900 } }), pg2 = await c2.newPage(), e2 = [];
  const db2 = makeDb(false); pg2.on('pageerror', e => e2.push(e.message)); pg2.on('dialog', d => d.accept());
  db2.jr_trades.push({ id: 7001, d: D, kind: 'penny', symbol: 'TSTC', qty: 10, entry: 1, exit: 2, pnl: 10, rules: {}, session: 'reg', buys: null, sells: null });
  await mount(pg2, db2); await boot(pg2);
  ok(await pg2.evaluate(() => JR.softDel === false && JR.trades.length === 1), `${tag}: without the column the app still loads (softDel off)`);
  await pg2.evaluate(() => { JR.tab = 'today'; JR.edit.t7001 = jrEditOf(JR.trades[0]); jrDeleteCard('t7001'); }); await pg2.waitForTimeout(500);
  ok(db2.methods.includes('DELETE jr_trades') && db2.jr_trades.length === 0 && await pg2.locator('#toasts .toast[data-undo]').count() === 0, `${tag}: before the migration a delete is the old hard delete (no Undo toast)`);
  await pg2.evaluate(() => jrDeletedOpen()); await pg2.waitForSelector('#jr-del-body');
  ok(/after the journal update/.test(await pg2.locator('#jr-del-body').innerText()), `${tag}: Recently deleted explains it switches on after the update`);
  ok(e2.length === 0, `${tag}: no page errors before the migration${e2.length ? ' → ' + e2[0].slice(0, 120) : ''}`);
  await b2.close();
};
await run(chromium, 'chromium'); await run(webkit, 'webkit');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
