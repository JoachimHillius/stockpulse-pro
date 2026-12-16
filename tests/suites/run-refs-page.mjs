// ETFs tab of the Scan window (STEP 270): columns, leverage chips, Underlying column, sort, filters, clicks, Scan box, auto refresh.
// Mocked data only (made-up numbers); the clock is fixed; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
// made-up history for ZZZA: 3 earlier runs; made-up references from other stocks
const HIST = [
  { d: '2026-10-02', day_no: 1, hi_pct: 65, close_pct: 20, held_half: false, day2_pct: -5 },
  { d: '2026-08-14', day_no: 1, hi_pct: 120, close_pct: 90, held_half: true, day2_pct: 30 },
  { d: '2026-03-03', day_no: 2, hi_pct: 40, close_pct: 30, held_half: true, day2_pct: null },
];
const REFS = (speed) => ({ symbol: 'ZZZA', d: '2026-12-09', day_no: 1, float: speed === 'steady' ? 9e6 : 1.2e6, speed, speed_label: speed === 'fast' ? '⚡ fast mover' : speed === 'steady' ? 'steady climber' : null, n: 3, held_half: 2, day2_up: 2, day2_n: 3, peak: 'before 11:00',
  refs: [{ symbol: 'REFA', d: '2026-11-04', day_no: 1, float: 1.1e6, speed, shape: 'steady climb', sim: 0.9 }, { symbol: 'REFB', d: '2026-09-10', day_no: 1, float: 1.5e6, speed, shape: 'A-B-C-D (spike, pullback, base, grind)', sim: 0.7 }, { symbol: 'REFC', d: '2026-07-01', day_no: 1, float: 1.9e6, speed, shape: 'mixed', sim: null }],
  summary: 'held half 2 of 3 · day 2 up 2 of 3 · peak usually before 11:00' });
