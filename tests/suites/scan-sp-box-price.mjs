// Price column of the Single Pattern box in the Scan window (Small stocks + Large caps): live price (price_live) or the last close, % vs entry,
// red at/below the Stop, green at/above the Target; Last close mode shows the last close. Mocked data only (made-up tickers); fixed clock; outside requests blocked.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const spRow = (symbol, tier, o = {}) => ({ symbol, name: symbol + ' Inc.', tier, sector: 'Tech', signal_date: '2026-12-08', prior3d_pct: -5, dip_pct: -2, day_chg_pct: 3.1, vol_x: 1.8, close: 3, stop: 2.8, target: 3.6, status: 'open', updown: 'DDDUU', down5: 4, rsi_signal: 40, rsi10: [], last_close: 3.3, last_date: '2026-12-08', since_pct: 1, crt: false, ...o });
const SP = [
  spRow('SA', 'penny'),                                                                // live 3.12 -> +4.0% vs entry, normal colour
  spRow('SB', 'penny'),                                                                // live 2.75 -> below the stop -> red, -8.3%
  spRow('SC', 'penny'),                                                                // live 3.60 -> at the target -> green, +20.0%
  spRow('SD', 'penny', { last_close: 3.15 }),                                          // no live price -> last close 3.15 -> +5.0%
  spRow('SE', 'penny', { close: 0.5, stop: 0.45, target: 0.6, last_close: 0.51 }),     // under $1 -> 4 decimals
  spRow('LA', 'large', { close: 50, stop: 47, target: 56, last_close: 49 }),           // live 52.5 -> +5.0%
  spRow('LB', 'large', { close: 50, stop: 47, target: 56, last_close: 49 }),           // no live price -> last close 49 -> -2.0%
];
const AGO = m => new Date(Date.parse(NOW) - m * 60000).toISOString();
const pl = (symbol, price, o = {}) => ({ symbol, price, ext_price: null, market_state: 'REGULAR', updated_at: AGO(2), ...o });
const PL = [pl('SA', 3.12), pl('SB', 2.75), pl('SC', 3.6), pl('SE', 0.5234), pl('LA', 52.5)];

async function open(bt, ctxOpts) {
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [];
  const state = { pl: PL };
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    const p = u.pathname;
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_volumes')) return route.fulfill({ json: SP.map(r => ({ symbol: r.symbol, v: [{ v: 100 }] })) });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/single_pattern')) return route.fulfill({ json: SP });
    if (p.endsWith('/price_live')) return route.fulfill({ json: state.pl });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
  await page.clock.resume();
    await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); });
  return { browser, page, errs, state };
}
const scanner = async (page, tab, mode) => {
  await page.evaluate(async ([t, m]) => { await jrEodScan(t, m); await new Promise(r => setTimeout(r, 600)); }, [tab, mode]);
  await page.waitForFunction(() => Object.keys(_spVol).length > 0).catch(() => {});
  await page.evaluate(async () => { await loadPriceLive(); jrEodSpPaint(); });
  await page.waitForTimeout(200);
};
// what the Price cell of one row shows: the price text, its colour class, the % line and its colour class
const cell = (page, sym) => page.evaluate(s => {
  const td = document.querySelector(`#jr-eod-sp tr[data-sp-sym="${s}"] td.sp-px`); if (!td) return null;
  const v = td.querySelector('.sp-px-val'), p = td.querySelector('.sp-px-pct');
  const col = el => el ? getComputedStyle(el).color : null;
  return { val: v?.textContent.trim(), vcls: v?.className.replace('sp-px-val', '').trim(), pct: p?.textContent.trim(), pcls: p?.className.replace('sp-px-pct', '').trim(), vcol: col(v), pcol: col(p), tip: td.title };
}, sym);
const heads = page => page.evaluate(() => [...document.querySelectorAll('#jr-eod-sp tr:first-child th')].map(t => t.textContent.trim()).join('|'));

