import { chromium, webkit, devices, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z';
const base = { user_id: 'u', session: 'reg', entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: null, plan_stop_usd: null, plan_target_usd: null, rules: {}, buys: null, opt_type: null, strike: null, expiry: null, stock_entry: null, scalp_group: null, result: null, notes: null, pnl: null, broker: null, setup: null, sells: null };
const mk = () => [
  { ...base, id: 1700, kind: 'penny', symbol: 'TSTM', d: '2026-11-25', qty: 250, entry: 1.608, buys: [{ qty: 200, price: 1.63 }, { qty: 50, price: 1.52 }], plan_stop: 1.3, plan_stop_pct: 19,
    sells: [{ qty: 100, price: 1.8, date: '2026-12-01', time: '09:45' }, { qty: 100, price: 1.7, date: '2026-12-01', time: '10:30' }] },
  { ...base, id: 1710, kind: 'option', symbol: 'TSTO', d: '2026-11-20', qty: 4, entry: 0.71, opt_type: 'call', strike: '5', expiry: '2027-01-15', plan_stop: 0.5, plan_stop_pct: 30, sells: [{ qty: 1, price: 1.0, date: '2026-12-01', time: '09:50' }] },
  { ...base, id: 1720, kind: 'penny', symbol: 'TSTN', d: '2026-11-24', qty: 100, entry: 2.0, plan_stop: 1.6, plan_stop_pct: 20 },
  { ...base, id: 1740, kind: 'penny', symbol: 'TSTA', d: '2026-12-01', qty: 100, entry: 1.0, buys: [{ qty: 60, price: 0.9 }, { qty: 40, price: 1.15 }], plan_stop: 0.8, plan_stop_pct: 20, sells: [{ qty: 30, price: 1.3, date: '2026-12-01', time: '15:30' }] },
];
async function run(bt, bname, ctxOpts, label) {
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [];
  const tag = `${bname}/${label}`;
  page.on('pageerror', e => errs.push(e.message));
  const trades = mk(), prices = { TSTM: 1.75, TSTN: 2.2, TSTA: 1.1 }, optq = [{ symbol: 'TSTO', expiry: '2027-01-15', opt_type: 'call', strike: 5, price: 0.9, updated_at: NOW }];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    const p = u.pathname;
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/jr_trades')) { if (m === 'GET') return route.fulfill({ json: trades }); return route.abort(); }
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/price_live')) return route.fulfill({ json: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, market_state: 'REGULAR', updated_at: NOW })) });
    if (p.endsWith('/option_quotes')) return route.fulfill({ json: optq });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function');
  await page.evaluate(async () => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; document.getElementById('spa-gate')?.remove(); JR.tab = 'open'; JR.d = '2026-12-01'; await jrInit(); });
  const txt = sel => page.locator(sel).first().innerText().then(s => s.replace(/\s+/g, ' ').trim());
  const top = sel => page.locator(sel).first().evaluate(el => el.getBoundingClientRect().top);
  const cells = id => page.evaluate(i => { const tr = document.querySelector(`tr[data-open-id="${i}"]`); return tr ? [...tr.children].map(c => c.innerText.replace(/\s+/g, ' ').trim()) : null; }, id);
  await page.waitForSelector('#jr-open-card');
  // ---- Open positions rows: total, and "N open of M" once there are sales
  let c = await cells(1700); ok(c[2] === '50 open of 250', `${tag}: row with sales → "${c[2]}"`);
  c = await cells(1720); ok(c[2] === '100', `${tag}: row without sales shows the total → "${c[2]}"`);
  c = await cells(1710); ok(c[2] === '3 open of 4', `${tag}: option row → "${c[2]}"`);
  // ---- stock card in the window: Total on top, Buys, Sales, Open
  await page.locator('tr[data-open-id="1700"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-sells-t1700');
  const tt = await txt('#jr-total-t1700');
  ok(tt === 'Total: 250 shares @ $1.608 avg', `${tag}: top line "${tt}"`);
  ok(await page.locator('#jr-total-t1700').evaluate(el => parseFloat(getComputedStyle(el).fontSize)) >= 16, `${tag}: top line is large`);
  const buys = await txt('#jr-adds-t1700');
  const lotVals = await page.locator('#jr-adds-t1700 input').evaluateAll(els => els.map(e => e.value));
  ok(/BUYS/.test(buys) && /Buy 1/.test(buys) && /\$326/.test(buys) && lotVals.slice(0, 4).join('|') === '200|1.63|50|1.52' && /cost \$76/.test(buys), `${tag}: Buys list: Buy 1 (200 @ 1.63, $326) and Add-on 1 (50 @ 1.52, cost $76) each in their own boxes → ${lotVals.slice(0, 4)}`);
  const sales = await txt('#jr-sells-t1700');
  ok(/SALES/.test(sales) && /−100 @ \$1\.80 · Dec 1 9:45 · \+\$19\.20/.test(sales) && /−100 @ \$1\.70 · Dec 1 10:30 · \+\$9\.20/.test(sales), `${tag}: both sales with quantity, date/time, P&L → "${sales.slice(0, 150)}"`);
  ok(/Open: 50 of 250 shares/.test(sales) && /Realized \+\$28\.40/.test(sales) && /Open \+\$7\.10/.test(sales) && /Total \+\$35\.50/.test(sales), `${tag}: bottom line → "${sales.slice(sales.indexOf('Open:')).slice(0, 140)}"`);
  const y = [await top('#jr-total-t1700'), await top('#jr-adds-t1700'), await top('#jr-sells-t1700')];
  ok(y[0] < y[1] && y[1] < y[2], `${tag}: order on the card: Total (${Math.round(y[0])}) → Buys (${Math.round(y[1])}) → Sales (${Math.round(y[2])})`);
  ok(await page.locator('#jr-adds-t1700 input').count() >= 2, `${tag}: add-lot controls are still there (${await page.locator('#jr-adds-t1700 input').count()} boxes)`);
  await page.locator('#jr-cm button[onclick="jrCmClose(false)"]').evaluate(el => el.click()); await page.waitForTimeout(150);
  // ---- option card in contracts
  await page.locator('tr[data-open-id="1710"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-sells-t1710');
  const ot = await txt('#jr-total-t1710'), os = await txt('#jr-sells-t1710');
  ok(ot === 'Total: 4 contracts @ $0.71 avg', `${tag}: option top line "${ot}"`);
  ok(/−1 @ \$1\.00 · Dec 1 9:50 · \+\$29\.00/.test(os) && /Open: 3 of 4 contracts/.test(os) && /Realized \+\$29\.00/.test(os) && /Open \+\$57\.00/.test(os) && /Total \+\$86\.00/.test(os), `${tag}: option sale ×100 and bottom line → "${os.slice(0, 200)}"`);
  await page.locator('#jr-cm button[onclick="jrCmClose(false)"]').evaluate(el => el.click()); await page.waitForTimeout(150);
  // ---- a trade without sales: top line + buys, no sales block
  await page.locator('tr[data-open-id="1720"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-total-t1720');
  ok(await txt('#jr-total-t1720') === 'Total: 100 shares @ $2.00 avg' && await page.locator('#jr-sells-t1720').count() === 0, `${tag}: no sales → "${await txt('#jr-total-t1720')}", no sales block`);
  // the top line follows the add-lot boxes live
  const ad = n => page.locator('#jr-adds-t1720 input').nth(n);
  await ad(0).click(); await page.keyboard.type('100', { delay: 50 }); await ad(1).click(); await page.keyboard.type('3', { delay: 50 }); await page.keyboard.press('Tab'); await page.clock.runFor(30); await page.waitForTimeout(150);
  ok(await txt('#jr-total-t1720') === 'Total: 200 shares @ $2.50 avg', `${tag}: after adding 100 @ 3.00 the top line follows → "${await txt('#jr-total-t1720')}"`);
  await page.evaluate(() => { JR.edit.t1720._dirty = false; }); await page.locator('#jr-cm button[onclick="jrCmClose(false)"]').evaluate(el => el.click()); await page.waitForTimeout(150);
  // ---- Today card
  await page.evaluate(() => { JR.tab = 'today'; JR.d = '2026-12-01'; jrRender(); });
  await page.evaluate(() => jrCardToggle('t1740')); await page.waitForSelector('#jr-sells-t1740');
  const tt2 = await txt('#jr-total-t1740'), s2 = await txt('#jr-sells-t1740'), b2 = await txt('#jr-adds-t1740');
  ok(tt2 === 'Total: 100 shares @ $1.00 avg' || tt2 === 'Total: 100 shares @ $1.02 avg', `${tag}: Today top line "${tt2}"`);
  const l2 = await page.locator('#jr-adds-t1740 input').evaluateAll(els => els.map(e => e.value));
  ok(l2.slice(0, 4).join('|') === '60|0.9|40|1.15' && /−30 @ \$1\.30 · Dec 1 15:30 · \+\$/.test(s2) && /Open: 70 of 100 shares/.test(s2), `${tag}: Today card lists buys then the sale (15:30) and "Open: 70 of 100 shares"`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
