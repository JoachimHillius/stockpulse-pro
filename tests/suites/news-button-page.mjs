// STEP 290: the News button is green for good news, red for bad, blue otherwise. Mocked data only (made-up stocks and headlines).
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET

const news = (symbol, verdict, n_good, n_bad, extra = {}) => ({ symbol, verdict, n_good, n_bad, n_articles: n_good + n_bad, checked_at: NOW,
  items: [{ h: `${symbol} made-up headline`, url: null, src: 'w', t: NOW, tag: verdict === 'bad' ? 'bad' : 'good' }], ...extra });
const NEWS = [news('GOODX', 'good', 2, 0), news('BADX', 'bad', 0, 1), news('MIXX', 'check', 1, 1), news('NONEX', 'none', 0, 0),
  news('OLDX', 'good', 1, 0, { checked_at: '2026-11-30T17:00:00Z' })];
const SYMS = ['GOODX', 'BADX', 'MIXX', 'NONEX', 'OLDX', 'NOROW'];
const LIVE = SYMS.map((symbol, i) => ({ symbol, close: 2, chg: 20 - i, vol: 2e6, dollars: 4e6, sess: 'regular', d: '2026-12-09', score: 50 }));
const BLUE = 'rgb(29, 78, 216)';

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) {
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }), page = await ctx.newPage(), errs = [], reads = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com'].includes(u.hostname)) return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.includes('/rpc/')) return route.fulfill({ json: p.endsWith('/jr_live_scan') ? LIVE : [] });
    if (m !== 'GET') return route.fulfill({ json: [] });
    if (p.endsWith('/sp_news')) {
      const q = u.searchParams.get('symbol') || '', asked = q.startsWith('in.') ? q.slice(4, -1).split(',').map(s => s.replace(/"/g, '')) : q.startsWith('eq.') ? [q.slice(3)] : null;
      reads.push({ asked, select: u.searchParams.get('select') });
      return route.fulfill({ json: asked ? NEWS.filter(r => asked.includes(r.symbol)) : NEWS });
    }
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; });

  // the Small stocks scanner, Live
  await page.evaluate(async () => { await jrEodScan('small', 'live'); });
  await page.waitForFunction(() => document.querySelector('#jr-eod .wl-symbtn[data-news="GOODX"]')?.dataset.newsV === 'good');
  await page.waitForTimeout(700);
  const look = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#jr-eod .wl-symbtn[data-news]')].map(b => [b.dataset.news, { v: b.dataset.newsV, bg: getComputedStyle(b).backgroundColor, tip: b.title }])));
  let L = await look();
  const varColor = name => page.evaluate(n => { const d = document.createElement('i'); d.style.background = `var(${n})`; document.body.appendChild(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; }, name);
  const green = await varColor('--green'), red = await varColor('--red');
  ok(L.GOODX.bg === green && L.GOODX.tip === 'Good news · 2 articles in 5 days (2 good · 0 bad) — click to read', `${bn}: good news → green, with the count (${L.GOODX.bg} · ${L.GOODX.tip})`);
  ok(L.BADX.bg === red && L.BADX.tip === 'Bad news · 1 article in 5 days (0 good · 1 bad) — click to read', `${bn}: bad news → red (${L.BADX.bg} · ${L.BADX.tip})`);
  ok(L.MIXX.bg === BLUE && /^Check — mixed or unclear/.test(L.MIXX.tip), `${bn}: mixed → blue (${L.MIXX.tip})`);
  ok(L.NONEX.bg === BLUE && L.NONEX.tip === 'No news about this stock in the last 5 days', `${bn}: no news → blue`);
  ok(L.NOROW.bg === BLUE && L.NOROW.tip === 'News not checked yet', `${bn}: not checked → blue`);
  ok(L.OLDX.bg === BLUE && L.OLDX.tip === 'News not checked in the last 4 days', `${bn}: a verdict 9 days old is not shown → blue`);
  const listReads = reads.filter(r => r.asked && SYMS.every(s => r.asked.includes(s)) && !/items/.test(r.select));
  ok(listReads.length === 1 && reads.filter(r => !/items/.test(r.select)).length === 1, `${bn}: one batched read for the whole list (${reads.length} reads in all)`);

  // a redraw keeps the colours and asks nothing new
  const n0 = reads.length;
  await page.evaluate(async () => { await jrEodScan(null, null, true); }); await page.waitForTimeout(700);
  L = await look();
  ok(L.GOODX.bg === green && L.BADX.bg === red && reads.length === n0, `${bn}: a redraw keeps the colours without another read (${reads.length - n0})`);

  await page.hover('#jr-eod .wl-symbtn[data-news="GOODX"]');
  ok((await look()).GOODX.bg === green, `${bn}: stays green under the mouse`);
  await page.click('#jr-eod .wl-symbtn[data-news="GOODX"]');
  await page.waitForFunction(() => /GOODX made-up headline/.test(document.getElementById('sym-news')?.textContent || ''));
  ok(true, `${bn}: clicking the green button opens the 📰 pop-up with its headlines`);
  await page.evaluate(() => closeSymNews());

  // the guide says what the colours mean
  ok(/green = good news, red = bad news, blue = none or mixed/.test(html), `${bn}: the guide has the colour line`);
  ok(!errs.length, `${bn}: no page errors ${errs.slice(0, 3).join(' | ')}`);
  await browser.close();
}
srv.close();
process.exit(fails ? 1 : 0);