async function run(bt, bname, ctxOpts, label) {
  const tag = `${bname}/${label}`;
  const { browser, page, errs, state } = await open(bt, ctxOpts);
  // -- Small stocks, Live --
  await scanner(page, 'small', 'live');
  ok(await heads(page) === '|Ticker|Signal|Entry|Price|Stop|Target|Status', `${tag}: Small: the Price column sits between Entry and Stop (${await heads(page)})`);
  let c = await cell(page, 'SA');
  ok(c && c.val === '$3.12' && c.pct === '+4.0% vs entry' && c.pcls === 'jr-pos' && c.vcls === '', `${tag}: Small live: SA $3.12, "+4.0% vs entry" green, price in the normal colour (${JSON.stringify(c)})`);
  ok(/Live price/.test(c?.tip || ''), `${tag}: the tooltip says it is the live price`);
  c = await cell(page, 'SB');
  ok(c && c.val === '$2.75' && c.vcls === 'jr-neg' && c.pcls === 'jr-neg' && /^−8\.3% vs entry$/.test(c.pct), `${tag}: Small live: SB at/below the Stop -> price red, "−8.3% vs entry" red (${JSON.stringify(c)})`);
  c = await cell(page, 'SC');
  ok(c && c.val === '$3.60' && c.vcls === 'jr-pos' && c.pct === '+20.0% vs entry', `${tag}: Small live: SC at the Target -> price green, +20.0% (${JSON.stringify(c)})`);
  const cs = await cell(page, 'SA'), cb = await cell(page, 'SB'), cc = await cell(page, 'SC');
  ok(cb.vcol !== cs.vcol && cc.vcol !== cs.vcol && cb.vcol !== cc.vcol, `${tag}: the three price colours really differ (normal / red / green)`);
  c = await cell(page, 'SD');
  ok(c && c.val === '$3.15' && c.pct === '+5.0% vs entry' && /Last close/.test(c.tip), `${tag}: Small live, no live price: the last close $3.15, +5.0% (${JSON.stringify(c)})`);
  c = await cell(page, 'SE');
  ok(c && c.val === '$0.5234' && c.pct === '+4.7% vs entry', `${tag}: under $1: 4 decimals $0.5234, +4.7% (${JSON.stringify(c)})`);
  // an after-hours / pre-market price wins over the regular one
  state.pl = [...PL.filter(x => x.symbol !== 'SA'), pl('SA', 3.0, { ext_price: 3.21, market_state: 'POST' })];
  await page.evaluate(async () => { await jrEodScan(null, 'live', true); await new Promise(r => setTimeout(r, 600)); }); await page.waitForTimeout(500);
  c = await cell(page, 'SA');
  ok(c && c.val === '$3.21' && c.pct === '+7.0% vs entry' && /after-hours/.test(c.tip), `${tag}: after-hours: the extended price $3.21 is shown, +7.0% (${JSON.stringify(c)})`);
  // Rescan refreshes the price (no timer): the server now has a new price
  state.pl = [...PL.filter(x => x.symbol !== 'SA'), pl('SA', 3.3)];
  await page.evaluate(async () => { await jrEodScan(null, 'live', true); await new Promise(r => setTimeout(r, 600)); }); await page.waitForTimeout(500);
  c = await cell(page, 'SA');
  ok(c && c.val === '$3.30' && c.pct === '+10.0% vs entry', `${tag}: Rescan picks up the new price $3.30 (+10.0%) (${JSON.stringify(c)})`);
  state.pl = PL;
  // an old price_live row (older than the page's 15-minute limit) is not used: back to the last close
  state.pl = [pl('SA', 9.99, { updated_at: AGO(40) })];
  await page.evaluate(async () => { await jrEodScan(null, 'live', true); await new Promise(r => setTimeout(r, 600)); }); await page.waitForTimeout(500);
  c = await cell(page, 'SA');
  ok(c && c.val === '$3.30' && /Last close/.test(c.tip), `${tag}: a 40-minute-old live price is ignored: last close $3.30 (${JSON.stringify(c)})`);
  state.pl = PL;
  // -- Small stocks, Last close: always the last close, even when a live price exists --
  await page.evaluate(async () => { await loadPriceLive(); });
  await scanner(page, 'small', 'close');
  c = await cell(page, 'SA');
  ok(c && c.val === '$3.30' && c.pct === '+10.0% vs entry' && /Last close/.test(c.tip), `${tag}: Small Last close: the last close $3.30, +10.0% vs entry (${JSON.stringify(c)})`);
  c = await cell(page, 'SB');
  ok(c && c.val === '$3.30' && c.vcls === '' && c.pcls === 'jr-pos', `${tag}: Last close mode ignores the live 2.75: SB shows $3.30, normal colour (${JSON.stringify(c)})`);
  // -- Large caps --
  await scanner(page, 'large', 'live');
  ok(await heads(page) === '|Ticker|Signal|Entry|Price|Stop|Target|Status', `${tag}: Large: the Price column sits between Entry and Stop`);
  c = await cell(page, 'LA');
  ok(c && c.val === '$52.50' && c.pct === '+5.0% vs entry' && c.pcls === 'jr-pos', `${tag}: Large live: LA $52.50, +5.0% (${JSON.stringify(c)})`);
  c = await cell(page, 'LB');
  ok(c && c.val === '$49.00' && c.pct === '−2.0% vs entry' && c.pcls === 'jr-neg' && c.vcls === '', `${tag}: Large live, no live price: last close $49.00, "−2.0% vs entry" red (${JSON.stringify(c)})`);
  await scanner(page, 'large', 'close');
  c = await cell(page, 'LA');
  ok(c && c.val === '$49.00' && c.pct === '−2.0% vs entry', `${tag}: Large Last close: LA shows the last close $49.00, −2.0% (${JSON.stringify(c)})`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' -> ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
