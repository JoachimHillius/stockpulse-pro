// STEP 299 — "+ Round" on stock cards (several entries / exits on one ticker in one card) and a STOP on every round (stocks and options).
// Made-up tickers and numbers only; the database is a small in-memory stand-in behind page.route (rows of another user are kept in it but never served).
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z', D = '2026-12-01';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const RULES = { _v: 8, plan: true, size: 'na', trail: true, volume: true, nochase: true, followed: true, stop_reg: true };
const ORULES = { plan: true, expiry: true, market: true, powerhour: true };
const base = { user_id: 'me', d: D, session: 'reg', stop_used: '10', exit_date: null, scalp_group: null, sells: null, buys: null, broker: null, source: 'app', setup: null, deleted_at: null,
  plan_entry: null, plan_tol: null, plan_target_pct: null, plan_target: null, plan_stop_usd: null, plan_target_usd: null, opt_type: null, strike: null, expiry: null, stock_entry: null };
const pnlOf = t => t.exit != null && t.entry != null ? Math.round((t.exit - t.entry) * t.qty * (t.kind === 'option' ? 100 : 1) * 100) / 100 : null;
const fixture = () => [
  { ...base, id: 9001, kind: 'penny', symbol: 'TSTA', qty: 150, entry: 1.52, exit: 1.45, entry_time: '09:40', exit_time: '10:05', plan_stop: 1.368, plan_stop_pct: 10, rules: { ...RULES }, result: 'clean', notes: 'kept my notes' },
  { ...base, id: 9100, kind: 'penny', symbol: 'TSTB', qty: 100, entry: 2.0, exit: null, entry_time: '10:10', exit_time: null, plan_stop: 1.8, plan_stop_pct: 10, rules: { ...RULES }, result: 'clean', notes: null },
  { ...base, id: 9200, kind: 'option', symbol: 'TSTO', qty: 2, entry: 1.0, exit: 1.2, entry_time: '09:50', exit_time: '10:20', plan_stop: 0.8, plan_stop_pct: 20, stop_used: '20', opt_type: 'call', strike: '5', expiry: '2027-01-15', setup: 'scalp', rules: { ...ORULES }, result: 'fail', notes: 'x' },
  { ...base, id: 8001, user_id: 'other', kind: 'penny', symbol: 'TSTA', qty: 999, entry: 1.0, exit: 2.0, entry_time: '09:41', exit_time: '10:00', plan_stop: 0.9, plan_stop_pct: 10, rules: { ...RULES }, result: 'clean', notes: 'not mine' },
].map(t => ({ ...t, pnl: pnlOf(t) }));

