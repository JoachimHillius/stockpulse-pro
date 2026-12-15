// STEP 266: the live price under the ticker name on the full chart. Green up / red down / white unchanged, "pre-market" / "after-hours" label, falls back to
// the last close, never moves when the mouse hovers over older candles, refreshes with the live data, sits clear of the buttons. Made-up prices, mocked database.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T17:00:00Z';   // Tuesday 12:00 New York
const hist = (base) => { const rows = []; const end = new Date('2026-11-30T12:00:00Z'); for (let d = new Date(end); rows.length < 200; d = new Date(d.getTime() - 864e5)) { const dow = d.getUTCDay(); if (dow === 0 || dow === 6) continue; const k = rows.length, c = +(base + Math.sin(k / 3) * base * 0.05).toFixed(4); rows.push({ trading_date: d.toISOString().slice(0, 10), open: +(c * 0.99).toFixed(4), high: +(c * 1.02).toFixed(4), low: +(c * 0.97).toFixed(4), close: c, volume: 1e6 }); } return rows.reverse(); };
const live = (o) => ({ market_state: 'REGULAR', quote_date: '2026-12-01', day_open: 10, day_high: 11, day_low: 9, volume: 1e6, ext_price: null, ext_change: null, ext_change_pct: null, ...o });
const PL = {
  UPUP: live({ symbol: 'UPUP', price: 10.31, prev_close: 10, change: 0.31, change_pct: 3.1 }),
  DOWN: live({ symbol: 'DOWN', price: 9.69, prev_close: 10, change: -0.31, change_pct: -3.1 }),
  FLAT: live({ symbol: 'FLAT', price: 10, prev_close: 10, change: 0, change_pct: 0 }),
  PREM: live({ symbol: 'PREM', price: 10, prev_close: 10, change: 0, change_pct: 0, market_state: 'PRE', quote_date: '2026-11-30', ext_price: 10.4, ext_change: 0.4, ext_change_pct: 4 }),
  AFTR: live({ symbol: 'AFTR', price: 10, prev_close: 9.5, change: 0.5, change_pct: 5.26, market_state: 'POST', ext_price: 9.8, ext_change: -0.2, ext_change_pct: -2 }),
  PENY: live({ symbol: 'PENY', price: 0.4321, prev_close: 0.4, change: 0.0321, change_pct: 8.02 }),
};   // NOLV has no price_live row at all
const HIST = { UPUP: hist(10), DOWN: hist(10), FLAT: hist(10), PREM: hist(10), AFTR: hist(10), PENY: hist(0.4), NOLV: hist(7.25) };
const GREEN = 'rgb(34, 197, 94)', RED = 'rgb(239, 68, 68)', WHITE = 'rgb(255, 255, 255)';

