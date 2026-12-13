// CRT (Candle Range Theory) chip on the Single Pattern pages and in the Scan-window top-5 boxes.
// Mocked data only (made-up tickers, no real trades or logins); the clock is fixed; every outside request is blocked.
// The rule itself (SQL) is tested in single-pattern-crt-sql.mjs; here the page only has to read crt / crt_target / crt_prev_low.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const spRow = (symbol, tier, o = {}) => ({ symbol, name: symbol + ' Inc.', tier, sector: 'Tech', signal_date: '2026-12-08', prior3d_pct: -5, dip_pct: -2, day_chg_pct: 3.1, vol_x: 1.8, close: 3.1, stop: 2.9, target: 3.6, status: 'open', updown: 'DDDUU', down5: 4, rsi_signal: 40, rsi10: [], last_close: 3.2, last_date: '2026-12-08', since_pct: 1, crt: false, crt_target: null, crt_prev_low: null, ...o });
const crt = { crt: true, crt_target: 3.9, crt_prev_low: 2.8 };
// small: two CRT rows with LOW volume, two plain rows with HIGH volume → CRT first proves the new order
const SMALL = [spRow('SA', 'penny'), spRow('SB', 'penny', crt), spRow('SC', 'penny', crt), spRow('SD', 'penny'), spRow('SE', 'penny', { status: 'working' })];
const LARGE = [spRow('LA', 'large'), spRow('LB', 'large', crt), spRow('LC', 'large', { ...crt, status: 'working' }), spRow('LD', 'large')];
const VOLS = { SA: 900, SB: 100, SC: 300, SD: 500, SE: 700, LA: 800, LB: 100, LC: 200, LD: 600 };
const ROWS = [...SMALL, ...LARGE];