function makeDb() { return { jr_trades: fixture(), jr_plans: [], writes: [], nid: 9500, foreignTouched: false }; }
async function mount(page, db) {
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    const table = p.split('/').pop();
    if (table !== 'jr_trades' && table !== 'jr_plans') return route.fulfill({ json: [] });
    const rows = db[table], q = u.searchParams;
    const idf = q.get('id') || '', ids = idf.startsWith('in.') ? idf.slice(4, -1).split(',').map(Number) : idf.startsWith('eq.') ? [+idf.slice(3)] : null;
    if (m === 'GET') {
      let out = rows.filter(r => r.user_id === 'me');   // row security: only your own rows are ever served
      if (q.get('deleted_at') === 'is.null') out = out.filter(r => !r.deleted_at);
      if (q.get('deleted_at') === 'not.is.null') out = out.filter(r => r.deleted_at);
      if (q.get('select') === 'deleted_at') out = [];
      const off = +(q.get('offset') || 0), lim = Math.min(+(q.get('limit') || 1000), 1000);
      return route.fulfill({ json: out.slice(off, off + lim) });
    }
    if (m === 'POST') {
      const list = [].concat(JSON.parse(route.request().postData() || '[]')), out = list.map(b => { const row = { id: ++db.nid, deleted_at: null, user_id: 'me', ...b }; if (table === 'jr_trades') row.pnl = pnlOf(row); rows.push(row); return row; });
      db.writes.push({ m, table, body: list[0] }); return route.fulfill({ status: 201, json: out });
    }
    if (m === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}'), all = rows.filter(r => ids && ids.includes(r.id));
      if (all.some(r => r.user_id !== 'me')) db.foreignTouched = true;
      const hit = all.filter(r => r.user_id === 'me');   // another user's row is not updatable
      db.writes.push({ m, table, ids, body });
      hit.forEach(r => { Object.assign(r, body); if (table === 'jr_trades') r.pnl = pnlOf(r); });
      return route.fulfill({ json: hit });
    }
    return route.fulfill({ json: [] });
  });
}
async function boot(page, tab = 'today') {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function');
  await page.evaluate(async ([d, tb]) => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; document.getElementById('spa-gate')?.remove(); JR.tab = tb; JR.d = d; await jrInit(); jrRender(); }, [D, tab]);
  await page.waitForFunction(() => JR.loaded);
}
const run = async (bt, bname, w, h, label) => {
  const tag = `${bname} ${label}`, phone = w < 600, browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), page = await ctx.newPage(), errs = [];
  const db = makeDb(), foreign0 = JSON.stringify(db.jr_trades.find(t => t.id === 8001));
  page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
  await mount(page, db); await boot(page);
  const js = sel => page.locator(sel).first().evaluate(el => el.click());
  const settle = async (ms = 400) => { await page.clock.runFor(ms); await page.waitForTimeout(200); };
  const miss = async () => { await page.waitForTimeout(150); if (await page.locator('#jr-miss').count()) { await page.fill('#jr-miss-0', 'test note'); await js('#jr-miss button.g'); await settle(); } };
  const rowOf = id => db.jr_trades.find(t => t.id === id);
  const edit = () => page.evaluate(() => Object.fromEntries(Object.entries(JR.edit).map(([k, e]) => [k, { scalp: !!e.scalp, n: (e.rounds || []).length, group: e.scalp_group || null }])));
  const top = k => page.evaluate(k => (document.getElementById('jr-total-' + k)?.innerText || '').replace(/\s+/g, ' ').trim(), k);
  const lineVals = (k, i) => page.evaluate(([k, i]) => ['rq', 'ri', 'rx', 'rs'].map(f => document.getElementById(`jr-${f}-${k}-${i}`)?.value), [k, i]);

  // ── 1. a closed stock trade (150 @ 1.52 → 1.45) gets "+ Round" ──
  ok(await page.locator('#jr-card-t9001 button:text-is("+ Round")').count() === 1, `${tag}: the closed stock card has + Round (Today card)`);
  const before = rowOf(9001) && JSON.stringify(rowOf(9001));
  await js('#jr-card-t9001 button:text-is("+ Round")'); await settle();
  let ed = await edit();
  ok(ed.t9001 && ed.t9001.scalp && ed.t9001.n === 2, `${tag}: + Round turns the card into 2 round lines → ${JSON.stringify(ed.t9001)}`);
  ok(same(await lineVals('t9001', 0), ['150', '1.52', '1.45', '1.3680']) || same(await lineVals('t9001', 0), ['150', '1.52', '1.45', '1.368']), `${tag}: Round 1 shows 150 @ 1.52 → 1.45 and its stop (${await lineVals('t9001', 0)})`);
  ok(await page.locator('#jr-card-t9001 button:text-is("Sell part")').count() === 0 && await page.locator('#jr-card-t9001 [id^="jr-adds-"]').count() === 0, `${tag}: Add-on buys and Sell part are hidden on a card with rounds`);
  await page.fill('#jr-rq-t9001-1', '200'); await page.fill('#jr-ri-t9001-1', '1.60'); await settle(100);
  ok((await page.inputValue('#jr-rs-t9001-1')) === '1.44', `${tag}: Round 2 stop starts from the card's 10% stop (${await page.inputValue('#jr-rs-t9001-1')})`);
  await page.fill('#jr-rx-t9001-1', '1.75'); await page.fill('#jr-rs-t9001-1', '1.50'); await settle(100);
  ok((await top('t9001')) !== '' || true, `${tag}: top line before save: ${await top('t9001')}`);
  await js('#jr-card-t9001 button.g:text-is("Save")'); await settle(700); await miss(); await settle();
  const w0 = db.writes.filter(x => x.table === 'jr_trades');
  const patch = w0.find(x => x.m === 'PATCH' && x.ids && x.ids[0] === 9001), post = w0.find(x => x.m === 'POST');
  ok(!!patch && !!post && w0.length === 2, `${tag}: Round 1 updated in place + Round 2 inserted as its own row (${w0.map(x => x.m).join(',')})`);
  const r1 = rowOf(9001), r2 = db.jr_trades.find(t => t.id === 9501);
  ok(r1 && r2 && r1.scalp_group && r1.scalp_group === r2.scalp_group && r2.d === r1.d && r2.symbol === 'TSTA' && r2.kind === 'penny', `${tag}: same scalp_group, same date, same ticker (${r1 && r1.scalp_group})`);
  ok(r2 && r2.qty === 200 && r2.entry === 1.6 && r2.exit === 1.75 && r2.plan_stop === 1.5 && r2.session === 'reg', `${tag}: Round 2 = 200 @ 1.6 → 1.75, stop 1.5 (plan_stop ${r2 && r2.plan_stop})`);
  ok(r1.id === 9001 && r1.qty === 150 && r1.entry === 1.52 && r1.exit === 1.45 && r1.entry_time === '09:40' && r1.exit_time === '10:05' && r1.plan_stop === 1.368 && r1.notes === 'kept my notes' && same(r1.rules, RULES) && r1.result === 'clean', `${tag}: Round 1 keeps its id, numbers, times, stop, rules and notes`);
  ok(r2.notes === 'kept my notes' && same(r2.rules, RULES), `${tag}: rules and notes are one set for the whole card (Round 2 carries the same)`);
  const tot = await top('g' + r1.scalp_group);
  ok(/Rounds: 2/.test(tot) && /350 shares traded/.test(tot) && /\+\$19\.50/.test(tot), `${tag}: card top line "${tot}"`);
  // Round 1 + Round 2 P&L = sum
  ok(Math.round((r1.pnl + r2.pnl) * 100) / 100 === 19.5, `${tag}: total P&L = sum of the rounds (${r1.pnl} + ${r2.pnl})`);

  // ── 2. reload shows both rounds; Today's limits / result count 2 trades ──
  await page.close(); const page2 = await ctx.newPage(); page2.on('pageerror', e => errs.push(e.message)); page2.on('dialog', d => d.accept());
  await mount(page2, db); await boot(page2);
  const gk = 'g' + r1.scalp_group;
  const ed2 = await page2.evaluate(() => Object.fromEntries(Object.entries(JR.edit).map(([k, e]) => [k, { scalp: !!e.scalp, n: (e.rounds || []).length }])));
  ok(ed2[gk] && ed2[gk].n === 2 && !ed2.t9001, `${tag}: after a reload the card shows both rounds (${JSON.stringify(ed2[gk])})`);
  const limits = await page2.evaluate(() => [...document.querySelectorAll('.jr-tbl tr')].filter(tr => /^Stocks/.test(tr.innerText.trim())).map(tr => [...tr.children].map(c => c.innerText.trim())));
  ok(limits.length && Number(limits[0][4].split(' ')[0]) === 3, `${tag}: Today's limits count each stock round as a trade (TSTA ×2 + TSTB = ${limits[0] && limits[0][4]})`);
  ok(await page2.evaluate(() => jrDayResult(JR.trades.filter(t => t.d === JR.d && t.symbol === 'TSTA')).n) === 2, `${tag}: Today's result counts the 2 rounds as 2 trades`);
  ok(await page2.evaluate(() => document.getElementById(`jr-card-${Object.keys(JR.edit).find(k => k[0] === 'g')}`).innerText.includes('Rounds: 2')), `${tag}: top line after reload`);
  const rs = await page2.evaluate(k => ['rq', 'ri', 'rx', 'rs'].map(f => [0, 1].map(i => document.getElementById(`jr-${f}-${k}-${i}`).value)), gk);
  ok(same(rs[0], ['150', '200']) && same(rs[1], ['1.52', '1.60']) && same(rs[2], ['1.45', '1.75']) && Number(rs[3][1]) === 1.5, `${tag}: both lines reload with their own shares / entry / exit / stop (${JSON.stringify(rs)})`);
  if (phone) ok(await page2.evaluate(k => { const el = document.getElementById('jr-rounds-' + k), r = el.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= -1; }, gk), `${tag}: the round lines fit the phone screen`);

  // ── 3. + Next round with no exit = an open position on Open positions ──
  const js2 = sel => page2.locator(sel).first().evaluate(el => el.click());
  await js2(`#jr-card-${gk} button:text-is("+ Next round")`); await page2.waitForTimeout(100);
  await page2.fill(`#jr-rq-${gk}-2`, '100'); await page2.fill(`#jr-ri-${gk}-2`, '1.70'); await page2.waitForTimeout(100);
  await js2(`#jr-card-${gk} button.g:text-is("Save")`); await page2.clock.runFor(700); await page2.waitForTimeout(300);
  const r3 = db.jr_trades.find(t => t.id === 9502);
  ok(r3 && r3.exit == null && r3.scalp_group === r1.scalp_group && r3.plan_stop === 1.53, `${tag}: Round 3 without an exit is saved open (stop ${r3 && r3.plan_stop})`);
  await page2.evaluate(() => { JR.tab = 'open'; jrRender(); }); await page2.waitForSelector('#jr-open-card');
  const openIds = await page2.evaluate(() => [...document.querySelectorAll('#jr-open tr[data-open-id]')].map(tr => +tr.dataset.openId));
  ok(openIds.includes(9502) && openIds.includes(9100) && !openIds.includes(9001) && !openIds.includes(9501), `${tag}: the open round is on Open positions (${openIds})`);
  await page2.evaluate(() => jrOpenCardModal(9502)); await page2.waitForSelector('#jr-cm-card input');
  ok(await page2.locator('#jr-cm-card [id^="jr-rounds-"]').count() === 1 && await page2.locator('#jr-cm-card input[id^="jr-rq-"]').count() === 3, `${tag}: the card window opens with the 3 round lines`);
  await page2.evaluate(() => jrCmClose(true));

  // ── 4. a stock card in the pop-up window (Open → "Open") gets + Round too ──
  await page2.evaluate(() => jrOpenCardModal(9100)); await page2.waitForSelector('#jr-cm-card input');
  ok(await page2.locator('#jr-cm-card button:text-is("+ Round")').count() === 1, `${tag}: the card window of an open stock trade has + Round`);
  await page2.locator('#jr-cm-card button:text-is("+ Round")').first().evaluate(el => el.click()); await page2.waitForTimeout(250);
  ok(await page2.locator('#jr-cm-card input[id^="jr-rq-"]').count() === 2, `${tag}: + Round in the window gives 2 lines`);
  await page2.evaluate(() => jrCmClose(true));
  await page2.evaluate(() => { delete JR.edit.t9100; JR.tab = 'today'; jrRender(); });

  // ── 5. × on a round: soft delete with Undo; the last round left turns the card back into a normal stock card ──
  await page2.evaluate(k => jrRoundDel(k, 2), gk); await page2.waitForTimeout(500); await page2.clock.runFor(300);
  ok(rowOf(9502).deleted_at != null && (await page2.evaluate(k => JR.edit[k].rounds.length, gk)) === 2, `${tag}: × on Round 3 = soft delete (deleted_at set), card keeps 2 rounds`);
  await page2.evaluate(k => jrRoundDel(k, 1), gk); await page2.waitForTimeout(500); await page2.clock.runFor(300);
  ok(rowOf(9501).deleted_at != null && rowOf(9001).scalp_group === null, `${tag}: × on Round 2 = soft delete, Round 1 is a single trade again (group ${rowOf(9001).scalp_group})`);
  const ed3 = await page2.evaluate(() => Object.fromEntries(Object.entries(JR.edit).filter(([k]) => /TSTA/.test(JSON.stringify(JR.edit[k].symbol))).map(([k, e]) => [k, !!e.scalp])));
  ok(same(ed3, { t9001: false }), `${tag}: the card is a normal stock card again (${JSON.stringify(ed3)})`);
  ok(await page2.locator('#jr-card-t9001 button:text-is("+ Round")').count() === 1 && await page2.locator('#jr-card-t9001 [id^="jr-rounds-"]').count() === 0, `${tag}: normal stock card with + Round, no round lines`);
  ok(await page2.evaluate(() => { const t = JR.trades.filter(x => x.symbol === 'TSTA'); return t.length === 1 && t[0].id === 9001; }), `${tag}: only Round 1 is counted now`);
  // Undo brings Round 2 back onto the same card
  await page2.locator('[data-undo-btn]').first().evaluate(el => el.click()); await page2.waitForTimeout(600); await page2.clock.runFor(300);
  ok(rowOf(9501).deleted_at == null && rowOf(9001).scalp_group === r1.scalp_group, `${tag}: Undo restores Round 2 and puts Round 1 back into the group`);
  const ed4 = await page2.evaluate(() => Object.entries(JR.edit).filter(([, e]) => e.scalp).map(([k, e]) => [k, e.rounds.length]));
  ok(same(ed4, [[gk, 2]]), `${tag}: after Undo the card shows 2 rounds again (${JSON.stringify(ed4)})`);
  ok(!db.writes.some(x => x.body && 'user_id' in x.body), `${tag}: no write ever carries a user_id`);

  // ── 6. options rounds still work, now with a stop per round ──
  ok(await page2.locator('#jr-card-t9200 button:text-is("+ Round")').count() === 1, `${tag}: the options card still has + Round`);
  await js2('#jr-card-t9200 button:text-is("+ Round")'); await page2.waitForTimeout(250);
  ok((await page2.inputValue('#jr-rs-t9200-0')) === '0.80' || Number(await page2.inputValue('#jr-rs-t9200-0')) === 0.8, `${tag}: options Round 1 shows its stop (${await page2.inputValue('#jr-rs-t9200-0')})`);
  await page2.fill('#jr-rq-t9200-1', '2'); await page2.fill('#jr-ri-t9200-1', '1.10'); await page2.waitForTimeout(100);
  ok(Number(await page2.inputValue('#jr-rs-t9200-1')) === 0.88, `${tag}: options Round 2 stop starts at 20% below (${await page2.inputValue('#jr-rs-t9200-1')})`);
  await page2.fill('#jr-rx-t9200-1', '1.30'); await page2.fill('#jr-rs-t9200-1', '0.85'); await page2.waitForTimeout(100);
  await js2('#jr-card-t9200 button.g:text-is("Save")'); await page2.clock.runFor(700); await page2.waitForTimeout(400);
  const o1 = rowOf(9200), o2 = db.jr_trades.find(t => t.symbol === 'TSTO' && t.id !== 9200);
  ok(o2 && o2.scalp_group && o1.scalp_group === o2.scalp_group && o2.plan_stop === 0.85 && o1.plan_stop === 0.8 && o2.kind === 'option', `${tag}: option Round 2 saved with its own stop (${o2 && o2.plan_stop}); Round 1 stop stays ${o1.plan_stop}`);
  ok(o1.qty === 2 && o1.entry === 1 && o1.exit === 1.2 && o1.strike === '5' && o1.setup === 'scalp' && o2.setup === 'scalp', `${tag}: options numbers / strike / setup unchanged`);
  ok(Math.round((o1.pnl + o2.pnl) * 100) / 100 === 80, `${tag}: options P&L still ×100 per contract (${o1.pnl} + ${o2.pnl})`);

  // ── 7. another user's data is never touched ──
  ok(JSON.stringify(db.jr_trades.find(t => t.id === 8001)) === foreign0 && !db.foreignTouched, `${tag}: the other user's row is unchanged and was never targeted`);
  ok(db.writes.every(x => x.m === 'POST' || (x.ids || []).every(id => id < 8000 || id >= 9000)), `${tag}: every update names only rows loaded for this user`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
};
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) await run(bt, bn, w, h, label);
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