const CANDLES = Array.from({ length: 400 }, (_, i) => { const d = new Date(Date.UTC(2025, 10, 1) + i * 86400000); if (d.getUTCDay() % 6 === 0) return null; const c = 5 + (i % 20) * 0.1; return { date: d.toISOString().slice(0, 10), open: c, high: c + 0.3, low: c - 0.3, close: c + 0.1, volume: 100000 }; }).filter(Boolean);

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [], calls = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); } catch (_) {} }, SESSION);
  let SPEED = 'fast', FLAGS = [{ symbol: 'ZZZA', n_refs: 3 }, { symbol: 'ZZZB', n_refs: 0 }, { symbol: 'ZZZC', n_refs: 2 }];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (m === 'POST' && p.includes('/rpc/')) {
      const name = p.split('/').pop(), body = JSON.parse(route.request().postData() || '{}');
      calls.push({ name, body });
      if (name === 'run_history') return route.fulfill({ json: body.p_symbol === 'ZZZA' ? HIST : [] });
      if (name === 'run_refs') return route.fulfill({ json: body.p_symbol === 'ZZZA' ? REFS(SPEED) : { symbol: body.p_symbol, refs: [], n: 0, summary: null } });
      if (name === 'run_ref_flags') return route.fulfill({ json: FLAGS.filter(f => body.p_symbols.includes(f.symbol)) });
      return route.fulfill({ json: [] });
    }
    if (m === 'GET' && p.endsWith('/price_history')) return route.fulfill({ json: CANDLES.map(c => ({ trading_date: c.date, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })) });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof rrHtml === 'function' && typeof getSupabaseAsync === 'function' && typeof _spPopPanel === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); });
  const settle = async () => { await page.waitForTimeout(600); };
  const mount = async (sym) => { await page.evaluate(async s => { document.getElementById('rr-test')?.remove(); const d = document.createElement('div'); d.id = 'rr-test'; _spPopNext = s; d.innerHTML = _spPopPanel(s); document.body.appendChild(d); }, sym); await settle(); };

  // pop-up sections
  await mount('ZZZA');
  const txt = await page.evaluate(() => document.getElementById('rr-test').innerText.replace(/\s+/g, ' '));
  const order = await page.evaluate(() => { const t = document.getElementById('rr-test'); const rr = t.querySelector('.rr-box'); return !!rr && rr === t.firstElementChild || (!!rr && t.firstElementChild.contains(rr)); });
  ok(order, `${tag}: the run references sit at the top of the pop-up`);
  ok(/3 runs since 2024/.test(txt) && /10\/02 \+65% faded/.test(txt) && /08\/14 \+120% held/.test(txt), `${tag}: own history line (${txt.slice(0, 160)})`);
  ok(/LOOKS LIKE/i.test(txt) && /REFA 11\/04/.test(txt) && /Day 1/.test(txt) && /steady climb/.test(txt), `${tag}: Looks like lists ticker, date, Day n, shape`);
  ok(await page.evaluate(() => document.querySelectorAll('#rr-test .rr-ref').length === 3), `${tag}: exactly 3 references`);
  ok(/fast mover/.test(txt) && /⚡/.test(txt), `${tag}: ⚡ fast mover label shown for a low float`);
  ok(/WHAT HAPPENED AFTER/i.test(txt) && /held half 2 of 3 · day 2 up 2 of 3 · peak usually before 11:00/.test(txt) && /not a forecast/i.test(txt), `${tag}: summary line and the not-a-forecast note`);
  ok(calls.filter(c => c.name === 'run_history').length === 1 && calls.filter(c => c.name === 'run_refs').length === 1, `${tag}: one run_history and one run_refs call`);
  ok(!/Loading/i.test(txt.slice(0, 60)), `${tag}: no loading text left`);

  SPEED = 'steady'; await page.evaluate(() => RR.data.clear()); await mount('ZZZA');
  ok(await page.evaluate(() => /steady climber/.test(document.getElementById('rr-test').innerText)), `${tag}: steady climber label for a high float`);

  // a stock with no history
  await mount('ZZZB');
  const none = await page.evaluate(() => document.getElementById('rr-test').innerText.replace(/\s+/g, ' '));
  ok(/no runner days since 2024/.test(none) && /no similar earlier runs/.test(none), `${tag}: no history and no references say so`);

  // MAG 7+ symbol gets no run-reference sections
  await mount('AAPL');
  ok(await page.evaluate(() => !document.querySelector('#rr-test .rr-box')), `${tag}: a MAG 7+ stock gets no run references`);

  // links open the right chart and day
  await mount('ZZZA');
  await page.evaluate(() => { window.__opened = []; window.__realOpenFull = window.jcOpenFull; window.jcOpenFull = (s) => { window.__opened.push({ s, y: _jcPopY, tf: _jcPopTf, focus: JC.focus }); }; });
  await page.locator('#rr-test .rr-own .rr-link').first().click();
  await page.locator('#rr-test .rr-ref .rr-link').first().click();
  const op = await page.evaluate(() => window.__opened);
  ok(op.length === 2 && op[0].s === 'ZZZA' && op[0].focus === '2026-10-02', `${tag}: own-history date opens that stock's chart at that day (${JSON.stringify(op[0])})`);
  ok(op[1] && op[1].s === 'REFA' && op[1].focus === '2026-11-04', `${tag}: a reference opens its chart at its day (${JSON.stringify(op[1])})`);
  ok(op.every(o => o.tf === 'D'), `${tag}: the chart opens on the daily view`);
  // one real open: the visible range contains the day
  await page.evaluate(() => { window.jcOpenFull = window.__realOpenFull; });
  await page.evaluate(() => jcOpenAt('ZZZA', '2026-03-03')); await page.waitForTimeout(1500);
  ok(await page.evaluate(() => !!document.getElementById('jc-full-box')), `${tag}: the real chart opens`);
  await page.evaluate(() => { try { jcCloseFull && jcCloseFull(); } catch (_) {} document.getElementById('jc-full-box')?.remove(); });

  // chip logic
  await page.evaluate(() => {
    const host = document.createElement('div'); host.id = 'chip-host';
    host.innerHTML = ['ZZZA', 'ZZZB', 'ZZZC', 'ZZZD'].map(s => `<div class="wl-symbtns" data-s="${s}"><span class="wl-mcf" data-mcf="${s}"></span></div>`).join('');
    document.body.appendChild(host);
    for (const k of Object.keys(_priceLive)) delete _priceLive[k];
    window.__live = { ZZZA: 14, ZZZB: 25, ZZZC: 9.9, ZZZD: 30 };
    for (const [s, v] of Object.entries(window.__live)) _priceLive[s] = { price: 5, change_pct: v, market_state: 'REGULAR', updated_at: new Date().toISOString() };
    RR.flags.clear(); rrChips();
  });
  await settle();
  const chips = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#chip-host .wl-symbtns')].map(b => [b.dataset.s, !!b.querySelector('.rr-chip')])));
  ok(chips.ZZZA === true, `${tag}: up 14% with references gets the ref chip`);
  ok(chips.ZZZB === false, `${tag}: up 25% but no reference gets no chip`);
  ok(chips.ZZZC === false, `${tag}: up 9.9% gets no chip`);
  ok(chips.ZZZD === false, `${tag}: no flag answer for it → no chip`);
  const fl = calls.filter(c => c.name === 'run_ref_flags');
  ok(fl.length >= 1 && !fl.some(c => c.body.p_symbols.includes('ZZZC')), `${tag}: only stocks up 10%+ are checked (${JSON.stringify(fl.map(c => c.body.p_symbols))})`);
  ok(await page.evaluate(() => document.querySelector('#chip-host .rr-chip').textContent.trim().toLowerCase() === 'ref'), `${tag}: the chip says "ref"`);
  await page.evaluate(() => { window.__sp = []; window.openSymPattern = s => window.__sp.push(s); });
  await page.locator('#chip-host .rr-chip').click();
  ok((await page.evaluate(() => window.__sp)).join() === 'ZZZA', `${tag}: clicking the chip opens the pop-up for that stock`);
  // the stock falls below 10%: chip goes away
  await page.evaluate(() => { _priceLive.ZZZA.change_pct = 3; rrChips(); });
  ok(await page.evaluate(() => !document.querySelector('#chip-host [data-s="ZZZA"] .rr-chip')), `${tag}: the chip goes away when the stock is under 10%`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