async function run(bt, bname, ctxOpts, label) {
  const tag = `${bname}/${label}`;
  const browser = await bt.launch(); const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage(); const errs = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    const p = u.pathname;
    if (p.endsWith('/rpc/sp_volumes')) return route.fulfill({ json: Object.entries(VOLS).map(([symbol, v]) => ({ symbol, v: [{ v }] })) });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (m !== 'GET') return route.abort();
    if (p.endsWith('/single_pattern')) return route.fulfill({ json: ROWS });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof spOpenGroup === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(() => document.getElementById('spa-gate')?.remove());

  // ── Single Pattern Small page ──────────────────────────────────────────
  const small = await page.evaluate(async () => { spOpenGroup('penny', null); await new Promise(r => setTimeout(r, 900)); _spRender();
    const rows = [...document.querySelectorAll('#page-singlepattern tbody tr[onclick]')];
    return { order: rows.map(r => r.querySelector('b').innerText.trim()),
      chips: rows.map(r => { const c = r.querySelector('.sp-crt'); return c ? { sym: r.querySelector('b').innerText.trim(), text: c.innerText, title: c.getAttribute('title'), shown: c.offsetParent !== null, inCell: r.querySelector('td').contains(c) } : null; }).filter(Boolean) }; });
  ok(small.order.join() === 'SC,SB,SA,SE,SD', `${tag}: Small page: CRT ✓ rows first (more volume first among them), then the existing order → ${small.order}`);
  ok(small.chips.length === 2 && small.chips.map(c => c.sym).sort().join() === 'SB,SC', `${tag}: Small page: "CRT ✓" chip only on the two CRT signals (${small.chips.map(c => c.sym)})`);
  ok(small.chips.every(c => c.text === 'CRT ✓' && c.shown && c.inCell), `${tag}: chip reads "CRT ✓", is visible and sits next to the ticker`);
  const tip = small.chips[0] && small.chips[0].title || '';
  ok(/dipped below yesterday's low \$2\.80 and closed back inside/.test(tip) && /CRT target \$3\.90 = yesterday's high/.test(tip), `${tag}: tooltip says what happened and gives the CRT target ("${tip.slice(0, 120)}…")`);
  ok(/\+2\.17% after 10 days vs \+0\.90%/.test(tip) && !/\+0\.23%/.test(tip), `${tag}: Small tooltip carries the Small backtest note (+2.17% vs +0.90%)`);
  // the CRT order holds for the other sort choices too
  const sorted = await page.evaluate(() => { _spSortBy.penny = 'az'; _spRender(); const a = [...document.querySelectorAll('#page-singlepattern tbody tr[onclick]')].map(r => r.querySelector('b').innerText.trim()); _spSortBy.penny = 'vol'; _spRender(); return { az: a, vol: [...document.querySelectorAll('#page-singlepattern tbody tr[onclick]')].map(r => r.querySelector('b').innerText.trim()) }; });
  ok(sorted.az.slice(0, 2).join() === 'SB,SC' && sorted.az.slice(2).join() === 'SA,SD,SE', `${tag}: with A–Z sort the CRT rows are still first, then A–Z (${sorted.az})`);
  ok(sorted.vol.slice(0, 2).every(s => s === 'SB' || s === 'SC'), `${tag}: with the volume sort the CRT rows are still first (${sorted.vol})`);
  // pop-up trade boxes
  const pop = await page.evaluate(() => { _spPopRows.SB = _spRows.find(r => r.symbol === 'SB'); _spPopRows.SA = _spRows.find(r => r.symbol === 'SA'); _spPopBusy.SB = new Set(); _spPopBusy.SA = new Set();
    const strip = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    return { crt: strip(_spPopTradeHtml('SB')), plain: strip(_spPopTradeHtml('SA')) }; });
  ok(/TARGET \$3\.60 2× ATR\(10\)/.test(pop.crt) && /CRT TARGET \$3\.90 yesterday's high/.test(pop.crt), `${tag}: pop-up shows the CRT target next to the 2× ATR target`);
  ok(!/CRT/.test(pop.plain) && /TARGET \$3\.60/.test(pop.plain), `${tag}: a non-CRT signal shows only the 2× ATR target`);
  // legend
  const lg = await page.evaluate(() => { lgSet('sp-penny', true); return document.querySelector('.lg[data-lg="sp-penny"] .lg-panel')?.innerText || ''; });
  ok(/Candle Range Theory/.test(lg) && /\+0\.23%/.test(lg) && /−0\.66%/.test(lg) && /\+2\.17%/.test(lg) && /\+0\.90%/.test(lg), `${tag}: legend explains CRT and carries both backtest numbers`);

  // ── Single Pattern Large page ──────────────────────────────────────────
  const large = await page.evaluate(async () => { spOpenGroup('large', null); await new Promise(r => setTimeout(r, 900)); _spRender();
    const rows = [...document.querySelectorAll('#page-singlepattern tbody tr[onclick]')];
    return { order: rows.map(r => r.querySelector('b').innerText.trim()), chips: [...document.querySelectorAll('#page-singlepattern .sp-crt')].map(c => ({ sym: c.closest('tr').querySelector('b').innerText.trim(), title: c.getAttribute('title') })) }; });
  ok(large.order.join() === 'LC,LB,LA,LD', `${tag}: Large page: CRT ✓ rows first, then the existing order → ${large.order}`);
  ok(large.chips.map(c => c.sym).sort().join() === 'LB,LC' && /\+0\.23% after 10 days vs −0\.66%/.test(large.chips[0].title) && !/\+2\.17%/.test(large.chips[0].title), `${tag}: Large page: chip only on CRT signals; Large backtest note (+0.23% vs −0.66%)`);

  // ── Scan-window top-5 boxes ────────────────────────────────────────────
  await page.evaluate(async () => { document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); });
  await page.evaluate(async () => { await jrEodScan('small', 'live'); await new Promise(r => setTimeout(r, 600)); });
  await page.waitForFunction(() => Object.keys(_spVol).length > 0).catch(() => {}); await page.evaluate(() => jrEodSpPaint());
  const box = await page.evaluate(() => { const b = document.getElementById('jr-eod-sp'); return b && { syms: [...b.querySelectorAll('tr[data-sp-sym]')].map(r => r.dataset.spSym),
    chips: [...b.querySelectorAll('tr[data-sp-sym]')].filter(r => r.querySelector('.sp-crt')).map(r => ({ sym: r.dataset.spSym, text: r.querySelector('.sp-crt').innerText, title: r.querySelector('.sp-crt').getAttribute('title'), target: r.querySelector('.sp-crt-target')?.innerText })),
    plainTarget: [...b.querySelectorAll('tr[data-sp-sym]')].filter(r => !r.querySelector('.sp-crt')).some(r => r.querySelector('.sp-crt-target')) }; });
  ok(box && box.syms.join() === 'SC,SB,SA,SE,SD', `${tag}: Small top-5 box: CRT ✓ first, then the tab's order (volume) → ${box && box.syms}`);
  ok(box && box.chips.map(c => c.sym).join() === 'SC,SB' && box.chips.every(c => c.text === 'CRT ✓' && /closed back inside/.test(c.title) && /\+2\.17%/.test(c.title)), `${tag}: Small top-5 box: "CRT ✓" chip with the same tooltip on the CRT rows only`);
  ok(box && box.chips.every(c => c.target === 'CRT $3.90') && !box.plainTarget, `${tag}: Small top-5 box: CRT target "$3.90" next to the target, nothing on plain rows`);
  await page.evaluate(async () => { await jrEodScan('large', 'live'); await new Promise(r => setTimeout(r, 500)); jrEodSpPaint(); });
  const lbox = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-sp tr[data-sp-sym]')].map(r => r.dataset.spSym + (r.querySelector('.sp-crt') ? '*' : '')).join());
  ok(lbox === 'LC*,LB*,LA,LD', `${tag}: Large top-5 box: same chip, same order (${lbox})`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
ok(!/\.crt\s*=[^=]/.test(html) && !/crt_target\s*=[^=]/.test(html), 'the page never works out CRT itself: it only reads crt / crt_target (the rule is in the SQL)');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
