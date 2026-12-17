// Journal position-size calculator: the maths (exact, no floating-point slips), the screen, and that it saves nothing. Made-up numbers only.
// Chromium + WebKit, at 390 px (iPhone) and 1440 px (desktop).
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

async function run(bt, name, phone) {
  const browser = await bt.launch(); const ctx = await browser.newContext(phone ? { ...devices['iPhone 13'], defaultBrowserType: undefined } : { viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
  page.setDefaultTimeout(8000); const errs = [], writes = []; page.on('pageerror', e => { if (!/Load failed|Failed to fetch|NetworkError|supabase\.co/.test(e.message)) errs.push(e.message); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.startsWith('localhost') || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (u.pathname.includes('/functions/v1/')) return route.fulfill({ json: {} });   // the page's own reads (charts) are not saves
    if (m !== 'GET' && !u.pathname.includes('/rpc/')) { writes.push(m + ' ' + u.pathname); return route.abort(); }
    return route.fulfill({ json: [] });
  });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof jrCalcOpen === 'function', null, { timeout: 30000 });
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; await jrInit(); jrRender(); });
  await page.waitForSelector('#jr-calc-btn');
  const n = `${name} ${phone ? '390px' : '1440px'}`;
  const sel = id => page.locator('#' + id);
  const read = () => page.evaluate(() => { const t = id => (document.getElementById(id) || {}).textContent || ''; return { big: t('jc-big').trim(), cost: t('jc-cost'), stop: t('jc-stoppx'), loss: t('jc-loss'), limit: t('jc-limit'), why: t('jc-why'), res: document.getElementById('jc-res').textContent.trim() }; });
  const fill = async (id, v) => { await sel(id).fill(v); };
  const setRisk = async t => { await page.locator(`#jr-calc .jc-row:has(#jc-risk) .jr-seg button`, { hasText: t === '%' ? /^%$/ : /^\$$/ }).click(); };
  const setMode = async m => { await page.locator('#jr-calc .jr-seg button', { hasText: m }).first().click(); };
  const state = () => page.evaluate(() => ({ money: document.getElementById('jc-money').value, risk: document.getElementById('jc-risk').value, price: document.getElementById('jc-price').value, stop: document.getElementById('jc-stop').value, label: document.querySelector('label[for=jc-price]').textContent }));

  // ---- the button ----
  const geo = await page.evaluate(() => { const c = document.getElementById('jr-calc-btn').getBoundingClientRect(), d = document.getElementById('jr-deleted-btn').getBoundingClientRect(); return { cw: c.width, ch: c.height, dh: d.height, dr: d.right, cl: c.left, sameRow: Math.abs((c.top + c.height / 2) - (d.top + d.height / 2)) < 30, right: c.right }; });
  ok(Math.abs(geo.cw - geo.ch) < 1 && geo.ch > geo.dh && geo.ch < geo.dh * 4 && geo.right <= (phone ? 390 : 1440), `${n}: a square button, a little bigger than "Recently deleted", fully on screen`);
  ok(geo.cl >= geo.dr - 1 || !geo.sameRow, `${n}: it sits next to "Recently deleted"`);
  // ---- open, defaults, close ----
  await page.click('#jr-calc-btn'); await page.waitForSelector('#jr-calc');
  let s = await state();
  ok(s.money === '1000' && s.risk === '50' && s.price === '' && s.stop === '15' && /Share price/.test(s.label), `${n}: starts as Stocks: money 1000, risk $50, price empty, stop 15`);
  ok(await page.evaluate(() => [...document.querySelectorAll('#jr-calc .jr-seg button.on')].map(b => b.textContent).join() === 'Stocks,$,%,%'), `${n}: Stocks, Risk $, Stop % and Target % are the selected switches`);
  ok((await read()).res === '', `${n}: with no price there is no number and no error`);
  const box = await page.evaluate(() => { const r = document.querySelector('#jr-calc .jr-card').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
  ok(box, `${n}: the calculator fits on the screen`);

  // ---- the four examples from the brief ----
  await fill('jc-price', '1.25'); let r = await read();
  ok(r.big === '266 shares' && r.cost === '$332.50' && r.loss === '$49.88' && r.limit === 'Risk' && r.stop === '$1.0625', `${n}: Stocks, risk $50 -> 266 shares, cost $332.50, loss $49.88, limited by risk (${r.big} ${r.cost} ${r.loss} ${r.limit})`);
  await setRisk('%'); await fill('jc-risk', '20'); r = await read();
  ok(r.big === '800 shares' && r.cost === '$1,000' && r.loss === '$150' && r.limit === 'Money', `${n}: Stocks, risk 20% -> 800 shares, cost $1,000, loss $150, limited by money (${r.big} ${r.cost} ${r.loss} ${r.limit})`);
  await setMode('Options'); s = await state();
  ok(s.stop === '100' && s.price === '' && /Premium/.test(s.label), `${n}: Options: stop 100, premium empty and labelled Premium`);
  await fill('jc-price', '1.25'); r = await read();
  ok(r.big === '1 contract' && r.cost === '$125' && r.loss === '$125' && r.limit === 'Risk', `${n}: Options, risk 20% -> 1 contract, cost $125, loss $125 (${r.big} ${r.cost} ${r.loss})`);
  await setRisk('$'); await fill('jc-risk', '50'); r = await read();
  ok(r.big === '0 contracts' && /one contract risks \$125|One contract risks \$125/.test(r.why) && !r.cost, `${n}: Options, risk $50 -> 0 contracts, and it says one contract risks $125 (${r.why})`);

  // ---- each input on its own ----
  await setMode('Stocks'); await setRisk('$'); await fill('jc-risk', '50'); await fill('jc-money', '1000'); await fill('jc-price', '1.25'); await fill('jc-stop', '15');
  ok((await read()).big === '266 shares', `${n}: back to the base case: 266 shares`);
  await fill('jc-money', '500'); r = await read(); ok(r.big === '266 shares' || r.big === '400 shares', `${n}: money alone: 500 -> ${r.big}`);
  ok(r.big === '266 shares', `${n}: money 500 still lets risk decide (266)`);
  await fill('jc-money', '300'); r = await read(); ok(r.big === '240 shares' && r.limit === 'Money', `${n}: money alone: 300 -> 240 shares, limited by money (${r.big})`);
  await fill('jc-money', '1000'); await fill('jc-risk', '100'); r = await read(); ok(r.big === '533 shares', `${n}: risk alone: $100 -> 533 shares (${r.big})`);
  await fill('jc-risk', '50'); await fill('jc-price', '2.5'); r = await read(); ok(r.big === '133 shares' && r.cost === '$332.50', `${n}: price alone: 2.50 -> 133 shares (${r.big} ${r.cost})`);
  await fill('jc-price', '1.25'); await fill('jc-stop', '10'); r = await read(); ok(r.big === '400 shares' && r.loss === '$50', `${n}: stop alone: 10% -> 400 shares, loss $50 (${r.big} ${r.loss})`);
  await fill('jc-stop', '15'); await setRisk('%'); await fill('jc-risk', '5'); r = await read(); ok(r.big === '266 shares', `${n}: risk as %: 5% of $1000 = $50 -> 266 shares (${r.big})`);
  await setRisk('$'); r = await read(); ok(r.big === '266 shares', `${n}: switching % to $ converts it: 5% of $1,000 becomes 50, the same 266 shares (${r.big})`);
  await fill('jc-risk', '0.1'); r = await read(); ok(r.big === '0 shares' && /One share risks \$0\.19 at the stop, more than your \$0\.10 risk/.test(r.why), `${n}: $0.10 risk -> 0 shares, with the reason (${r.why})`);
  await fill('jc-risk', '50');
  await fill('jc-price', '1500'); r = await read(); ok(r.big === '0 shares' && /costs \$1,500, more than the \$1,000/.test(r.why), `${n}: a price above the money -> 0 shares and says why (${r.why})`);
  await fill('jc-price', '1.25');
  // exactness: a case where floating point goes wrong (0.1 + 0.2 style): 0.3 / 0.1 must be 3
  await fill('jc-money', '0.3'); await fill('jc-price', '0.1'); await fill('jc-risk', '1000'); r = await read(); ok(r.big === '3 shares', `${n}: 0.3 / 0.1 = exactly 3 shares, no rounding slip (${r.big})`);
  await fill('jc-money', '1000'); await fill('jc-risk', '50'); await fill('jc-price', '1.25');

  // ---- empty / zero / negative / junk: nothing shown, no error ----
  for (const [id, v] of [['jc-money', ''], ['jc-money', '0'], ['jc-money', '-5'], ['jc-risk', ''], ['jc-risk', '0'], ['jc-risk', '-1'], ['jc-price', ''], ['jc-price', '0'], ['jc-price', '-2'], ['jc-price', 'abc'], ['jc-stop', ''], ['jc-stop', '0'], ['jc-stop', '-15'], ['jc-stop', '150']]) {
    const keep = (await state())[{ 'jc-money': 'money', 'jc-risk': 'risk', 'jc-price': 'price', 'jc-stop': 'stop' }[id]];
    await fill(id, v); const x = await read(); const errText = await page.evaluate(() => /error|invalid|NaN|undefined|Infinity/i.test(document.getElementById('jr-calc').textContent));
    ok(x.res === '' && !errText, `${n}: ${id} = "${v}" -> no number and no error`); await fill(id, keep);
  }
  ok((await read()).big === '266 shares', `${n}: restored: 266 shares`);

  // ---- live update on every keystroke, no button ----
  await sel('jc-price').fill(''); await sel('jc-price').pressSequentially('4', { delay: 20 }); r = await read(); const afterFour = r.big;
  await sel('jc-price').pressSequentially('.', { delay: 20 }); await sel('jc-price').pressSequentially('5', { delay: 20 }); r = await read();
  ok(afterFour === '83 shares' && r.big === '74 shares', `${n}: typing 4 -> 83 shares, then 4.5 -> 74 shares, with no Calculate button (${afterFour} / ${r.big})`);
  ok(!(await page.evaluate(() => /calculate/i.test([...document.querySelectorAll('#jr-calc button')].map(b => b.textContent).join(' ')))), `${n}: there is no Calculate button`);
  ok(await page.evaluate(() => document.activeElement && document.activeElement.id === 'jc-price'), `${n}: typing keeps the cursor in the box`);


  // ================= STEP: Stop and Profit target in % or $, target lines in the result =================
  const rowSel = id => `#jr-calc .jc-row:has(#${id})`;
  const setT = async (id, t) => { await page.locator(`${rowSel(id)} .jr-seg button`, { hasText: t === '%' ? /^%$/ : /^\$$/ }).click(); };
  const val = id => sel(id).inputValue();
  const full = () => page.evaluate(() => { const t = id => (document.getElementById(id) || {}).textContent || ''; return { big: t('jc-big').trim(), cost: t('jc-cost'), stop: t('jc-stoppx'), loss: t('jc-loss'), tpx: t('jc-targetpx'), profit: t('jc-profit'), limit: t('jc-limit'), res: (document.getElementById('jc-res') || {}).textContent || '', hasT: !!document.getElementById('jc-targetpx') }; });
  const sign = id => page.evaluate(i => [...document.querySelector(`#jr-calc .jc-row:has(#${i}) .jc-fld`).querySelectorAll('.jc-sg')].map(x => x.textContent).join(''), id);
  const typeOf = id => page.evaluate(i => document.querySelector(`#jr-calc .jc-row:has(#${i}) .jr-seg button.on`).textContent, id);
  await page.keyboard.press('Escape'); await page.click('#jr-calc-btn'); await page.waitForSelector('#jr-calc');
  ok(await val('jc-target') === '20' && await typeOf('jc-target') === '%' && await typeOf('jc-stop') === '%' && await typeOf('jc-risk') === '$', `${n}: Profit target starts at 20 %, Stop at 15 %, Risk at $`);
  ok(await page.evaluate(() => { const l = [...document.querySelectorAll('#jr-calc .jc-row')].map(r => (r.querySelector('label') || {}).textContent); const i = l.findIndex(x => /^Stop/.test(x || '')); return /Profit target \(above entry\)/.test(l[i + 1] || ''); }), `${n}: "Profit target (above entry)" is directly under Stop`);
  // the sign is inside or next to every number
  ok(await sign('jc-money') === '$' && await sign('jc-price') === '$' && await sign('jc-risk') === '$' && await sign('jc-stop') === '%' && await sign('jc-target') === '%', `${n}: signs: money $, price $, risk $ (selected), stop %, target %`);
  await setMode('Options'); ok(/Premium/.test(await page.locator('label[for=jc-price]').textContent()) && await sign('jc-price') === '$', `${n}: Options: Premium shows $`); await setMode('Stocks');
  // example 1: money 1000, risk 10 %, price 1, stop 10 %, target 20 %
  await setRisk('%'); await fill('jc-risk', '10'); await fill('jc-price', '1'); await fill('jc-stop', '10'); await fill('jc-target', '20');
  ok(await sign('jc-risk') === '%', `${n}: Risk % shows %`);
  let f = await full();
  ok(f.big === '1,000 shares' && f.stop === '$0.90' && f.loss === '$100' && f.tpx === '$1.20' && f.profit === '$200' && f.cost === '$1,000', `${n}: money 1000, risk 10%, price 1, stop 10%, target 20% -> 1,000 shares, stop $0.90, loss $100, target $1.20, profit $200 (${JSON.stringify(f)})`);
  const base1 = JSON.stringify(f);
  // the same trade with stop $0.10 and target $0.20: switching converts the numbers
  await setT('jc-stop', '$'); await setT('jc-target', '$');
  ok(await val('jc-stop') === '0.1' && await val('jc-target') === '0.2' && await sign('jc-stop') === '$' && await sign('jc-target') === '$', `${n}: switching Stop and Target to $ turns 10% / 20% of a $1 stock into 0.1 / 0.2 (${await val('jc-stop')} / ${await val('jc-target')})`);
  ok(JSON.stringify(await full()) === base1, `${n}: stop $0.10 and target $0.20 give the identical result`);
  await fill('jc-stop', '0.1'); await fill('jc-target', '0.2'); ok(JSON.stringify(await full()) === base1, `${n}: typed by hand: the same`);
  await setRisk('$'); ok(await val('jc-risk') === '100', `${n}: Risk 10% of $1,000 becomes $100 (${await val('jc-risk')})`); ok(JSON.stringify(await full()) === base1, `${n}: Risk $100: the same`);
  // example 3: risk $50, price 1.25, stop $0.25, target $0.50
  await fill('jc-risk', '50'); await fill('jc-price', '1.25'); await fill('jc-stop', '0.25'); await fill('jc-target', '0.5'); f = await full();
  ok(f.big === '200 shares' && f.cost === '$250' && f.stop === '$1' || f.stop === '$1.00', `${n}: risk $50, price 1.25, stop $0.25 -> 200 shares, cost $250, stop $1.00`);
  ok(f.big === '200 shares' && f.cost === '$250' && f.stop === '$1.00' && f.loss === '$50' && f.tpx === '$1.75' && f.profit === '$100', `${n}: ...loss $50, target $1.75, profit $100 (${JSON.stringify(f)})`);
  // the target never changes the number of shares
  const q0 = f.big; await fill('jc-target', '5'); const q1 = (await full()).big; await fill('jc-target', '0.5'); ok(q0 === q1, `${n}: the target does not change the share count (${q0} / ${q1})`);
  // Stocks and Options keep their own stop and target; options profit counts 100 shares per contract
  await setMode('Options'); ok(await val('jc-stop') === '100' && await typeOf('jc-stop') === '%' && await val('jc-target') === '20' && await typeOf('jc-target') === '%', `${n}: Options start with their own stop (100 %) and target (20 %), not the Stocks ones`);
  await setRisk('%'); await fill('jc-risk', '20'); await fill('jc-price', '1.25'); await fill('jc-stop', '100'); await fill('jc-target', '50'); f = await full();
  ok(f.big === '1 contract' && f.cost === '$125' && f.loss === '$125' && f.tpx === '$1.875' && f.profit === '$62.50', `${n}: Options: money 1000, risk 20%, premium 1.25, stop 100%, target 50% -> 1 contract, cost $125, loss $125, target $1.875, profit $62.50 (${JSON.stringify(f)})`);
  await setT('jc-target', '$'); ok(await val('jc-target') === '0.625', `${n}: Options: 50% of a $1.25 premium = $0.625 (${await val('jc-target')})`); f = await full(); ok(f.tpx === '$1.875' && f.profit === '$62.50', `${n}: Options target in $: the same result`);
  await setT('jc-stop', '$'); ok(await val('jc-stop') === '1.25', `${n}: Options: stop 100% = $1.25`); f = await full(); ok(f.big === '1 contract' && f.loss === '$125' && f.stop === '$0.00', `${n}: Options stop $1.25 = the whole premium: same loss (${f.stop} ${f.loss})`);
  await setMode('Stocks'); await setRisk('$'); await fill('jc-risk', '50'); ok(await val('jc-stop') === '0.25' && await typeOf('jc-stop') === '$' && await val('jc-target') === '0.5' && await typeOf('jc-target') === '$', `${n}: back in Stocks: its stop $0.25 and target $0.50 are still there`);
  ok(JSON.stringify((await full()).big) === JSON.stringify('200 shares'), `${n}: ...and the same 200 shares`);
  // % <-> $ on every line and back: same number, same result
  await setRisk('%'); await fill('jc-risk', '5'); await setT('jc-stop', '%'); await setT('jc-target', '%'); await fill('jc-stop', '20'); await fill('jc-target', '40'); await fill('jc-price', '1.25'); await fill('jc-money', '1000');
  const rt0 = JSON.stringify(await full()), txt0 = [await val('jc-risk'), await val('jc-stop'), await val('jc-target')].join('|');
  for (const id of ['jc-risk', 'jc-stop', 'jc-target']) {
    await setT(id, '$'); const mid = JSON.stringify(await full()); await setT(id, '%');
    ok(mid === rt0 && JSON.stringify(await full()) === rt0, `${n}: ${id}: % -> $ -> %: the result stays the same`);
  }
  ok([await val('jc-risk'), await val('jc-stop'), await val('jc-target')].join('|') === txt0, `${n}: all three back to % : the numbers are what was typed (${txt0})`);
  await setT('jc-risk', '$'); await setT('jc-stop', '$'); await setT('jc-target', '$'); const allD = JSON.stringify(await full()); await setT('jc-risk', '%'); await setT('jc-stop', '%'); await setT('jc-target', '%');
  ok(allD === rt0 && JSON.stringify(await full()) === rt0 && [await val('jc-risk'), await val('jc-stop'), await val('jc-target')].join('|') === txt0, `${n}: every line to $ and back together: same result (${allD === rt0})`);
  // a number that does not divide evenly (50 of 300 = 16.666...%) still comes back exactly
  await fill('jc-money', '300'); await setT('jc-risk', '$'); await fill('jc-risk', '50');  // money changed since the last switch: it converts, it does not restore
   await setT('jc-risk', '%'); const pc = await val('jc-risk'); const mid2 = JSON.stringify(await full()); await setT('jc-risk', '$');
  ok(/^16\.6666/.test(pc) && await val('jc-risk') === '50', `${n}: $50 of $300 = ${pc} % and back to exactly 50`); await fill('jc-money', '1000');
  // no price yet: Stop and Target cannot convert, they are cleared; Risk without money too
  await fill('jc-price', ''); await fill('jc-stop', '10'); await fill('jc-target', '20'); await setT('jc-stop', '$'); await setT('jc-target', '$');
  ok(await val('jc-stop') === '' && await val('jc-target') === '' && await typeOf('jc-stop') === '$', `${n}: no price: switching Stop and Target to $ clears them (they cannot convert)`);
  await fill('jc-stop', '0.1'); await fill('jc-target', '0.2'); await setT('jc-stop', '%'); await setT('jc-target', '%'); ok(await val('jc-stop') === '' && await val('jc-target') === '', `${n}: ...and the same going back to %`);
  await fill('jc-stop', '10'); await fill('jc-target', '20'); await fill('jc-money', ''); await setT('jc-risk', '%'); await fill('jc-risk', '5'); await setT('jc-risk', '$'); ok(await val('jc-risk') === '', `${n}: no money: Risk cannot convert either, it is cleared`); await fill('jc-money', '1000');
  // an empty box just changes the sign
  await fill('jc-target', ''); await setT('jc-target', '$'); ok(await val('jc-target') === '' && await sign('jc-target') === '$', `${n}: an empty Target just changes its sign`);
  await setT('jc-target', '%'); await fill('jc-target', '20'); await setT('jc-stop', '%');
  // empty / invalid target: only the two target lines go
  await fill('jc-price', '1.25'); await fill('jc-risk', '5'); await setT('jc-risk', '%'); await fill('jc-stop', '15'); f = await full(); ok(f.hasT && f.big !== '', `${n}: base: target lines are shown (${f.tpx} ${f.profit})`);
  const shares0 = f.big;
  for (const bad of ['', 'abc', '0', '-5', '1e3']) { await fill('jc-target', bad); f = await full(); ok(!f.hasT && !f.tpx && !f.profit && f.big === shares0 && f.cost && f.stop && f.loss && !/NaN|undefined|error/i.test(f.res), `${n}: target "${bad}": only the two target lines are hidden, the share count and the rest stay (${f.big})`); }
  await fill('jc-target', '20');
  // a $ stop larger than the price: no result; equal to the price is the whole price
  await setT('jc-stop', '$'); await fill('jc-stop', '1.26'); ok((await full()).res === '', `${n}: a $ stop larger than the price (1.26 > 1.25): no result`);
  await fill('jc-stop', '1.25'); f = await full(); ok(f.big !== '' && f.stop === '$0.00', `${n}: a $ stop equal to the price is allowed (stop price $0.00)`);
  await fill('jc-stop', '0'); ok((await full()).res === '', `${n}: $ stop 0: no result`); await fill('jc-stop', '0.25');
  // exactness: dollars and shares with no floating-point slip (0.1 + 0.2)
  await fill('jc-price', '0.3'); await fill('jc-stop', '0.1'); await setT('jc-target', '$'); await fill('jc-target', '0.2'); await setT('jc-risk', '$'); await fill('jc-risk', '1000'); await fill('jc-money', '30'); f = await full();
  ok(f.big === '100 shares' && f.tpx === '$0.50' && f.profit === '$20' && f.stop === '$0.20', `${n}: price 0.3, stop 0.1, target 0.2 -> 100 shares, stop $0.20, target $0.50, profit $20 exactly (${JSON.stringify(f)})`);
  await fill('jc-money', '1000');
  // everything fits
  const fit = await page.evaluate(() => { const c = document.querySelector('#jr-calc .jr-card'), r = c.getBoundingClientRect(), bad = [];
    for (const e of c.querySelectorAll('.jc-row, .jc-fld, .jc-in, .jr-seg, .jr-seg button, .jc-line, label')) { const b = e.getBoundingClientRect(); if (b.width && (b.left < r.left - 1 || b.right > r.right + 1 || b.right > innerWidth + 1)) bad.push((e.id || e.className || e.tagName) + ' ' + Math.round(b.left) + '..' + Math.round(b.right)); }
    const inputs = [...c.querySelectorAll('.jc-in')].map(i => Math.round(i.getBoundingClientRect().width)); return { bad, scrollOk: c.scrollWidth <= c.clientWidth + 1, inRight: r.right <= innerWidth + 1, inputs }; });
  ok(!fit.bad.length && fit.scrollOk && fit.inRight && fit.inputs.every(w => w >= 40), `${n}: every line fits the card and the screen, boxes wide enough (${fit.bad.join(', ')} ${fit.inputs.join('/')})`);
  const tall = await page.evaluate(() => { const r = document.querySelector('#jr-calc .jr-card').getBoundingClientRect(); return r.top >= 0 && (r.bottom <= innerHeight + 1 || getComputedStyle(document.querySelector('#jr-calc .jr-card')).overflowY === 'auto'); }); ok(tall, `${n}: the card fits the height (or scrolls)`);

  // ---- it saves nothing, it closes ----
  const before = await page.evaluate(() => JSON.stringify({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
  await page.keyboard.press('Escape'); ok(await page.evaluate(() => !document.getElementById('jr-calc')), `${n}: Esc closes it`);
  await page.click('#jr-calc-btn'); s = await state(); ok(s.price === '' && s.money === '1000' && s.stop === '15', `${n}: opening it again starts fresh (nothing remembered)`);
  await page.click('#jr-calc .jr-btn.sm'); ok(await page.evaluate(() => !document.getElementById('jr-calc')), `${n}: the ✕ closes it`);
  await page.click('#jr-calc-btn'); await page.mouse.click(3, 3); ok(await page.evaluate(() => !document.getElementById('jr-calc')), `${n}: a click outside closes it`);
  const after = await page.evaluate(() => JSON.stringify({ ls: Object.keys(localStorage).sort(), ss: Object.keys(sessionStorage).sort() }));
  ok(before === after && !writes.length, `${n}: nothing was saved (no storage keys, no database writes) ${writes.join(',')}`);
  ok(!errs.length, `${n}: no page errors ${errs.join(' | ')}`);
  await browser.close();
}
for (const [bt, nm] of [[chromium, 'chromium'], [webkit, 'webkit']]) { await run(bt, nm, true); await run(bt, nm, false); }
srv.close(); process.exit(fails ? 1 : 0);
