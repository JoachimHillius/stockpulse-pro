// Single Pattern trade box on the full chart: entry / stop / target (and the CRT target) from the single_pattern row, drawn by a chart primitive.
// Made-up prices and tickers only; the clock is fixed; every outside request is answered locally (the chart library itself loads from its CDN).
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };

const BASE = { SMLX: 3.1, TINY: 0.5, LRGX: 50, BOTHX: 20, NONEX: 10 };
const row = (symbol, tier, o) => ({ symbol, tier, name: symbol + ' Inc.', sector: 'Tech', signal_date: '2026-12-08', status: 'working', crt: false, crt_target: null, ...o });
const SP = [
  row('SMLX', 'penny', { close: 3.10, stop: 2.90, target: 3.60, status: 'working' }),
  row('TINY', 'penny', { close: 0.5123, stop: 0.4800, target: 0.6400, status: 'open' }),
  row('LRGX', 'large', { close: 50, stop: 48, target: 56, signal_date: '2026-12-09', status: 'open', crt: true, crt_target: 52.5 }),
  row('BOTHX', 'penny', { close: 5, stop: 4.5, target: 6, signal_date: '2026-12-02', status: 'stop hit' }),
  row('BOTHX', 'large', { close: 20, stop: 19, target: 22, signal_date: '2026-12-08', status: 'working' }),
];
// daily candles 2026-11-16 … 2026-12-09 (weekdays) around each stock's price
const DAYS = []; for (let d = new Date('2026-11-16T12:00:00Z'); d <= new Date('2026-12-09T12:00:00Z'); d = new Date(d.getTime() + 864e5)) if (![0, 6].includes(d.getUTCDay())) DAYS.push(d.toISOString().slice(0, 10));
// a steady drift with no swing highs or lows (the last three days reach higher, which cannot be a swing high), so the chart draws no support / resistance line across the thin red band the pixel checks look at
const daily = sym => DAYS.map((d, i) => { const b = BASE[sym] * (0.93 + i * 0.0045); return { trading_date: d, open: b, high: b * (i >= DAYS.length - 3 ? 1.1 : 1.002), low: b * 0.998, close: b * 1.001, volume: 100000 + i * 1000 }; });
// 1-hour bars for 12-07, 12-08, 12-09 (winter: New York = UTC-5): 4:00 … 19:00
const SLOTS = [[4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [9, 30], [10, 30], [11, 30], [12, 30], [13, 30], [14, 30], [15, 30], [16, 0], [17, 0], [18, 0], [19, 0]];
const hourly = sym => ['2026-12-07', '2026-12-08', '2026-12-09'].flatMap((d, di) => SLOTS.map(([h, m], i) => { const b = BASE[sym] * (1 + ((i + di) % 4 - 1.5) * 0.008);
  return { t: Date.parse(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`) / 1000 + 5 * 3600, o: b, h: b * 1.01, l: b * 0.99, c: b * 1.002, v: 1000 + i * 10 }; }));
const dayOf = t => typeof t === 'number' ? new Date(t * 1000).toISOString().slice(0, 10) : t;

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [], warns = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'warning' && /\[chart trade box\]/.test(m.text())) warns.push(m.text()); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, q = u.searchParams;
    if (u.hostname === 'unpkg.com' || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.endsWith('/functions/v1/chart-data')) { const b = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { candles: hourly(b.symbol).map(r => ({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })) } }); }
    if (p.includes('/functions/v1/') || p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (route.request().method() !== 'GET') return route.fulfill({ status: 201, json: [] });
    if (p.endsWith('/single_pattern')) return route.fulfill({ json: SP });
    if (p.endsWith('/price_history')) { const sym = (q.get('symbol') || '').replace('eq.', ''); return route.fulfill({ json: BASE[sym] ? daily(sym) : [] }); }
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date('2026-12-10T15:00:00Z') });
  await page.goto(APP); await page.waitForFunction(() => typeof jcOpenFull === 'function');
  await page.clock.resume();
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); document.documentElement.style.setProperty('--hdr-h', '0px'); });
  const open = async (sym, tf = 'D') => {
    await page.evaluate(([s, t]) => { JC.pat = 'all'; _jcPopTf = t; jcOpenFull(s); }, [sym, tf]);
    await page.waitForFunction(([s, t]) => JC.full && JC.full.sym === s && JC.full.tf === t && JC.full.cs, [sym, tf], { timeout: 20000 });
    await page.waitForTimeout(700);
  };
  const toTf = async tf => { await page.evaluate(t => jcSet(t), tf); await page.waitForFunction(t => JC.full && JC.full.tf === t && JC.full.cs, tf, { timeout: 20000 }); await page.waitForTimeout(700); };
  const info = () => page.evaluate(() => { const H = JC.full, T = H.trade; if (!T) return null;
    return { texts: T.priceAxisViews().map(v => v.text()), geo: T.geometry(), label: T.spec.label, start: T.spec.start, spec: { entry: T.spec.entry, stop: T.spec.stop, target: T.spec.target, crt: T.spec.crtTarget }, dpr: window.devicePixelRatio,
      h: H.top.clientHeight, w: H.top.clientWidth }; });
  // colour drawn by the box: scan along a horizontal strip (CSS px inside the chart pane) and return the pixel that leans most to the wanted colour
  // (the box's own text and the candles cover part of the strip, so one single pixel would be unreliable)
  const tint = (x0, y, want = 'g', x1 = null, y2 = null) => page.evaluate(([x0, y, want, x1, y2]) => { const H = JC.full, dpr = window.devicePixelRatio, w = H.top.clientWidth; let best = { r: 0, g: 0, b: 0, a: 0, score: -999 };
    const lean = d => want === 'a' ? 300 - (Math.abs(d[0] - 245) + Math.abs(d[1] - 158) + Math.abs(d[2] - 11)) : d[3] > 120 ? -999 : want === 'g' ? d[1] - Math.max(d[0], d[2]) : d[0] - Math.max(d[1], d[2]);   // green / red: only the translucent fill counts, not candles or lines; a: the amber CRT line
    for (let x = x0; x <= Math.min(w - 4, x1 ?? x0 + 240); x += 5) for (let yy = y; yy <= (y2 ?? y); yy += 1) H.top.querySelectorAll('canvas').forEach(c => { const bx = Math.round(x * dpr), by = Math.round(yy * dpr); if (bx < 0 || by < 0 || bx >= c.width || by >= c.height) return;
      const d = c.getContext('2d').getImageData(bx, by, 1, 1).data; if (d[3] > 20 && lean(d) > best.score) best = { r: d[0], g: d[1], b: d[2], a: d[3], score: lean(d) }; });
    return best; }, [x0, y, want, x1, y2]);

  // the chart paints a moment after the data arrives (slower on a busy machine): look again for a short while before calling it missing
  const seen = async (...args) => { let t; for (let i = 0; i < 10; i++) { t = await tint(...args); if (t.score > (args[2] === 'a' ? 265 : 8)) return t; await page.waitForTimeout(250); } return t; };
  // ── a Small signal stock, daily chart ──
  await open('SMLX');
  const a = await info();
  ok(a && a.texts.join('|') === 'Target $3.60|Entry $3.10|Stop $2.90', `${tag}: Small signal: Target / Entry / Stop labels on the price axis (${a && a.texts})`);
  ok(a && a.spec.entry === 3.1 && a.spec.stop === 2.9 && a.spec.target === 3.6, `${tag}: prices are the row's close / stop / target`);
  ok(a && a.label === 'Single Pattern Small · 12/8 · Working', `${tag}: text in the box: "${a && a.label}"`);
  ok(a && a.geo.target < a.geo.entry && a.geo.entry < a.geo.stop && a.geo.crt === null, `${tag}: target above entry above stop on screen (${a && [a.geo.target, a.geo.entry, a.geo.stop].map(v => Math.round(v))}); no CRT line`);
  const mid = (u, v) => (u + v) / 2;
  const inBox = a && a.geo.x1 != null ? a.geo.x1 + 4 : 0;
  const green = await seen(inBox, a.geo.target + 1, 'g', null, a.geo.entry - 1), red = await seen(inBox, a.geo.entry + 1, 'r', null, a.geo.stop - 1), outside = await tint(2, mid(a.geo.target, a.geo.entry), 'g', Math.max(2, a.geo.x1 - 8));
  ok(green.score > 8, `${tag}: green area between entry and target (rgba ${green.r},${green.g},${green.b},${green.a})`);
  ok(red.score > 8, `${tag}: red area between stop and entry (rgba ${red.r},${red.g},${red.b},${red.a})`);
  ok(!(outside.score > 8), `${tag}: nothing green to the left of the signal candle`);
  ok(a.geo.x1 === await page.evaluate(() => JC.full.ch.timeScale().timeToCoordinate('2026-12-08')), `${tag}: the box starts at the signal candle (12/8) and runs to the right edge`);
  // not a user drawing
  const saved = await page.evaluate(() => { jcDrawSave('SMLX'); return { mem: JSON.stringify(JC.draw.SMLX || []), store: Object.keys(localStorage).filter(k => /draw|jc/i.test(k)).map(k => localStorage.getItem(k)).join('') }; });
  ok(!/3\.6|2\.9|trade|Single Pattern/i.test(saved.mem) && !/Single Pattern/.test(saved.store) && (await page.evaluate(() => (JC.draw.SMLX || []).length)) === 0, `${tag}: the box is not in the user's drawings or in what is saved`);
  // time frames
  for (const tf of ['1h', '3h', '4h', '6h', '12h', 'D', 'W']) {
    await toTf(tf);
    const t = await info(), rows = await page.evaluate(() => JC.full.rows.map(r => r.time));
    const intra = typeof rows[0] === 'number';
    const first = intra ? rows.find(x => dayOf(x) >= '2026-12-08') : rows.filter(x => x <= '2026-12-08').at(-1);
    ok(t && t.start === first && t.texts.length === 3 && t.geo.x1 != null, `${tag}: ${tf}: box present, starts at ${intra ? 'the first bar of the signal day' : 'the candle holding the signal day'} (${intra ? new Date(t.start * 1000).toISOString().slice(5, 16).replace('T', ' ') : t.start})`);
    const g = await seen(t.geo.x1 + 4, mid(t.geo.target, t.geo.entry), 'g');
    ok(g.score > 8, `${tag}: ${tf}: the green area is painted`);
  }
  // zoom and scroll
  await toTf('D');
  const z0 = await info();
  await page.evaluate(() => { const n = JC.full.rows.length; JC.full.ch.timeScale().setVisibleLogicalRange({ from: n - 12, to: n + 2 }); }); await page.waitForTimeout(400);
  const z1 = await info();
  ok(z1.geo.x1 !== z0.geo.x1 && z1.geo.x1 === await page.evaluate(() => JC.full.ch.timeScale().timeToCoordinate('2026-12-08')), `${tag}: zoom: the box follows the candles (left edge ${Math.round(z0.geo.x1)} → ${Math.round(z1.geo.x1)})`);
  const zg = await seen(z1.geo.x1 + 4, mid(z1.geo.target, z1.geo.entry), 'g');
  ok(zg.score > 8, `${tag}: zoom: still painted`);
  await page.evaluate(() => JC.full.ch.timeScale().scrollToPosition(-4, false)); await page.waitForTimeout(300);
  const s1 = await info();
  ok(s1.geo.x1 !== z1.geo.x1 && s1.geo.x1 === await page.evaluate(() => JC.full.ch.timeScale().timeToCoordinate('2026-12-08')), `${tag}: scroll: the box moves with the candles`);
  ok((await page.evaluate(() => (JC.draw.SMLX || []).length)) === 0, `${tag}: zoom, scroll and time frames added nothing to the drawings`);

  // ── sub-$1 price format, Large + CRT, newest signal of two, no signal ──
  await open('TINY'); const t1 = await info();
  ok(t1 && t1.texts.join('|') === 'Target $0.6400|Entry $0.5123|Stop $0.4800' && t1.label === 'Single Pattern Small · 12/8 · Open', `${tag}: under $1: 4 decimals (${t1 && t1.texts})`);
  await open('LRGX'); const l = await info();
  ok(l && l.texts.join('|') === 'Target $56.00|CRT $52.50|Entry $50.00|Stop $48.00' && l.label === 'Single Pattern Large · 12/9 · Open', `${tag}: Large + CRT: 2 decimals, CRT label (${l && l.texts})`);
  ok(l && l.geo.crt != null && l.geo.target < l.geo.crt && l.geo.crt < l.geo.entry, `${tag}: the CRT dashed line sits between entry and target`);
  const crtLine = await seen(l.geo.x1 + 4, l.geo.crt - 2, 'a', null, l.geo.crt + 2), crtIn = await seen(l.geo.x1 + 4, l.geo.crt + 3, 'g', null, l.geo.entry - 3);
  ok(crtLine.score > 265 && crtIn.score > 8, `${tag}: the CRT line is amber and adds no extra shading`);
  await open('BOTHX'); const b = await info();
  ok(b && b.label === 'Single Pattern Large · 12/8 · Working' && b.texts.join('|') === 'Target $22.00|Entry $20.00|Stop $19.00', `${tag}: two rows → the newest signal date wins (${b && b.label})`);
  await open('NONEX');
  ok(await info() === null && await page.evaluate(() => !JC.full.trade) && warns.length === 0, `${tag}: a stock with no Single Pattern row: no box, chart as before`);
  ok(await page.evaluate(() => JC.full.cs.data().length) > 0, `${tag}: ... and its candles are there`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
const only = process.env.ONLY;
if (!only || only === 'cd') await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
if (!only || only === 'ci') await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
if (!only || only === 'wd') await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
if (!only || only === 'wi') await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
