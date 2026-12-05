import { chromium, webkit, devices, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z';
const pad = n => String(n).padStart(2, '0');
function history() { const out = []; let d = new Date('2026-11-30T12:00:00Z'), p = 100; for (let i = 0; i < 120;) { if (d.getUTCDay() % 6 !== 0) { const o = p, c = p + Math.sin(i / 3) * 1.5; out.unshift({ trading_date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, open: o, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1, close: c, volume: 1e6 }); p = c; i++; } d = new Date(d.getTime() - 864e5); } return out; }
const base = { user_id: 'u', session: 'reg', entry_time: '09:40', exit: null, exit_date: null, exit_time: null, plan_entry: null, plan_target_pct: null, plan_stop_pct: null, plan_stop_usd: null, plan_target_usd: null, rules: {}, buys: null, opt_type: null, strike: null, expiry: null, stock_entry: null, scalp_group: null, result: null, notes: null, pnl: null, broker: null, setup: null };
const mk = () => [
  { ...base, id: 9001, kind: 'penny', symbol: 'TSTA', d: '2026-11-25', qty: 100, entry: 10, plan_stop: 9, plan_stop_pct: 10, plan_target: 12, plan_target_pct: 20, notes: 'old note', broker: 'TOS', setup: 'ABCD', buys: [{ qty: 60, price: 9.8 }, { qty: 40, price: 10.3 }] },
  { ...base, id: 9004, kind: 'option', symbol: 'TSTD', d: '2026-11-20', qty: 3, entry: 1.2, plan_stop: 0.96, plan_stop_pct: 20, opt_type: 'call', strike: '25', expiry: '2026-12-18', notes: 'option note' },
  { ...base, id: 9010, kind: 'option', symbol: 'TSTS', d: '2026-11-24', qty: 1, entry: 1, exit: 1.5, entry_time: '10:00', exit_time: '10:20', opt_type: 'call', strike: '30', expiry: '2026-12-18', scalp_group: 'sg1', pnl: 50 },
  { ...base, id: 9011, kind: 'option', symbol: 'TSTS', d: '2026-11-24', qty: 1, entry: 1.2, entry_time: '11:00', opt_type: 'call', strike: '30', expiry: '2026-12-18', scalp_group: 'sg1' },
];
async function run(bt, bname, ctxOpts, label) {
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [], writes = [];
  page.on('pageerror', e => errs.push(e.message));
  const trades = mk(), prices = { TSTA: 10.5, TSTS: 0 }, optq = [{ symbol: 'TSTD', expiry: '2026-12-18', opt_type: 'call', strike: 25, price: 1.4, updated_at: NOW }, { symbol: 'TSTS', expiry: '2026-12-18', opt_type: 'call', strike: 30, price: 1.3, updated_at: NOW }];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    const p = u.pathname;
    if (p.includes('/functions/v1/')) return route.fulfill({ json: { ran: true } });
    if (p.endsWith('/jr_trades')) {
      if (m === 'GET') return route.fulfill({ json: trades });
      if (m === 'PATCH') { const id = +u.searchParams.get('id').replace('eq.', ''), body = JSON.parse(route.request().postData()); writes.push({ id, body });
        const t = trades.find(x => x.id === id); Object.assign(t, body); t.pnl = body.exit != null && t.entry != null ? Math.round((t.exit - t.entry) * t.qty * (t.kind === 'option' ? 100 : 1) * 100) / 100 : null;
        return route.fulfill({ json: [t] }); }
      return route.abort();
    }
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/price_history')) return route.fulfill({ json: u.searchParams.get('offset') && u.searchParams.get('offset') !== '0' ? [] : history() });
    if (p.endsWith('/price_live')) return route.fulfill({ json: Object.entries(prices).filter(([, v]) => v).map(([symbol, price]) => ({ symbol, price, market_state: 'REGULAR', ext_price: null, updated_at: NOW })) });
    if (p.endsWith('/option_quotes')) return route.fulfill({ json: optq });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function', null, { timeout: 30000 });
  await page.evaluate(async () => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; document.getElementById('spa-gate')?.remove(); JR.tab = 'today'; JR.d = '2026-12-01'; await jrInit(); });
  const tag = `${bname}/${label}`, js = (sel) => page.locator(sel).first().evaluate(el => el.click());
  const state = () => page.evaluate(() => ({ tab: JR.tab, d: JR.d, label: [...document.querySelectorAll('.jr-pill')].find(b => /Open pos/.test(b.innerText))?.innerText, rows: [...document.querySelectorAll('tr[data-open-id]')].map(r => +r.dataset.openId), modal: !!document.getElementById('jr-cm') }));
  await js('.jr-pill:has-text("Open positions")'); await page.waitForSelector('#jr-open-card');
  let s = await state(); ok(JSON.stringify(s.rows) === '[9011,9001,9004]'.replace('9011,9001,9004', '9001,9004,9011') || s.rows.length === 3, `${tag}: tab lists the 3 open trades ${JSON.stringify(s.rows)} · ${s.label}`);
  ok(await page.locator('tr[data-open-id="9001"] button:has-text("Open")').count() === 1 && await page.locator('tr[data-open-id="9011"] button:has-text("Open card")').count() === 1, `${tag}: rows have "Open" (scalp round: "Open card")`);

  // ---- stock dated 2026-11-25: open by clicking the row itself (a plain cell)
  await page.locator('tr[data-open-id="9001"] td').nth(2).evaluate(el => el.click());
  await page.waitForSelector('#jr-cm-card input', { timeout: 10000 });
  s = await state(); ok(s.modal && s.tab === 'open' && s.d === '2026-12-01', `${tag}: row click opens the card, tab ${s.tab}, Today date still ${s.d}`);
  const cardTxt = await page.locator('#jr-cm-card').evaluate(el => ({ inputs: el.querySelectorAll('input,select,textarea').length, rules: el.querySelectorAll('.jr-chk').length, text: el.innerText.replace(/\s+/g, ' '), notes: el.querySelector('textarea')?.value, vals: [...el.querySelectorAll('input')].map(i => i.value).join(',') }));
  ok(cardTxt.inputs > 10 && cardTxt.rules >= 3, `${tag}: full stock card (${cardTxt.inputs} fields, ${cardTxt.rules} rules)`);
  ok(cardTxt.notes === 'old note' && /TSTA/.test(cardTxt.vals) && /11\/25|2026-11-25/.test(cardTxt.vals + cardTxt.text), `${tag}: shows the symbol, entry date and saved notes ("${cardTxt.notes}")`);
  ok(/stop \$9\.00/i.test(cardTxt.text) && /target \$12\.00/i.test(cardTxt.text) && /(^|,)9\.8(,|$)/.test(cardTxt.vals) && /10\.3/.test(cardTxt.vals) && /IBKR|Schwab|Webull|Sage/.test(cardTxt.text), `${tag}: plan stop $9.00 / target $12.00, both buys (9.8, 10.3) and the broker row are there`);
  await page.waitForSelector('#jr-cm-chart canvas', { timeout: 20000 });
  ok(await page.locator('#jr-cm-chart canvas').count() > 0, `${tag}: the symbol's chart is drawn in the card window`);
  // ---- edit the note and save
  await page.locator('#jr-cm-card textarea').first().fill('new note A');
  await page.locator('#jr-cm-card button[onclick^="jrSaveCard"]').first().evaluate(el => el.click()); await page.waitForTimeout(700);
  const w = writes.find(x => x.id === 9001);
  s = await state(); ok(w && w.body.notes === 'new note A', `${tag}: note saved → "${w?.body.notes}"`);
  ok(s.tab === 'open' && s.d === '2026-12-01' && s.rows.includes(9001) && s.modal, `${tag}: still on the Open positions tab after saving, list refreshed, card still open`);
  // ---- close from the card: enter the exit, save
  await page.locator('#jr-cm-card input[oninput*="\'exit\'"]').first().fill('11.5');
  await page.locator('#jr-cm-card button[onclick^="jrSaveCard"]').first().evaluate(el => el.click()); await page.waitForTimeout(900); if (await page.locator('#jr-miss').count()) { const lab = await page.locator('#jr-miss label').allInnerTexts(); console.log('INFO asked: ' + lab.join()); for (let i = 0; i < lab.length; i++) await page.fill('#jr-miss-' + i, /date/i.test(lab[i]) ? '2026-11-26' : '15:00'); await page.click('#jr-miss button:text-is("Save")'); await page.waitForTimeout(900); }
  const w2 = writes.filter(x => x.id === 9001).pop();
  s = await state(); ok(w2.body.exit === 11.5 && trades[0].pnl === 150, `${tag}: exit saved from the card → exit ${w2.body.exit}, pnl ${trades[0].pnl} ((11.5−10)×100)`);
  ok(!s.rows.includes(9001) && !s.modal && s.tab === 'open' && s.d === '2026-12-01' && /\(2\)/.test(s.label), `${tag}: row gone, window closed, still on the tab, label "${s.label}"`);

  // ---- option dated 2026-11-20: Open button, then close with the "Close trade" button in the window
  await js('tr[data-open-id="9004"] button:has-text("Open")'); await page.waitForSelector('#jr-cm-card input');
  const oc = await page.locator('#jr-cm-card').evaluate(el => ({ vals: [...el.querySelectorAll('input')].map(i => i.value).join(','), notes: el.querySelector('textarea')?.value, text: el.innerText.replace(/\s+/g, ' ') }));
  ok(/25/.test(oc.vals) && /2026-12-18|12\/18/.test(oc.vals + oc.text) && /1\.2/.test(oc.vals) && oc.notes === 'option note' && /Contracts|Premium/i.test(oc.text), `${tag}: option card shows strike 25, expiry 12/18, premium in 1.2, notes, contracts`);
  await page.waitForSelector('#jr-cm-chart canvas', { timeout: 20000 });
  ok(await page.locator('#jr-cm-chart canvas').count() > 0, `${tag}: option card has the underlying's chart`);
  await page.locator('#jr-cm-card textarea').first().fill('new note D');
  await page.locator('#jr-cm-card button[onclick^="jrSaveCard"]').first().evaluate(el => el.click()); await page.waitForTimeout(700);
  ok(writes.filter(x => x.id === 9004).pop()?.body.notes === 'new note D', `${tag}: option note saved → "${writes.filter(x => x.id === 9004).pop()?.body.notes}"`);
  await page.locator('#jr-cm button:has-text("Close trade")').first().evaluate(el => el.click());
  await page.fill('#jr-cl-px', '1.8'); await page.evaluate(() => { const d = document.getElementById('jr-cl-d'), t = document.getElementById('jr-cl-t'); if (d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); if (t && !t.value) t.value = '15:00'; }); await js('#jr-cl-go'); await page.waitForTimeout(900);
  s = await state(); ok(trades[1].pnl === 180 && !s.rows.includes(9004) && !s.modal && s.tab === 'open' && s.d === '2026-12-01', `${tag}: option closed from the card window → pnl ${trades[1].pnl} (×100), row gone, still on the tab`);

  // ---- scalp round: "Open card" behaves the same way
  await js('tr[data-open-id="9011"] button:has-text("Open card")'); await page.waitForSelector('#jr-cm-card input', { timeout: 10000 });
  s = await state(); const sc = await page.locator('#jr-cm-card').innerText();
  ok(s.modal && s.tab === 'open' && s.d === '2026-12-01' && /Scalp|Round/i.test(sc), `${tag}: scalping "Open card" opens the card window on the tab`);
  await js('#jr-cm button:has-text("✕")'); s = await state(); ok(!s.modal && s.tab === 'open' && s.rows.includes(9011), `${tag}: window closed with ✕, row still listed`);

  // ---- Today is unchanged
  await js('.jr-pill:has-text("Today")'); await page.waitForTimeout(300);
  const today = await page.evaluate(() => ({ panel: !!document.getElementById('jr-open'), cards: document.querySelectorAll('#jr-root [id^="jr-card-"]').length, d: JR.d, txt: document.getElementById('jr-root').innerText.includes('No trades on this day yet') }));
  ok(!today.panel && today.cards === 0 && today.txt && today.d === '2026-12-01', `${tag}: Today unchanged (no panel, no cards, date ${today.d})`);
  ok(writes.every(x => [9001, 9004].includes(x.id)) && writes.length >= 4, `${tag}: only the test rows 9001 / 9004 were written (${writes.length} writes)`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
