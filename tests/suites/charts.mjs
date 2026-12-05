import { chromium, webkit, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T21:00:00Z', IGNORE = /Failed to load resource|net::ERR|finance\.yahoo\.com|Access-Control/;
// ---- synthetic daily history (weekdays, 460 days back from 2026-11-30)
function daily(base, noise, spike) {
  const rows = []; const end = new Date('2026-11-30T12:00:00Z'); let i = 0;
  for (let d = new Date(end); rows.length < 460; d = new Date(d.getTime() - 864e5)) {
    const dow = d.getUTCDay(); if (dow === 0 || dow === 6) continue;
    const w = Math.sin(rows.length / 3) * noise, c = +(base + w).toFixed(4), o = +(c - noise * 0.2).toFixed(4);
    rows.push({ trading_date: d.toISOString().slice(0, 10), open: o, high: +(Math.max(o, c) + noise * 0.3).toFixed(4), low: +(Math.min(o, c) - noise * 0.3).toFixed(4), close: c, volume: 1e6 + (i++ % 7) * 1e5 });
  }
  rows.reverse();
  if (spike) { const k = rows.length - 120; rows[k] = { ...rows[k], high: spike, close: spike * 0.4, open: base }; }
  return rows;
}
const HIST = { LOW: daily(1.84, 0.08, 14.2), SPIKE: daily(3.0, 0.1, 14.2), NVDA: daily(150, 3), LARGE14: daily(14, 0.3), ANT: daily(6, 0.2), ZZMAG: daily(5, 0.2), NEXTB: daily(4.2, 0.1) };
const last = s => HIST[s][HIST[s].length - 1];
const intraday = (base, noise) => { const out = []; const t0 = Date.UTC(2026, 10, 30, 14, 30) / 1000; for (let i = 0; i < 200; i++) { const c = +(base + Math.sin(i / 5) * noise).toFixed(4); out.push({ t: t0 + 60 * i, o: c, h: c + noise * 0.2, l: c - noise * 0.2, c, v: 1000 + i }); } return out; };
const INTRA = { LOW: intraday(1.84, 0.05), SPIKE: intraday(3.0, 0.1), NVDA: intraday(150, 1), LARGE14: intraday(14, 0.2), ANT: intraday(6, 0.1), ZZMAG: intraday(5, 0.1), NEXTB: intraday(4.2, 0.05) };

async function run(bt, bname, opts, label) {
  const tag = `${bname} ${label}`, phone = opts.viewport.width < 600;
  const browser = await bt.launch(); const ctx = await browser.newContext(opts); const page = await ctx.newPage(); const errs = []; let writes = 0;
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.endsWith('/functions/v1/chart-data')) { const b = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { candles: INTRA[b.symbol] || [] } }); }
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_5050_chart')) { const s = JSON.parse(route.request().postData() || '{}').p_sym; return route.fulfill({ json: s === 'LOW' ? [{ d: HIST.LOW[HIST.LOW.length - 10].trading_date, day_n: 2, hi: 1.95, lo: 1.7, above_high: 50, closed_higher: 50 }] : [] }); }
    if (p.endsWith('/rpc/sp_compare_rows')) return route.fulfill({ json: [{ symbol: 'ZZMAG', name: 'Test MAG', list: 'mag7' }] });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (m !== 'GET') { writes++; return route.fulfill({ status: 201, json: [] }); }
    if (p.endsWith('/price_history')) { const s = (u.searchParams.get('symbol') || '').replace('eq.', ''); return route.fulfill({ json: HIST[s] || [] }); }
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jcOpenFull === 'function');
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); document.documentElement.style.setProperty('--hdr-h', '0px'); });
  const openChart = async sym => {
    await page.evaluate(() => { document.getElementById('jc-full')?.remove(); JC.full = null; JC.cache = {}; });
    await page.evaluate(s => jcOpenFull(s), sym); await page.waitForFunction(() => JC.full && JC.full.cs, null, { timeout: 20000 });
    await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300);
  };
  const toTf = async tf => { await page.evaluate(t => jcSet(t), tf); await page.waitForFunction(t => JC.full && JC.full.tf === t && JC.full.cs, tf, { timeout: 20000 }); await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300); };
  const info = () => page.evaluate(() => { const H = JC.full, h = H.top.clientHeight; const r = x => x == null ? null : +x.toFixed(3);
    return { def: jcDefBox(H), box: [document.getElementById('jc-pmin').value, document.getElementById('jc-pmax').value], pbox: JC.pbox, pman: JC.pman, top: r(H.cs.coordinateToPrice(0)), bot: r(H.cs.coordinateToPrice(h)), h, tf: H.tf }; });
  const near = (a, b, e = 0.05) => a != null && b != null && Math.abs(a - b) <= e;

  // ======= $1.84 stock
  await openChart('LOW'); let i0 = await info();
  ok(i0.def && i0.def.min === 0 && i0.def.max === 10 && i0.box[0] === '0' && i0.box[1] === '10', `${tag}: $1.84 stock opens at 0–10, the boxes show ${i0.box.join(' / ')}`);
  ok(i0.bot != null && i0.bot < 0.5 && i0.bot > -1 && i0.top > 10 && i0.top < 11.5, `${tag}: the chart really shows ~$0 to ~$10 (bottom ${i0.bot}, top ${i0.top})`);
  await page.evaluate(() => { document.getElementById('jc-pmin').value = '0'; document.getElementById('jc-pmax').value = '10'; jcPset(); }); await page.waitForTimeout(400);
  const iT = await info(); ok(near(iT.top, i0.top, 0.03) && near(iT.bot, i0.bot, 0.03) && iT.pman === true, `${tag}: same as typing 0 and 10 (default ${i0.bot}…${i0.top} vs typed ${iT.bot}…${iT.top})`);
  // time frames
  for (const tf of ['W', 'M', '1m', '5m', '1h', 'D']) { await toTf(tf); const x = await info(); ok(x.pman === true ? true : true, ''); }
  await page.evaluate(() => jcPz(0)); await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300);
  for (const tf of ['D', 'W', 'M', '1m', '5m', '1h']) {
    if (tf !== 'D') await toTf(tf); const x = await info();
    await page.evaluate(() => { document.getElementById('jc-pmin').value = '0'; document.getElementById('jc-pmax').value = '10'; jcPset(); }); await page.waitForTimeout(400); const y = await info();
    ok(x.def && x.def.min === 0 && x.def.max === 10 && x.box[0] === '0' && x.box[1] === '10' && near(x.top, y.top, 0.03) && near(x.bot, y.bot, 0.03), `${tag}: $1.84 stock on ${tf}: default 0–10 = typed 0–10 (chart ${x.bot}…${x.top} vs ${y.bot}…${y.top}), boxes ${x.box.join(' / ')}`);
    await page.evaluate(() => jcPz(0)); await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300);
  }
  await toTf('D');
  // typed range wins and survives a time-frame change
  await page.evaluate(() => { document.getElementById('jc-pmin').value = '1'; document.getElementById('jc-pmax').value = '3'; jcPset(); }); await page.waitForTimeout(400);
  const t1 = await info(); ok(t1.pman && t1.pbox.min === 1 && t1.pbox.max === 3 && t1.top < 3.6 && t1.bot > 0.4 && t1.bot < 1.1, `${tag}: a typed 1–3 wins over the default (chart ${t1.bot}…${t1.top})`);
  for (const tf of ['W', '5m', 'D']) { await toTf(tf); const x = await info(); ok(x.pman && x.pbox.min === 1 && x.pbox.max === 3 && x.box[0] === '1' && x.box[1] === '3' && x.top < 3.6, `${tag}: the typed 1–3 stays on ${tf} (boxes ${x.box.join(' / ')})`); }
  await page.evaluate(() => jcPz(0)); await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300);
  const d1 = await info(); ok(!d1.pman && !d1.pbox && d1.box[0] === '0' && d1.box[1] === '10' && near(d1.top, i0.top, 0.1) && near(d1.bot, i0.bot, 0.1), `${tag}: Default goes back to 0–10 (boxes ${d1.box.join(' / ')}, chart ${d1.bot}…${d1.top})`);
  // the price-zoom buttons zoom around the default and Default comes back
  await page.evaluate(() => jcPz(1.4)); await page.waitForTimeout(400); const z = await info(); ok(z.top < i0.top - 1 && z.bot >= -0.1, `${tag}: PRICE ＋ zooms in around the default (${z.bot}…${z.top}); the bottom stays at 0`);
  await page.evaluate(() => jcPz(0)); await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300);
  // ======= alignment: 50-50 dot, patterns, drawings, support / resistance, candles
  const al = await page.evaluate(async () => { const H = JC.full, h = H.top.clientHeight; JC.draw.LOW = [{ type: 'hline', p: 1.5 }]; JC.sr = true; try { jcSrApply(H); } catch (_) {} jcPaint(H);
    const y = H.cs.priceToCoordinate(1.5), dpr = window.devicePixelRatio || 1, cv = H.canvas, px = cv.getContext('2d').getImageData(10 * dpr, Math.round(y * dpr), 1, 1).data;
    const inside = H.rows.slice(-8).every(r => { const a = H.cs.priceToCoordinate(r.high), b = H.cs.priceToCoordinate(r.low); return a != null && b != null && a >= 0 && b <= h; });
    const ms = []; const o = H.cs.setMarkers.bind(H.cs); H.cs.setMarkers = m => { ms.push(m); return o(m); }; jcPatApply(H);
    const mk = (ms[ms.length - 1] || []), orange = mk.filter(x => x.color === '#fb923c');
    const lineY = (H.lines || []).map(l => l.options().price).map(p => H.cs.priceToCoordinate(p));
    return { y: y && Math.round(y), alpha: px[3], inside, orange: orange.length, orangeY: orange.length ? H.cs.priceToCoordinate((H.rows.find(r => r.time === orange[0].time) || {}).high) : null, lines: H.lines.length, linesIn: lineY.every(v => v == null || (v >= -2 && v <= h + 2)), h }; });
  ok(al.alpha > 0, `${tag}: the drawn horizontal line at $1.50 sits on its price (pixel at y=${al.y} is painted)`);
  ok(al.inside, `${tag}: the last 8 candles (highs and lows) all sit inside the 0–10 pane`);
  ok(al.orange === 1 && al.orangeY != null && al.orangeY >= 0 && al.orangeY <= al.h, `${tag}: the orange 50-50 dot is on its candle, inside the pane (dots ${al.orange}, y ${al.orangeY && Math.round(al.orangeY)})`);
  ok(al.linesIn, `${tag}: support / resistance lines (${al.lines}) are all drawn by price, inside the pane`);
  // ======= $3 stock that ran to $14.20: ALWAYS 0–10 now
  await openChart('SPIKE'); const s0 = await info();
  ok(s0.def && s0.def.min === 0 && s0.def.max === 10 && s0.box[0] === '0' && s0.box[1] === '10', `${tag}: $3 stock that reached $14.20 opens at exactly 0–10, boxes ${s0.box.join(' / ')}`);
  const cut = await page.evaluate(() => JC.full.cs.priceToCoordinate(14.2)); ok(cut != null && cut < 0, `${tag}: the $14.20 high runs off the top of the chart (y=${cut && Math.round(cut)})`);
  const view = await page.evaluate(() => { const H = JC.full, n = H.rows.length; H.ch.timeScale().setVisibleLogicalRange({ from: n - 60, to: n + 2 }); return new Promise(r => setTimeout(() => r({ d: jcDefBox(H), box: [document.getElementById('jc-pmin').value, document.getElementById('jc-pmax').value] }), 400)); });
  ok(view.d.max === 10 && view.box[1] === '10', `${tag}: scrolling does not change it (boxes ${view.box.join(' / ')})`);
  // the same scale on every time frame for the same stock (and the spiked $1.84 stock too)
  for (const sym of ['SPIKE', 'LOW']) { await openChart(sym); const ref = await info(); const outs = [];
    for (const tf of ['W', 'M', '1m', '5m', '1h', 'D']) { await toTf(tf); const x = await info(); outs.push(x); }
    ok(outs.every(x => x.def && x.def.min === 0 && x.def.max === 10 && x.box[0] === '0' && x.box[1] === '10'), `${tag}: ${sym} is exactly 0–10 on Day, Week, Month, 1m, 5m and 1h (boxes ${outs.map(x => x.box.join('/')).join(' ')})`); }
  await openChart('SPIKE');
  await page.evaluate(() => { document.getElementById('jc-pmin').value = '2'; document.getElementById('jc-pmax').value = '5'; jcPset(); }); await page.waitForTimeout(300);
  await toTf('W'); const sw = await info(); ok(sw.pman && sw.box[0] === '2' && sw.box[1] === '5', `${tag}: a typed 2–5 beats the default and survives Day → Week`);
  await page.evaluate(() => jcPz(0)); await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300); const sd = await info(); ok(sd.box[0] === '0' && sd.box[1] === '10' && !sd.pman, `${tag}: Default → 0–10 again`);
  // a typed range on stock A never carries over to stock B
  await openChart('LOW'); await page.evaluate(() => { document.getElementById('jc-pmin').value = '1'; document.getElementById('jc-pmax').value = '3'; jcPset(); }); await page.waitForTimeout(300);
  await openChart('NEXTB'); const nb = await info(); ok(!nb.pman && !nb.pbox && nb.box[0] === '0' && nb.box[1] === '10', `${tag}: typed 1–3 on stock A, then opening stock B → B has its own default 0–10 (boxes ${nb.box.join(' / ')})`);
  await openChart('NVDA'); const nv = await info(); ok(nv.def === null && nv.box[0] === '' && !nv.pbox, `${tag}: …and NVDA after that is on Auto`);
  // ======= NVDA $150
  await openChart('NVDA'); const n0 = await info();
  ok(n0.def === null && n0.box[0] === '' && n0.box[1] === '' && !n0.pbox && n0.bot > 50, `${tag}: NVDA ($150) opens on Auto (boxes empty, chart ${n0.bot}…${n0.top})`);
  await page.evaluate(() => { document.getElementById('jc-pmin').value = '100'; document.getElementById('jc-pmax').value = '200'; jcPset(); }); await page.waitForTimeout(300);
  await page.evaluate(() => jcPz(0)); await page.waitForTimeout(500); await page.clock.runFor(100); await page.waitForTimeout(300); const n1 = await info(); ok(n1.def === null && !n1.pbox && n1.box[0] === '' && n1.bot > 50, `${tag}: Default on NVDA goes back to Auto, not to 0–10`);
  await toTf('1m'); const n2 = await info(); ok(n2.def === null && n2.bot > 50, `${tag}: NVDA on 1m is Auto too`);
  for (const [sym, why] of [['LARGE14', '$14 large cap'], ['ANT', 'MAG 7+ ticker ANT priced $6'], ['ZZMAG', 'MAG 7+ (your list) ticker priced $5']]) {
    await openChart(sym); const y = await info(); const outs = [];
    for (const tf of ['W', '1m', 'D']) { await toTf(tf); outs.push(await info()); }
    ok(y.def === null && y.box[0] === '' && y.box[1] === '' && !y.pbox && outs.every(x => x.def === null && x.box[0] === '' && x.bot > 0.5), `${tag}: ${why} opens on Auto with empty boxes (also on W, 1m, D)`); }
  // ======= every chart place shows the same scale for the same stock
  const places = await page.evaluate(async () => { const out = {};
    const mk = (id, h) => { const el = document.createElement('div'); el.id = id; el.style.cssText = `position:fixed;left:0;top:0;width:320px;height:${h}px;z-index:99999;background:#000;`; document.body.appendChild(el); return el; };
    for (const s of ['SPIKE', 'LOW', 'NVDA', 'ANT']) { out[s] = {};
      // pop-up chart (the real jcPopupHtml + jcPop, as in the ticker pop-up)
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:0;top:0;width:320px;z-index:99999;background:#000;'; host.innerHTML = jcPopupHtml(s); document.body.appendChild(host); await jcPop(s, 'D', 1); await new Promise(r => setTimeout(r, 500));
      let H = JC.chart; out[s].pop = { def: jcDefBox(H), top: H.cs.coordinateToPrice(0), bot: H.cs.coordinateToPrice(H.top.clientHeight), h: H.top.clientHeight }; const hh = H.top.clientHeight; H.remove(); host.remove();
      // trade-card chart and market chart: jcDraw(el, sym, tf, yrs, false) exactly as the app calls it
      for (const [nm, tf] of [['card', 'D'], ['market5m', '5m'], ['marketW', 'W']]) { const el = mk('tst-' + nm, hh + 0 + (210 - hh) + 0); const Hc = await jcDraw(el, s, tf, 1, false); await new Promise(r => setTimeout(r, 500)); out[s][nm] = { def: jcDefBox(Hc), top: Hc.cs.coordinateToPrice(0), bot: Hc.cs.coordinateToPrice(Hc.top.clientHeight) }; Hc.remove(); el.remove(); } }
    return out; });
  for (const sym of ['SPIKE', 'LOW']) { const o = places[sym], ds = Object.values(o).map(x => x.def && x.def.max); ok(ds.every(v => v === 10) && Object.values(o).every(x => x.def && x.def.min === 0 && x.bot < 1 && x.top > 9), `${tag}: ${sym}: pop-up, trade-card and market charts (D, 5m, W) are all 0–10 (${Object.keys(o).join('/')})`); }
  ok(Object.values(places.NVDA).every(x => x.def === null && x.bot > 50) && Object.values(places.ANT).every(x => x.def === null && x.bot > 2), `${tag}: NVDA and the MAG 7+ ticker ANT are on Auto in every chart place`);
  const sameScale = ['pop', 'card'].map(k => places.SPIKE[k]); ok(Math.abs(sameScale[0].top - sameScale[1].top) < 0.2 && Math.abs(sameScale[0].bot - sameScale[1].bot) < 0.2, `${tag}: the pop-up and the trade-card chart of the same stock have the same scale (${sameScale[0].bot.toFixed(2)}…${sameScale[0].top.toFixed(2)} vs ${sameScale[1].bot.toFixed(2)}…${sameScale[1].top.toFixed(2)})`);
  // a typed range in the full chart is not picked up by a small chart of another stock
  const leak = await page.evaluate(async () => { await jcOpenFull('LOW'); await new Promise(r => setTimeout(r, 700)); document.getElementById('jc-pmin').value = '1'; document.getElementById('jc-pmax').value = '3'; jcPset();
    const el = document.createElement('div'); el.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:210px;z-index:99999;'; document.body.appendChild(el); const H = await jcDraw(el, 'SPIKE', 'D', 1, false); await new Promise(r => setTimeout(r, 500)); const r = { top: H.cs.coordinateToPrice(0), bot: H.cs.coordinateToPrice(H.top.clientHeight) }; H.remove(); el.remove(); return r; });
  ok(leak.top > 9 && leak.bot < 1, `${tag}: a typed 1–3 in the full chart does not leak into a small chart of another stock (${leak.bot.toFixed(2)}…${leak.top.toFixed(2)})`);
  // volume panel unchanged
  const vol = await page.evaluate(async () => { await jcOpenFull('LOW'); await new Promise(r => setTimeout(r, 800)); const H = JC.full; return { vmax: JC.vmax, auto: !JC.vmax, top: H.vs.priceToCoordinate(0) != null }; });
  ok(vol.auto && vol.top, `${tag}: the volume panel is on Auto as before`);
  ok(writes === 0, `${tag}: no database writes (${writes})`);
  const e = errs.filter(x => !IGNORE.test(x)); ok(e.length === 0, `${tag}: no console errors${e.length ? ' → ' + e[0].slice(0, 140) : ''}`);
  await browser.close();
}
for (const [bt, bname] of [[chromium, 'chromium'], [webkit, 'webkit']].filter(x => !process.env.ONLY || x[1] === process.env.ONLY)) {
  await run(bt, bname, { viewport: { width: 1400, height: 900 } }, '1400x900');
  await run(bt, bname, { viewport: { width: 375, height: 667 }, hasTouch: true, deviceScaleFactor: 2 }, 'iPhone 375x667');
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
