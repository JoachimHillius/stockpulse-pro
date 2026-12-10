// STEP 178: the MAG 7+ line at the top of the Scanners page — 14 tickers with colour dots, the slot of the newest 3–5 day check,
// amber when a scheduled check was missed, click → Single Pattern pop-up. Made-up rows, mocked Supabase, fixed clock (Wed 2026-12-09 12:00 ET).
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import { isUsTradingDay } from '../../supabase/functions/_shared/market-days.ts';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.invalid' } };

const MAG = ['TSLA', 'META', 'MSFT', 'AMZN', 'AAPL', 'GOOGL', 'NVDA', 'MU', 'AMD', 'AVGO', 'SNDK', 'TSM', 'SPCX', 'ANT'];
const COLOURS = ['green', 'blue', 'yellow', 'orange', 'red'];
const scan = (d, slot) => MAG.slice(0, 12).map((symbol, i) => ({ symbol, d, slot, light: COLOURS[i % 5] }));   // SPCX and ANT never have a meter
const QUOTES = MAG.map((symbol, i) => ({ symbol, change_pct: i % 2 ? -1.5 : 2.25, ext_change_pct: 0.7, market_state: 'PRE' }));
let rows = scan('2026-12-09', '9:45 AM');
// STEP 179: quotes for the breadth count — `down` of the 14 are down, the rest up, QQQ at `qqq` %
const breadthQuotes = (down, qqq, { pre = false, age = 0, day = '2026-12-09' } = {}) => [...MAG, 'QQQ'].map((symbol, i) => {
  const pct = symbol === 'QQQ' ? qqq : i < down ? -1.2 : 1.2;
  return { symbol, change_pct: pre ? 9 : pct, ext_change_pct: pre ? pct : 9, market_state: pre ? 'PRE' : 'REGULAR', quote_date: pre ? '2026-12-08' : day, updated_at: new Date(Date.now() - age * 60000).toISOString() };
});
let quotes = QUOTES;

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [];
  await ctx.addInitScript((s) => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url()), p = u.pathname, name = p.split('/').pop();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (name === 'outlook35') return route.fulfill({ json: rows });
    if (name === 'price_live' && (u.searchParams.get('symbol') || '').startsWith('in.')) return route.fulfill({ json: quotes });
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(BASE); await page.waitForFunction(() => typeof scMag7Load === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  rows = scan('2026-12-09', '9:45 AM');
  await page.evaluate(() => goPage('scanners'));
  await page.waitForSelector('#sc-mag7-line', { state: 'visible', timeout: 10000 });
  const read = () => page.evaluate(() => ({
    head: document.getElementById('sc-mag7-head').textContent, missed: document.getElementById('sc-mag7-line').dataset.missed, color: document.getElementById('sc-mag7-head').style.color,
    syms: [...document.querySelectorAll('.sc-mag7-sym')].map((b) => b.dataset.sym), lights: [...document.querySelectorAll('.sc-mag7-sym')].map((b) => b.dataset.light),
    text: [...document.querySelectorAll('.sc-mag7-sym')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()), grey: document.querySelectorAll('.sc-mag7-sym .sc-nodot').length,
    above: !!(document.getElementById('sc-mag7').compareDocumentPosition(document.getElementById('sc-body')) & Node.DOCUMENT_POSITION_FOLLOWING),
    wide: document.getElementById('sc-mag7-line').scrollWidth <= window.innerWidth,
  }));
  let v = await read();
  ok(v.head === 'MAG 7+ · scanned 9:45 AM ET' && v.missed === '0' && v.above && v.wide, `${tag}: "${v.head}" above the scan results, fits the screen`);
  ok(JSON.stringify(v.syms) === JSON.stringify(MAG) && JSON.stringify(v.lights) === JSON.stringify([...MAG.slice(0, 12).map((_, i) => COLOURS[i % 5]), 'none', 'none']) && v.grey === 2, `${tag}: all 14 with the right dots; SPCX and ANT grey (no meter)`);
  ok(v.text[0] === '🟢 TSLA +2.3%' && v.text[1] === '🔵 META −1.5%' && v.text[2] === '🟡 MSFT +2.3%' && v.text[3] === '🟠 AMZN −1.5%' && v.text[4] === '🔴 AAPL +2.3%', `${tag}: after 9:30 the day % (${v.text.slice(0, 2).join(' · ')})`);

  await page.evaluate(() => { window.__opened = []; window.openSymPattern = (s) => window.__opened.push(s); });
  await page.click('.sc-mag7-sym[data-sym="NVDA"]');
  ok(JSON.stringify(await page.evaluate(() => window.__opened)) === '["NVDA"]', `${tag}: clicking a ticker calls openSymPattern`);

  const reload = async (next, clock) => { rows = next; await page.evaluate(async (c) => { if (c) window._scEtNow = () => c; await scMag7Load(); }, clock); return read(); };
  v = await reload(scan('2026-12-09', '4:05 AM'), { day: '2026-12-09', min: 300 });
  ok(v.head === 'MAG 7+ · scanned 4:05 AM ET (premarket estimate)' && v.missed === '0' && v.text[1] === '🔵 META +0.7%', `${tag}: 5:00 AM: "${v.head}", premarket % (${v.text[1]})`);
  v = await reload(scan('2026-12-08', '3:45 PM'), { day: '2026-12-09', min: 12 * 60 });
  ok(v.head === 'MAG 7+ · last scan 12/8 3:45 PM ET — missed 9:45 AM' && v.missed === '1' && v.color === 'var(--amber)', `${tag}: nothing today at noon → amber "${v.head}"`);
  v = await reload(scan('2026-12-09', '9:45 AM'), { day: '2026-12-09', min: 16 * 60 });
  ok(v.head === 'MAG 7+ · last scan 12/9 9:45 AM ET — missed 3:45 PM' && v.missed === '1', `${tag}: 3:45 PM missed → amber`);
  v = await reload(scan('2026-12-08', '3:45 PM'), { day: '2026-12-09', min: 4 * 60 + 12 });
  ok(v.missed === '0' && v.head === 'MAG 7+ · scanned 12/8 3:45 PM ET', `${tag}: inside the 4:05 window nothing is missed yet (yesterday's scan is shown with its date)`);
  v = await reload(scan('2026-12-24', '3:45 PM'), { day: '2026-12-25', min: 12 * 60 });
  ok(v.missed === '0', `${tag}: holiday (Christmas) → not amber`);
  v = await reload(scan('2026-12-11', '3:45 PM'), { day: '2026-12-12', min: 12 * 60 });
  ok(v.missed === '0', `${tag}: Saturday → not amber`);

  const breadth = async (next, clock = { day: '2026-12-09', min: 12 * 60 }) => {
    quotes = next;
    await page.evaluate(async (c) => { window._scEtNow = () => c; await scMag7Load(); }, clock);
    return page.evaluate(() => { const el = document.getElementById('sc-mag7-breadth'); return el ? `${el.dataset.direction}|${el.textContent}|${el.style.color}` : 'hidden'; });
  };
  let b = await breadth(breadthQuotes(9, -1.1));
  ok(b === 'drop|9 of 14 down · QQQ −1.1%|var(--red)', `${tag}: broad drop shows red (${b})`);
  b = await breadth(breadthQuotes(4, 0.9, { pre: true }), { day: '2026-12-09', min: 300 });
  ok(b === 'rally|10 of 14 up · QQQ +0.9%|var(--green)', `${tag}: premarket broad rally shows green (${b})`);
  b = await breadth(breadthQuotes(8, -1.1));
  ok(b.startsWith('none|8 of 14 down · QQQ −1.1%'), `${tag}: 8 down is only a count, not red (${b})`);
  ok(await breadth(breadthQuotes(9, -1.1, { age: 20 })) === 'hidden' && await breadth(breadthQuotes(9, -1.1), { day: '2026-12-09', min: 17 * 60 }) === 'hidden' && await breadth(breadthQuotes(9, -1.1, { day: '2026-12-08' })) === 'hidden', `${tag}: old quotes, after 4 PM or yesterday's session → no count`);
  quotes = QUOTES;

  const days = []; for (let t = Date.UTC(2025, 0, 1); t <= Date.UTC(2030, 11, 31); t += 864e5) days.push(new Date(t).toISOString().slice(0, 10));
  const inPage = await page.evaluate((list) => list.map((d) => _scTradingDay(d)), days);
  const wrong = days.filter((d, i) => inPage[i] !== isUsTradingDay(d));
  ok(!wrong.length, `${tag}: the page's trading calendar equals the server's, 2025–2030 (${wrong.slice(0, 5).join(', ') || 'no differences'})`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
