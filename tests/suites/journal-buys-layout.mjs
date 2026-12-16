import { chromium, webkit, devices, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z';
const base = { user_id: 'u', session: 'reg', entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: null, plan_stop_usd: null, plan_target_usd: null, rules: {}, buys: null, opt_type: null, strike: null, expiry: null, stock_entry: null, scalp_group: null, result: null, notes: null, pnl: null, broker: null, setup: null, sells: null };
const MEDS = [{ qty: 200, price: 1.63 }, { qty: 50, price: 1.52 }, { qty: 100, price: 1.3 }];
const mk = () => [
  { ...base, id: 1700, kind: 'penny', symbol: 'TSTM', d: '2026-11-25', qty: 350, entry: 1.52, buys: MEDS, plan_stop: 1.2312, plan_stop_pct: 19, plan_target_pct: 30, plan_target: 1.976 },
  { ...base, id: 1720, kind: 'penny', symbol: 'TSTN', d: '2026-11-24', qty: 100, entry: 2.0, plan_stop: 1.6, plan_stop_pct: 20 },
  { ...base, id: 1750, kind: 'penny', symbol: 'TSTS', d: '2026-11-25', qty: 350, entry: 1.52, buys: MEDS, plan_stop_pct: 19, plan_stop: 1.2312, sells: [{ qty: 100, price: 1.8, date: '2026-12-01', time: '09:45' }] },
  { ...base, id: 1760, kind: 'penny', symbol: 'TSTA', d: '2026-12-01', qty: 100, entry: 1.0, buys: [{ qty: 60, price: 0.9 }, { qty: 40, price: 1.15 }], plan_stop: 0.8, plan_stop_pct: 20 },
  { ...base, id: 1770, kind: 'option', symbol: 'TSTO', d: '2026-11-20', qty: 4, entry: 0.75, buys: [{ qty: 3, price: 0.7 }, { qty: 1, price: 0.9 }], opt_type: 'call', strike: '5', expiry: '2027-01-15', plan_stop: 0.6, plan_stop_pct: 20 },
];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function run(bt, bname, ctxOpts, label) {
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [], writes = [];
  const tag = `${bname}/${label}`;
  page.on('pageerror', e => errs.push(e.message));
  // STEP 282: waits follow the app, not the clock — count fetches in the page and wait until they are done (fixed sleeps made this suite flaky under load)
  await page.addInitScript(() => { window.__net = 0; window.__netN = 0; const f = window.fetch; window.fetch = function (...a) { window.__net++; window.__netN++; return f.apply(this, a).finally(() => { window.__net--; }); }; });
  const idle = async ms => { await page.waitForTimeout(ms);   // at least ms, then until no request is running AND none has started for 400 ms
    for (let r = 0; r < 40; r++) { const a = await page.evaluate(() => window.__netN || 0);
      for (let i = 0; i < 200 && (await page.evaluate(() => window.__net || 0)); i++) await page.waitForTimeout(50);
      await page.waitForTimeout(400);
      if ((await page.evaluate(() => window.__netN || 0)) === a && !(await page.evaluate(() => window.__net || 0))) break; } };
  const trades = mk(), prices = { TSTM: 1.75, TSTN: 2.2, TSTS: 1.75, TSTA: 1.1 }, optq = [{ symbol: 'TSTO', expiry: '2027-01-15', opt_type: 'call', strike: 5, price: 0.9, updated_at: NOW }];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    const p = u.pathname;
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/jr_trades')) {
      if (m === 'GET') return route.fulfill({ json: trades });
      if (m === 'PATCH') { const id = +u.searchParams.get('id').replace('eq.', ''), body = JSON.parse(route.request().postData()); writes.push({ id, body }); const t = trades.find(x => x.id === id); Object.assign(t, body); return route.fulfill({ json: [t] }); }
      return route.abort();
    }
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/price_live')) return route.fulfill({ json: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, market_state: 'REGULAR', updated_at: NOW })) });
    if (p.endsWith('/option_quotes')) return route.fulfill({ json: optq });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function');
  await page.evaluate(async () => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; document.getElementById('spa-gate')?.remove(); JR.tab = 'open'; JR.d = '2026-12-01'; await jrInit(); });
  const js = sel => page.locator(sel).first().evaluate(el => el.click());
  const val = sel => page.locator(sel).first().inputValue();
  const ro = sel => page.locator(sel).first().evaluate(el => el.readOnly);
  const txt = sel => page.locator(sel).first().innerText().then(s => s.replace(/\s+/g, ' ').trim());
  const typeInto = async (sel, text) => { await page.locator(sel).first().evaluate(el => { el.focus(); el.select(); }); if (text === '') await page.keyboard.press('Backspace'); else await page.keyboard.type(text, { delay: 70 }); };
  const cells = id => page.evaluate(i => { const tr = document.querySelector(`tr[data-open-id="${i}"]`); return tr ? [...tr.children].map(c => c.innerText.replace(/\s+/g, ' ').trim()) : null; }, id);
  const missSave = async () => { await idle(150); if (await page.locator('#jr-miss').count()) { await page.fill('#jr-miss-0', 'lots test'); await js('#jr-miss button.g'); await idle(400); } };
  await page.waitForSelector('#jr-open-card');

  // ---- Open positions rows use the total and the average
  // the live price arrives a moment after the table: wait for it instead of guessing a delay
  await page.waitForFunction(() => { const tr = document.querySelector('tr[data-open-id="1700"]'); return tr && tr.children[5] && /\$/.test(tr.children[5].innerText); }, null, { timeout: 20000 });
  let c = await cells(1700);
  ok(c[2] === '350' && c[3] === '$1.52' && c[5] === '+$80.50', `${tag}: row total ${c[2]} @ ${c[3]}, P&L ${c[5]} ((1.75 − 1.52) × 350)`);
  c = await cells(1750);
  ok(c[2] === '250 open of 350' && c[7] === '+$28.00' && c[8] === '+$57.50', `${tag}: row with a sale uses the average: "${c[2]}", realized ${c[7]} ((1.80 − 1.52) × 100), open ${c[8]} ((1.75 − 1.52) × 250)`);

  // ---- window: MEDS-like trade
  await page.locator('tr[data-open-id="1700"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-f-t1700-qty');
  ok(await val('#jr-f-t1700-qty') === '350' && await val('#jr-f-t1700-entry') === '1.52', `${tag}: SHARES ${await val('#jr-f-t1700-qty')} / ENTRY ${await val('#jr-f-t1700-entry')} (total and average, not the first buy 200 / 1.63)`);
  ok(await ro('#jr-f-t1700-qty') && await ro('#jr-f-t1700-entry'), `${tag}: both fields are read-only`);
  ok(await txt('#jr-fn-t1700-qty') === 'total of 3 buys' && await txt('#jr-fn-t1700-entry') === 'average of 3 buys', `${tag}: notes "${await txt('#jr-fn-t1700-qty')}" / "${await txt('#jr-fn-t1700-entry')}"`);
  const lots = await page.locator('#jr-adds-t1700 input').evaluateAll(els => els.map(e => e.value));
  ok(lots.slice(0, 6).join('|') === '200|1.63|50|1.52|100|1.3', `${tag}: BUYS: Buy 1 editable (200 / 1.63), then the add-on lines → ${lots.slice(0, 6).join(' | ')}`);
  ok(await page.locator('#jr-adds-t1700 button[onclick^="jrCardBuy1Del"]').count() === 1, `${tag}: Buy 1 has its × button (other lots exist)`);
  // change Buy 1 to 250, keystroke by keystroke
  await typeInto('#jr-adds-t1700 input:nth-of-type(1)', '250');
  ok(await val('#jr-f-t1700-qty') === '400' && await val('#jr-f-t1700-entry') === '1.5338', `${tag}: Buy 1 → 250: SHARES ${await val('#jr-f-t1700-qty')}, ENTRY ${await val('#jr-f-t1700-entry')} at once (no blur)`);
  ok(await txt('#jr-total-t1700') === 'Total: 400 shares @ $1.5338 avg', `${tag}: top line "${await txt('#jr-total-t1700')}"`);
  // stop / size check / P&L use the totals
  const card = await txt('#jr-cm-card');
  ok(/stop \$1\.24/i.test(card) && /SIZE CHECK[^✓✗]*400/.test(card), `${tag}: stop on the average ($1.5338 × 0.81 = $1.24) and size check on 400 shares → "${card.match(/stop \$[\d.]+/i)?.[0]}", "${card.match(/SIZE CHECK[^✓✗]*[✓✗]/)?.[0]}"`);
  await typeInto('#jr-cm-card input[oninput*="\'exit\'"]', '1.7');
  ok(/\+\$66\.48/.test(await txt('#jr-pnl-t1700')), `${tag}: P&L on the card ${await txt('#jr-pnl-t1700')} ((1.70 − 1.5338) × 400)`);
  await typeInto('#jr-cm-card input[oninput*="\'exit\'"]', '');
  // save
  await page.locator('#jr-cm-card textarea').first().fill('buy 1 changed');
  await js('#jr-cm-card button[onclick^="jrSaveCard"]'); await idle(700); await missSave();
  const w = writes.find(x => x.id === 1700);
  ok(w && w.body.qty === 400 && w.body.entry === 1.5338 && w.body.buys.length === 3 && w.body.buys[0].qty === 250 && w.body.buys[0].price === 1.63 && w.body.buys[1].qty === 50 && w.body.buys[2].price === 1.3, `${tag}: saved qty ${w?.body.qty}, entry ${w?.body.entry}, buys ${JSON.stringify(w?.body.buys)}`);
  ok(await val('#jr-f-t1700-qty') === '400' && await ro('#jr-f-t1700-qty'), `${tag}: window still open, SHARES 400 read-only after Save`);
  // remove Buy 1 → the next lot takes its place; then back to a single lot
  await js('#jr-adds-t1700 button[onclick^="jrCardBuy1Del"]');
  ok(await val('#jr-f-t1700-qty') === '150' && await val('#jr-f-t1700-entry') === '1.3733' && (await page.locator('#jr-adds-t1700 input').evaluateAll(e => e.slice(0, 2).map(x => x.value))).join('|') === '50|1.52', `${tag}: Buy 1 removed → Buy 1 is now 50 @ 1.52, SHARES ${await val('#jr-f-t1700-qty')}, ENTRY ${await val('#jr-f-t1700-entry')}`);
  await js('#jr-adds-t1700 button[onclick^="jrCardAddDel"]');
  ok(!(await ro('#jr-f-t1700-qty')) && !(await ro('#jr-f-t1700-entry')) && await val('#jr-f-t1700-qty') === '50' && await val('#jr-f-t1700-entry') === '1.52' && await txt('#jr-fn-t1700-qty') === '', `${tag}: one lot left → SHARES / ENTRY editable again (50 / 1.52), note gone`);
  await page.evaluate(() => { JR.edit.t1700._dirty = false; }); await js('#jr-cm button[onclick="jrCmClose(false)"]'); await idle(150);

  // ---- single-buy trade: SHARES / ENTRY directly editable; the box follows when a second lot is added
  await page.locator('tr[data-open-id="1720"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-f-t1720-qty');
  ok(!(await ro('#jr-f-t1720-qty')) && !(await ro('#jr-f-t1720-entry')), `${tag}: single buy → SHARES / ENTRY editable`);
  await typeInto('#jr-f-t1720-qty', '120');
  ok(await txt('#jr-total-t1720') === 'Total: 120 shares @ $2.00 avg', `${tag}: typing SHARES 120 directly → "${await txt('#jr-total-t1720')}"`);
  const ad = n => page.locator('#jr-adds-t1720 input').nth(n);
  await ad(0).evaluate(el => el.focus()); await page.keyboard.type('80', { delay: 60 }); await ad(1).evaluate(el => el.focus()); await page.keyboard.type('3', { delay: 60 }); await page.keyboard.press('Tab'); await page.clock.runFor(30); await idle(200);
  ok(await ro('#jr-f-t1720-qty') && await val('#jr-f-t1720-qty') === '200' && await val('#jr-f-t1720-entry') === '2.40' && await txt('#jr-fn-t1720-qty') === 'total of 2 buys', `${tag}: second lot added → SHARES ${await val('#jr-f-t1720-qty')} / ENTRY ${await val('#jr-f-t1720-entry')} read-only, "${await txt('#jr-fn-t1720-qty')}"`);
  await page.evaluate(() => { JR.edit.t1720._dirty = false; }); await js('#jr-cm button[onclick="jrCmClose(false)"]'); await idle(150);

  // ---- option in contracts
  await page.locator('tr[data-open-id="1770"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-f-t1770-qty');
  ok(await val('#jr-f-t1770-qty') === '4' && await val('#jr-f-t1770-entry') === '0.75' && await ro('#jr-f-t1770-qty') && await txt('#jr-total-t1770') === 'Total: 4 contracts @ $0.75 avg', `${tag}: option SHARES→contracts ${await val('#jr-f-t1770-qty')} / premium ${await val('#jr-f-t1770-entry')} (3 @ 0.70 + 1 @ 0.90), read-only`);
  await js('#jr-cm button[onclick="jrCmClose(false)"]'); await idle(150);

  // ---- partial sales use the total and the average
  await page.locator('tr[data-open-id="1750"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-sells-t1750');
  const sl = await txt('#jr-sells-t1750');
  ok(/−100 @ \$1\.80 · Dec 1 9:45 · \+\$28\.00/.test(sl) && /Open: 250 of 350 shares/.test(sl) && await val('#jr-f-t1750-qty') === '350', `${tag}: sale P&L on the average (+$28.00), "Open: 250 of 350" → "${sl.slice(0, 140)}"`);
  await js('#jr-cm button[onclick="jrCmClose(false)"]'); await idle(150);

  // ---- Today: expanded and the one-line card
  await page.evaluate(() => { JR.tab = 'today'; JR.d = '2026-12-01'; jrRender(); });
  ok(await page.locator('#jr-f-t1760-qty').count() === 1 && await val('#jr-f-t1760-qty') === '100' && await ro('#jr-f-t1760-qty') && await val('#jr-f-t1760-entry') === '1.0' || await val('#jr-f-t1760-entry') === '1.00', `${tag}: Today one-line card: shares ${await val('#jr-f-t1760-qty')} (total, read-only), entry ${await val('#jr-f-t1760-entry')} (average), note "${await txt('#jr-fn-t1760-qty')}"`);
  await page.evaluate(() => jrCardToggle('t1760')); await page.waitForSelector('#jr-adds-t1760');
  const l2 = await page.locator('#jr-adds-t1760 input').evaluateAll(els => els.map(e => e.value));
  ok(await val('#jr-f-t1760-qty') === '100' && await ro('#jr-f-t1760-qty') && l2.slice(0, 4).join('|') === '60|0.9|40|1.15', `${tag}: Today expanded: SHARES 100 read-only; BUYS ${l2.slice(0, 4).join(' | ')}`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
