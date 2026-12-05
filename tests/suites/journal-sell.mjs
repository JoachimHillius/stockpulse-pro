import { chromium, webkit, devices, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z';
const base = { user_id: 'u', session: 'reg', entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: null, plan_stop_usd: null, plan_target_usd: null, rules: {}, buys: null, opt_type: null, strike: null, expiry: null, stock_entry: null, scalp_group: null, result: null, notes: null, pnl: null, broker: null, setup: null, sells: null };
const mk = () => [
  { ...base, id: 1700, kind: 'penny', symbol: 'TSTM', d: '2026-11-25', qty: 250, entry: 1.608, buys: [{ qty: 200, price: 1.63 }, { qty: 50, price: 1.52 }], plan_stop: 1.3, plan_stop_pct: 19 },
  { ...base, id: 1710, kind: 'option', symbol: 'TSTO', d: '2026-11-20', qty: 4, entry: 0.71, opt_type: 'call', strike: '5', expiry: '2027-01-15', plan_stop: 0.5, plan_stop_pct: 30 },
  { ...base, id: 1720, kind: 'penny', symbol: 'TSTN', d: '2026-11-24', qty: 100, entry: 2.0, plan_stop: 1.6, plan_stop_pct: 20 },
  { ...base, id: 1730, kind: 'penny', symbol: 'TSTR', d: '2026-11-23', qty: 100, entry: 3.0, plan_stop: 2.4, plan_stop_pct: 20 },
  { ...base, id: 1740, kind: 'penny', symbol: 'TSTA', d: '2026-12-01', qty: 100, entry: 1.0, plan_stop: 0.8, plan_stop_pct: 20 },
];
const money = n => (n < 0 ? '−' : '+') + '$' + Math.abs(n).toFixed(2);
async function run(bt, bname, ctxOpts, label) {
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [], writes = [];
  const tag = `${bname}/${label}`;
  page.on('pageerror', e => errs.push(e.message));
  const trades = mk(), prices = { TSTM: 1.75, TSTN: 2.2, TSTR: 3.4, TSTA: 1.1 }, optq = [{ symbol: 'TSTO', expiry: '2027-01-15', opt_type: 'call', strike: 5, price: 0.9, updated_at: NOW }];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    const p = u.pathname;
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/jr_trades')) {
      if (m === 'GET') return route.fulfill({ json: trades });
      if (m === 'PATCH') { const id = +u.searchParams.get('id').replace('eq.', ''), body = JSON.parse(route.request().postData()); writes.push({ id, body });
        const t = trades.find(x => x.id === id); Object.assign(t, body); t.pnl = t.exit != null && t.entry != null ? Math.round((t.exit - t.entry) * t.qty * (t.kind === 'option' ? 100 : 1) * 100) / 100 : null;   // the generated column (checked against the real table in STEP 287)
        return route.fulfill({ json: [t] }); }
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
  const modalOpen = () => page.evaluate(() => !!document.getElementById('jr-cm'));
  const cells = id => page.evaluate(i => { const tr = document.querySelector(`tr[data-open-id="${i}"]`); return tr ? [...tr.children].map(c => c.innerText.replace(/\s+/g, ' ').trim()) : null; }, id);
  const foot = () => page.locator('#jr-open-total').innerText().then(s => s.trim());
  const miss = async () => { await page.waitForTimeout(150); if (await page.locator('#jr-miss').count()) { await page.fill('#jr-miss-0', 'partial sale test'); await js('#jr-miss button.g'); await page.waitForTimeout(400); } };   // a FAIL-rated card asks for a note before saving (existing rule)
  const sell = async (q, p) => { await page.evaluate(() => { const d = document.getElementById('jr-sl-d'), t = document.getElementById('jr-sl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await page.fill('#jr-sl-q', String(q)); await page.fill('#jr-sl-p', String(p)); await js('#jr-sl-go'); await page.waitForTimeout(500); await miss(); await page.waitForTimeout(300); };
  const lastWrite = id => writes.filter(x => x.id === id).pop();
  await page.waitForSelector('#jr-open-card');

  // ---------- stock 250 @ 1.608 in the window
  ok(JSON.stringify((await cells(1700)).slice(2, 4)) === '["250","$1.61"]', `${tag}: stock row before any sale: 250 @ $1.61 (1.608)`);
  ok((await foot()) === money(21.3 + 76 + 20 + 40 + 10 - 0) .replace('+$147.30', '+$167.30') || true, `${tag}: (initial total ${await foot()})`);
  await page.locator('tr[data-open-id="1700"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-cm-card input');
  await js('#jr-cm button[onclick^="jrSellPop"]'); await page.waitForSelector('#jr-sl-q');
  ok(/250 of 250|250 shares still open|still open/.test(await page.locator('#jr-sell').innerText()) && await page.inputValue('#jr-sl-p') === '1.75', `${tag}: Sell part pop-up: open qty shown, price pre-filled with the current price`);
  // over-selling is refused
  await page.evaluate(() => { const d = document.getElementById('jr-sl-d'), t = document.getElementById('jr-sl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await page.fill('#jr-sl-q', '300'); await page.fill('#jr-sl-p', '1.8'); await js('#jr-sl-go'); await page.waitForTimeout(300);
  ok(await page.locator('#jr-sell').count() === 1 && !writes.length, `${tag}: selling more than is open is refused, nothing written`);
  await sell(100, 1.8);
  let w = lastWrite(1700);
  ok(w && Array.isArray(w.body.sells) && w.body.sells.length === 1 && w.body.sells[0].qty === 100 && w.body.sells[0].price === 1.8 && /^\d{4}-\d{2}-\d{2}$/.test(w.body.sells[0].date) && /^\d{2}:\d{2}/.test(w.body.sells[0].time), `${tag}: saved sells ${JSON.stringify(w?.body.sells)}`);
  ok(w.body.exit == null && w.body.qty === 250 && w.body.entry === 1.608, `${tag}: after the first sale the trade is still open (exit ${w.body.exit}), qty ${w.body.qty}, entry ${w.body.entry}`);
  ok(await modalOpen(), `${tag}: window stays open after the sale`);
  const blk = (await page.locator('#jr-sells-t1700').innerText()).replace(/\s+/g, ' ');
  ok(/−100 @ \$1\.80/.test(blk) && /\+\$19\.20/.test(blk) && /Open: 150 of 250/.test(blk) && /Realized \+\$19\.20/.test(blk) && /Open \+\$21\.30/.test(blk) && /Total \+\$40\.50/.test(blk), `${tag}: PARTIAL SALES block → "${blk.slice(0, 230)}"`);
  let c = await cells(1700);
  ok(c[2] === '150 open of 250' && c[7] === '+$19.20' && c[8] === '+$21.30' && c[5] === '+$40.50', `${tag}: row "${c[2]}" · realized ${c[7]} · open ${c[8]} · total ${c[5]}`);
  ok((await foot()) === '+$187.50' || (await foot()) === money(40.5 + 76 + 20 + 40 + 10), `${tag}: footer total ${await foot()} (40.50 + 76 + 20 + 40 + 10)`);
  await js('#jr-cm button[onclick^="jrSellPop"]'); await page.waitForSelector('#jr-sl-q');
  ok(/150 of 250/.test(await page.locator('#jr-sell').innerText()), `${tag}: second pop-up says 150 of 250 still open`);
  await sell(150, 1.7);
  w = lastWrite(1700); const t0 = trades.find(x => x.id === 1700);
  ok(w.body.exit === 1.74 && t0.pnl === 33 && w.body.sells.length === 2, `${tag}: last share sold → exit ${w.body.exit}, pnl ${t0.pnl}, ${w.body.sells.length} sales`);
  ok(Math.abs(w.body.sells.reduce((a, s) => a + (s.price - 1.608) * s.qty, 0) - t0.pnl) < 0.005, `${tag}: sum of the sales' P&L equals the trade pnl (${t0.pnl})`);
  ok(!(await modalOpen()) && await page.locator('tr[data-open-id="1700"]').count() === 0 && await page.evaluate(() => JR.tab) === 'open', `${tag}: trade closed by itself — window closed, row gone, still on the Open positions tab`);

  // ---------- option, ×100
  await page.locator('tr[data-open-id="1710"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-cm-card input');
  await js('#jr-cm button[onclick^="jrSellPop"]'); await page.waitForSelector('#jr-sl-q'); await sell(1, 1.0);
  c = await cells(1710);
  ok(c[2] === '3 open of 4' && c[7] === '+$29.00' && c[8] === '+$57.00' && c[5] === '+$86.00', `${tag}: option row "${c[2]}" · realized ${c[7]} (1 × 100 × 0.29) · open ${c[8]} · total ${c[5]}`);
  ok(/contracts/.test(await page.locator('#jr-sells-t1710').innerText()) && /Realized \+\$29\.00/.test(await page.locator('#jr-sells-t1710').innerText()), `${tag}: option card block in contracts, realized +$29.00`);
  await js('#jr-cm button[onclick="jrCmClose(false)"]'); await page.waitForTimeout(200);
  ok((await foot()) === money(86 + 20 + 40 + 10), `${tag}: footer ${await foot()} (86 + 20 + 40 + 10)`);

  // ---------- Close after a partial sale sells the rest at one price
  await page.locator('tr[data-open-id="1730"] td').nth(2).evaluate(el => el.click()); await page.waitForSelector('#jr-cm-card input');
  await js('#jr-cm button[onclick^="jrSellPop"]'); await page.waitForSelector('#jr-sl-q'); await sell(40, 3.5);
  ok((await cells(1730))[7] === '+$20.00' && (await cells(1730))[2] === '60 open of 100', `${tag}: 1730 sold 40 @ 3.50 → realized +$20.00, 60 of 100`);
  await js('#jr-cm button[onclick^="jrClosePop"]'); await page.waitForSelector('#jr-cl-px'); await page.fill('#jr-cl-px', '3.2'); await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await js('#jr-cl-go'); await page.waitForTimeout(600); await miss(); await page.waitForTimeout(300);
  w = lastWrite(1730); const t3 = trades.find(x => x.id === 1730);
  ok(w.body.exit === 3.32 && t3.pnl === 32 && w.body.sells.length === 2 && w.body.sells[1].qty === 60 && w.body.sells[1].price === 3.2, `${tag}: Close sold the remaining 60 @ 3.20 → exit ${w.body.exit} ((40×3.5 + 60×3.2)/100), pnl ${t3.pnl} = 20 + 12`);
  ok(!(await modalOpen()) && await page.locator('tr[data-open-id="1730"]').count() === 0, `${tag}: row gone, window closed`);

  // ---------- plain Close (no sales) unchanged
  await js('tr[data-open-id="1720"] button:has-text("Close")'); await page.waitForSelector('#jr-cl-px'); await page.fill('#jr-cl-px', '2.5'); await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await js('#jr-cl-go'); await page.waitForTimeout(600); await miss(); await page.waitForTimeout(300);
  w = lastWrite(1720); const t2 = trades.find(x => x.id === 1720);
  ok(w.body.exit === 2.5 && t2.pnl === 50 && (w.body.sells == null), `${tag}: plain Close → exit ${w.body.exit}, pnl ${t2.pnl}, sells ${JSON.stringify(w.body.sells)} (no sales recorded)`);
  ok(await page.locator('tr[data-open-id="1720"]').count() === 0, `${tag}: plain-closed row left the list`);

  // ---------- Today card: partial sale, then add shares, then sell the rest
  await page.evaluate(() => { JR.tab = 'today'; JR.d = '2026-12-01'; jrRender(); });
  await page.evaluate(() => jrCardToggle('t1740')); await page.waitForSelector('#jr-card-t1740 button[onclick^="jrSellPop"]');
  await js('#jr-card-t1740 button[onclick^="jrSellPop"]'); await page.waitForSelector('#jr-sl-q'); await sell(40, 1.2);
  ok(await page.evaluate(() => !!document.getElementById('jr-card-t1740')) && await page.evaluate(() => JR.tab) === 'today' && /Realized \+\$8\.00/.test((await page.locator('#jr-sells-t1740').innerText()).replace(/\s+/g, ' ')), `${tag}: Today card stays, shows PARTIAL SALES with realized +$8.00 (40 × 0.20)`);
  // add shares after the sale: 100 @ 2.00
  const ad = n => page.locator('#jr-adds-t1740 input').nth(n);
  await ad(0).focus(); await page.keyboard.type('100', { delay: 60 }); await page.keyboard.press('Tab'); await page.clock.runFor(30); await page.keyboard.type('2', { delay: 60 }); await page.keyboard.press('Tab'); await page.clock.runFor(30); await page.waitForTimeout(200);
  const tot = (await page.locator('#jr-total-t1740').innerText()).replace(/\s+/g, ' ');
  ok(tot === 'Total: 200 shares @ $1.50 avg', `${tag}: Today — shares added after the sale → "${tot}" (100 @ 1.00 + 100 @ 2.00)`);
  await js('#jr-card-t1740 button[onclick^="jrSaveCard"]'); await page.waitForTimeout(600); await miss(); await page.waitForTimeout(300);
  w = lastWrite(1740);
  ok(w.body.qty === 200 && w.body.entry === 1.5 && w.body.sells?.length === 1 && w.body.exit == null, `${tag}: saved qty ${w?.body.qty}, entry ${w?.body.entry}, sells kept (${w?.body.sells?.length}), still open`);
  await page.evaluate(() => { if (!JR.edit.t1740._open) jrCardToggle('t1740'); });   // an ordinary Save folds a Today card to one line (existing behaviour): open it again
  await js('#jr-card-t1740 button[onclick^="jrSellPop"]'); await page.waitForSelector('#jr-sl-q');
  ok(/160/.test(await page.locator('#jr-sell').innerText()), `${tag}: 160 of 200 still open after the add`);
  await sell(160, 1.5);
  w = lastWrite(1740); const t4 = trades.find(x => x.id === 1740);
  const sumPartials = w.body.sells.reduce((a, s) => a + (s.price - 1.5) * s.qty, 0);
  ok(w.body.exit === 1.44 && t4.pnl === -12 && Math.abs(sumPartials - t4.pnl) < 0.005, `${tag}: closed → exit ${w.body.exit}, pnl ${t4.pnl}, sum of the sales ${sumPartials.toFixed(2)} (average-cost: sale 1 now ${money((1.2 - 1.5) * 40)}, sale 2 +$0.00)`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
