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
  ok(await page.evaluate(() => [...document.querySelectorAll('#jr-calc .jr-seg button.on')].map(b => b.textContent).join() === 'Stocks,$'), `${n}: Stocks and $ are the selected switches`);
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
  await setRisk('$'); r = await read(); ok(r.big === '26 shares', `${n}: switching % to $ keeps the number 5 and recalculates: $5 risk -> 26 shares (${r.big})`);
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
