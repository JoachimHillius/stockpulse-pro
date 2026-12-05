import { chromium, webkit, devices, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z';  // 11:00 ET Tuesday
const base = { user_id: 'u', session: null, entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: null, plan_stop_usd: null, plan_target_usd: null, rules: {}, buys: null, opt_type: null, strike: null, expiry: null, stock_entry: null, scalp_group: null, result: null, notes: null, pnl: null };
const mk = () => [
  { ...base, id: 9001, kind: 'penny', symbol: 'TSTA', d: '2026-11-30', qty: 100, entry: 10, plan_stop: 9, plan_target: 12 },
  { ...base, id: 9002, kind: 'penny', symbol: 'TSTB', d: '2026-11-27', qty: 200, entry: 5, plan_stop: 4, plan_target: 6 },
  { ...base, id: 9003, kind: 'penny', symbol: 'TSTC', d: '2026-11-25', qty: 50, entry: 20, plan_stop: 18, plan_target: 25 },
  { ...base, id: 9004, kind: 'option', symbol: 'TSTD', d: '2026-11-30', qty: 3, entry: 1.2, plan_stop: 0.96, plan_target: null, opt_type: 'call', strike: '25', expiry: '2026-12-10' },
  { ...base, id: 9005, kind: 'option', symbol: 'TSTE', d: '2026-11-20', qty: 2, entry: 2, plan_stop: 1.6, plan_target: null, opt_type: 'put', strike: '40', expiry: '2027-01-29' },
];
async function run(bt, bname, ctxOpts, label) {
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [], writes = [];
  page.on('pageerror', e => errs.push(e.message));
  let trades = mk(), prices = { TSTA: 8.5, TSTB: 6.5, TSTC: 21 }, optPrices = { 'TSTD|2026-12-10|call|25': 1.5, 'TSTE|2027-01-29|put|40': 1.5 }, fnCalls = 0;
  const optRows = () => Object.entries(optPrices).map(([k, price]) => { const [symbol, expiry, opt_type, strike] = k.split('|'); return { symbol, expiry, opt_type, strike, price, updated_at: NOW }; });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    const p = u.pathname;
    if (p.includes('/functions/v1/option-quotes')) { fnCalls++; return route.fulfill({ json: { ran: true } }); }
    if (p.endsWith('/jr_trades')) {
      if (m === 'GET') return route.fulfill({ json: trades });
      if (m === 'PATCH') { const id = +u.searchParams.get('id').replace('eq.', ''), body = JSON.parse(route.request().postData()); writes.push({ id, body });
        const t = trades.find(x => x.id === id); Object.assign(t, body); t.pnl = body.exit != null ? Math.round((t.exit - t.entry) * t.qty * (t.kind === 'option' ? 100 : 1) * 100) / 100 : null;   // what the generated column does (verified against the real table)
        return route.fulfill({ json: [t] }); }
      return route.abort();   // no inserts / deletes in these tests
    }
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/price_live')) return route.fulfill({ json: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, market_state: 'REGULAR', ext_price: null, updated_at: NOW })) });
    if (p.endsWith('/option_quotes')) return route.fulfill({ json: optRows() });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function', null, { timeout: 30000 });
  await page.evaluate(async () => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; document.getElementById('spa-gate')?.remove(); JR.tab = 'today'; JR.d = '2026-12-01'; await jrInit(); });
  const onToday = await page.evaluate(() => ({ panel: !!document.getElementById('jr-open'), label: [...document.querySelectorAll('.jr-pill')].map(b => b.innerText) }));
  ok(!onToday.panel, `${bname}/${label}: Today no longer shows the open-positions panel`);
  ok(onToday.label.includes('Open positions (5)'), `${bname}/${label}: tab label "${onToday.label.find(x => /Open/.test(x))}"`);
  await page.locator('.jr-pill', { hasText: 'Open positions' }).evaluate(el => el.click());
  await page.waitForSelector('#jr-open-card', { timeout: 10000 });
  const tag = `${bname}/${label}`;
  const cells = id => page.evaluate(i => { const tr = document.querySelector(`tr[data-open-id="${i}"]`); if (!tr) return null; const td = [...tr.children].map(c => c.innerText.replace(/\s+/g, ' ').trim()); return { td, bg: getComputedStyle(tr).backgroundColor, nowColor: getComputedStyle(tr.querySelector('.open-now')).color }; }, id);
  const A = await cells(9001), B = await cells(9002), C = await cells(9003), D = await cells(9004), E = await cells(9005);
  ok(A.td[5] === '−$150.00' && A.td[6] === '−15.0%', `${tag}: stock below stop → P&L ${A.td[5]} ${A.td[6]}`);
  ok(/rgba\(255, 80, 80/.test(A.bg), `${tag}: stop hit → red row`);
  ok(B.td[5] === '+$300.00' && /rgba\(34, 197, 94/.test(B.bg), `${tag}: stock above target → +$300.00, green row`);
  ok(C.td[5] === '+$50.00' && C.bg === 'rgba(0, 0, 0, 0)', `${tag}: neutral stock → +$50.00, no tint`);
  ok(D.td[5] === '+$90.00' && D.td[4] === '$1.50', `${tag}: call (1.50−1.20)×3×100 → ${D.td[5]}`);
  ok(/Expires in 9 days/.test(D.td[1]) && /CALL \$25/.test(D.td[1]), `${tag}: expiry note + type "${D.td[1]}"`);
  ok(E.td[5] === '−$100.00' && !/Expires/.test(E.td[1]) && /rgba\(255, 80, 80/.test(E.bg), `${tag}: put below stop → −$100.00, red, no expiry note (60 days)`);
  ok(A.td[9] === '1' && C.td[9] === '6' && E.td[9] === '11', `${tag}: days held ${A.td[9]}/${C.td[7]}/${E.td[9]}`);
  ok(/\(\+?−?[\d.]+%\)/.test(A.td[10]) && /\$9\.00 \(\+5\.9%\)/.test(A.td[10]), `${tag}: stop distance "${A.td[10]}"`);
  const total = await page.locator('#jr-open-total').innerText();
  ok(total.trim() === '+$190.00', `${tag}: total unrealized ${total.trim()} (−150+300+50+90−100)`);
  // prices refresh: stock + option move, 5 / 15 minute timers
  prices.TSTC = 26; optPrices['TSTD|2026-12-10|call|25'] = 2.0;
  await page.clock.runFor(5 * 60e3 + 500); await page.waitForTimeout(500);
  const C2 = await cells(9003); const D2 = await cells(9004);
  ok(C2.td[4] === '$26.00' && /rgba\(34, 197, 94/.test(C2.bg), `${tag}: after 5 min the stock price refreshed → ${C2.td[4]}, now green`);
  ok(fnCalls === 1, `${tag}: option-quotes function not called again at 5 min (calls ${fnCalls}); the 15-min cycle calls it`);
  await page.clock.runFor(10 * 60e3); await page.waitForTimeout(500);
  const D3 = await cells(9004);
  ok(fnCalls >= 2 && D3.td[4] === '$2.00', `${tag}: after 15 min option quote refreshed → ${D3.td[4]} (function calls ${fnCalls})`);
  
  // Close a stock
  await page.locator('tr[data-open-id="9002"] button:has-text("Close")').evaluate(el => el.click());
  ok(await page.locator('#jr-cl-px').inputValue() === '6.5', `${tag}: Close pop-up pre-fills the current price`);
  await page.fill('#jr-cl-px', '6.25'); await page.fill('#jr-cl-t', '10:45');
  await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await page.locator('#jr-cl-go').evaluate(el => el.click()); await page.waitForTimeout(800);
  ok(await page.evaluate(() => JR.tab) === 'open' && await page.evaluate(() => JR.d) === '2026-12-01', `${tag}: still on the Open positions tab, page date unchanged`);
  const w1 = writes.find(x => x.id === 9002);
  ok(w1 && w1.body.exit === 6.25 && w1.body.exit_time === '10:45' && w1.body.exit_date === '2026-12-01', `${tag}: stock saved exit ${w1?.body.exit} ${w1?.body.exit_date} ${w1?.body.exit_time}`);
  ok(await page.locator('tr[data-open-id="9002"]').count() === 0, `${tag}: closed stock left the open list`);
  const sv = await page.evaluate(() => JR.trades.find(t => t.id === 9002)); ok(sv.pnl === 250, `${tag}: stock pnl ${sv.pnl} ((6.25−5)×200)`);
  // Close an option
  await page.locator('tr[data-open-id="9004"] button:has-text("Close")').evaluate(el => el.click());
  await page.fill('#jr-cl-px', '1.8'); await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await page.locator('#jr-cl-go').evaluate(el => el.click()); await page.waitForTimeout(800);
  const so = await page.evaluate(() => JR.trades.find(t => t.id === 9004));
  ok(so.exit === 1.8 && so.pnl === 180, `${tag}: option closed, pnl ${so.pnl} ((1.8−1.2)×3×100)`);
  ok(await page.locator('tr[data-open-id="9004"]').count() === 0, `${tag}: closed option left the open list`);
  const rem = await page.locator('#jr-open-total').innerText(), lbl = await page.evaluate(() => [...document.querySelectorAll('.jr-pill')].find(b => /Open/.test(b.innerText)).innerText);
  ok(rem.trim() === '+$50.00' && lbl === 'Open positions (3)' && await page.evaluate(() => JR.tab) === 'open', `${tag}: after 2 closes total ${rem.trim()} (-150 +300 -100) and label "${lbl}"`);
  ok(writes.length === 2 && writes.every(x => [9002, 9004].includes(x.id)), `${tag}: only the two closed test rows were written (${writes.length} writes)`);
  // phone width: the table scrolls inside its card, the page does not
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const card = await page.evaluate(() => { const c = document.getElementById('jr-open-card'); const r = c.getBoundingClientRect(); return { right: Math.round(r.right), vw: document.documentElement.clientWidth, scrolls: c.querySelector('div').scrollWidth >= c.querySelector('div').clientWidth }; });
  ok(card.right <= card.vw + 1, `${tag}: Open positions card fits the screen (right edge ${card.right} of ${card.vw}); the table scrolls inside it`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 100) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