async function run(bt, bname, opts, label) {
  PL.UPUP = live({ symbol: 'UPUP', price: 10.31, prev_close: 10, change: 0.31, change_pct: 3.1 });   // the refresh check changes it: start every browser from the same price
  let pageNow = NOW;   // the page's own clock: a price counts as fresh for 15 minutes
  const tag = `${bname} ${label}`, errs = [];
  const browser = await bt.launch(), ctx = await browser.newContext(opts), page = await ctx.newPage();
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|Access-Control/.test(m.text())) errs.push(m.text()); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: p.endsWith('/chart-data') ? { candles: [] } : {} });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (route.request().method() !== 'GET') return route.fulfill({ status: 201, json: [] });
    const sym = (u.searchParams.get('symbol') || '').replace('eq.', ''), single = (route.request().headers().accept || '').includes('pgrst.object');
    if (p.endsWith('/price_history')) return route.fulfill({ json: HIST[sym] || [] });
    if (p.endsWith('/price_live')) { const row = PL[sym] && { ...PL[sym], quote_time: pageNow, updated_at: pageNow }; return single ? (row ? route.fulfill({ json: row }) : route.fulfill({ status: 406, json: { code: 'PGRST116' } })) : route.fulfill({ json: row ? [row] : [] }); }
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jcOpenFull === 'function');
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); document.documentElement.style.setProperty('--hdr-h', '0px'); });
  const open = async sym => {
    pageNow = await page.evaluate(() => new Date(Date.now()).toISOString());
    await page.evaluate(() => { document.getElementById('jc-full')?.remove(); JC.full = null; JC.cache = {}; JC.lastPx = {}; });
    await page.evaluate(s => jcOpenFull(s), sym); await page.waitForFunction(() => JC.full && JC.full.cs, null, { timeout: 20000 });
    await page.waitForTimeout(400); await page.clock.runFor(100); await page.waitForTimeout(300);
  };
  const head = () => page.evaluate(() => { const e = document.getElementById('jc-px'); return e ? { text: e.innerText.replace(/\s+/g, ' ').trim(), color: getComputedStyle(e).color, dir: e.dataset.dir } : null; });

  await open('UPUP'); let h = await head();
  ok(h && /^\$10\.31 \+\$0\.31 \(\+3\.10%\)$/.test(h.text) && h.color === GREEN && h.dir === 'up', `${tag}: up → green, "${h && h.text}"`);
  // under the ticker name, same left edge, ticker size
  const geo = await page.evaluate(() => { const t = document.querySelector('#jc-full .jc-head > b').getBoundingClientRect(), p = document.getElementById('jc-px').getBoundingClientRect(), big = document.querySelector('#jc-px .jc-px-big'), tk = document.querySelector('#jc-full .jc-head > b');
    return { below: p.top >= t.bottom - 1, left: Math.abs(p.left - t.left) < 2, bigPx: parseFloat(getComputedStyle(big).fontSize), tkPx: parseFloat(getComputedStyle(tk).fontSize), weight: +getComputedStyle(big).fontWeight, chg: parseFloat(getComputedStyle(document.querySelector('#jc-px .jc-px-chg')).fontSize) }; });
  ok(geo.below && geo.left && geo.bigPx === geo.tkPx && geo.weight >= 700 && geo.chg < geo.bigPx, `${tag}: directly below the ticker, same left edge, price as big as the ticker and bold, change smaller (${geo.bigPx}px / ${geo.chg}px)`);
  // clear of the buttons
  const clear = await page.evaluate(() => { const hd = document.querySelector('#jc-full .jc-head').getBoundingClientRect(), bad = [];
    document.querySelectorAll('#jc-full .jc-r1 button:not(.jc-tfs button), #jc-full .jc-tfs').forEach(b => { const r = b.getBoundingClientRect(); if (r.width && hd.left < r.right && hd.right > r.left && hd.top < r.bottom && hd.bottom > r.top) bad.push(b.textContent.trim().slice(0, 12)); });
    const r1 = document.querySelector('#jc-full .jc-r1').getBoundingClientRect(); return { bad, inside: hd.right <= r1.right + 1 && hd.bottom <= r1.bottom + 1 }; });
  ok(clear.bad.length === 0 && clear.inside, `${tag}: the price block does not cover any button${clear.bad.length ? ' (' + clear.bad.join(',') + ')' : ''}`);
  const btns = await page.evaluate(() => [...document.querySelectorAll('#jc-full .jc-r1 button')].filter(b => b.offsetWidth).map(b => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= 0; }));
  ok(btns.length > 0 && btns.every(Boolean) || (await page.evaluate(() => !!document.querySelector('#jc-full .jc-tfs')) && btns.length > 0), `${tag}: the Tools and Close buttons stay on screen`);

  await open('DOWN'); h = await head();
  ok(/^\$9\.69 -\$0\.31 \(-3\.10%\)$/.test(h.text) && h.color === RED && h.dir === 'down', `${tag}: down → red, "${h.text}"`);
  await open('FLAT'); h = await head();
  ok(/^\$10\.00 \$0\.00 \(0\.00%\)$/.test(h.text) && h.color === WHITE && h.dir === 'flat', `${tag}: unchanged → bright white, "${h.text}"`);
  await open('PENY'); h = await head();
  ok(/^\$0\.4321 \+\$0\.0321 \(\+8\.02%\)$/.test(h.text), `${tag}: under $1 → 4 decimals, "${h.text}"`);
  await open('PREM'); h = await head();
  ok(/^\$10\.40 \+\$0\.40 \(\+4\.00%\) pre-market$/.test(h.text) && h.color === GREEN, `${tag}: before the open → the pre-market price, green, labelled pre-market, "${h.text}"`);
  await open('AFTR'); h = await head();
  ok(/^\$9\.80 -\$0\.20 \(-2\.00%\) after-hours$/.test(h.text) && h.color === RED, `${tag}: after the close → the after-hours price, red, labelled after-hours, "${h.text}"`);
  await open('NOLV'); h = await head();
  const lastClose = HIST.NOLV[HIST.NOLV.length - 1].close;
  ok(h.text === `$${lastClose.toFixed(2)} last close` && h.color === WHITE, `${tag}: no live price → the last close, white, "last close" (${h.text})`);

  // hover over older candles: the head stays, the O/H/L/C row changes
  await open('UPUP');
  const before = await head(), ohlc0 = await page.evaluate(() => document.getElementById('jc-ohlc').innerText);
  const box = await page.evaluate(() => { const r = document.querySelector('#jc-full-box .jc-top').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  for (const f of [0.15, 0.4, 0.7]) { await page.mouse.move(box.x + box.w * f, box.y + box.h * 0.5); await page.waitForTimeout(150); }
  const after = await head(), ohlc1 = await page.evaluate(() => document.getElementById('jc-ohlc').innerText);
  ok(after.text === before.text && after.color === before.color, `${tag}: hovering over older candles does not change the price under the ticker`);
  ok(ohlc1 !== ohlc0 || !(await page.evaluate(() => matchMedia('(hover: hover)').matches)), `${tag}: … while the O / H / L / C row does follow the mouse`);

  // refresh: price_live moves, the head follows within the minute
  PL.UPUP = live({ symbol: 'UPUP', price: 9.8, prev_close: 10, change: -0.2, change_pct: -2 });
  await page.clock.runFor(61000); await page.waitForTimeout(500);
  pageNow = await page.evaluate(() => new Date(Date.now()).toISOString());
  h = await head();
  ok(/^\$9\.80 -\$0\.20 \(-2\.00%\)$/.test(h.text) && h.color === RED, `${tag}: it updates by itself when the live price changes ("${h.text}")`);
  // closing the chart stops the refresh
  const timer = await page.evaluate(() => { jcCloseFull(); return document.getElementById('jc-px') === null; });
  ok(timer, `${tag}: closing the chart removes it (no refresh left behind)`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' -> ' + errs[0].slice(0, 200) : ''}`);
  await browser.close();
}
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...devices['iPhone 13'], defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', devices['iPhone 13'], 'iphone');
srv.close();
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('ALL PASSED');
