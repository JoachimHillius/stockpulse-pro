// Chart: 3 / 4 / 6 / 12 hour candles built from the 1-hour bars (pre-market and after-hours included), anchored at 4:00 AM New York time.
// Made-up bars only; winter AND summer time; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };

// ---- 1-hour bars like Yahoo sends them with pre/post: 4:00 … 9:00, then 9:30 … 15:30, then 16:00 … 19:00 (New York time), for a winter and a summer day
const SLOTS = [[4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [9, 30], [10, 30], [11, 30], [12, 30], [13, 30], [14, 30], [15, 30], [16, 0], [17, 0], [18, 0], [19, 0]];
const DAYS = [['2026-12-08', 5], ['2026-12-09', 5], ['2026-07-14', 4], ['2026-07-15', 4]];   // [date, hours New York is behind UTC: EST 5, EDT 4]
const RAW = [];   // { t (real UTC seconds), et: 'YYYY-MM-DD HH:MM', o, h, l, c, v }
let n = 0;
for (const [d, off] of DAYS) for (const [h, m] of SLOTS) {
  const o = 100 + n, t = Date.parse(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`) / 1000 + off * 3600;
  RAW.push({ t, et: `${d} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, o, h: o + 2 + (n % 3), l: o - 1 - (n % 2), c: o + 0.5, v: 1000 + n * 10 }); n++;
}
// independent reference: bucket by New York wall-clock minutes since 4:00 AM (does not use the app's function)
function reference(hours) {
  const out = new Map();
  for (const r of RAW) {
    const [d, hm] = r.et.split(' '), mins = +hm.slice(0, 2) * 60 + +hm.slice(3), k = Math.floor((mins - 240) / (hours * 60));
    const start = 240 + k * hours * 60, label = `${d} ${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`;
    const b = out.get(label);
    if (!b) out.set(label, { label, open: r.o, high: r.h, low: r.l, close: r.c, value: r.v, bars: 1 });
    else { b.high = Math.max(b.high, r.h); b.low = Math.min(b.low, r.l); b.close = r.c; b.value += r.v; b.bars++; }
  }
  return [...out.values()];
}
const label = sec => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ');

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`, phone = (ctxOpts.viewport?.width || 1280) < 600;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [], warns = [], asked = [];
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'warning' && /\[patterns\]|\[chart/.test(m.text())) warns.push(m.text()); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (u.hostname === 'unpkg.com' || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.endsWith('/functions/v1/chart-data')) { const b = JSON.parse(route.request().postData() || '{}'); asked.push(b.interval); return route.fulfill({ json: { candles: b.interval === '1h' ? RAW.map(r => ({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })) : [] } }); }
    if (p.includes('/functions/v1/') || p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (route.request().method() !== 'GET') return route.fulfill({ status: 201, json: [] });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date('2026-12-10T15:00:00Z') });
  await page.goto(APP); await page.waitForFunction(() => typeof jcOpenFull === 'function');
  await page.clock.resume();
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); document.documentElement.style.setProperty('--hdr-h', '0px'); });
  await page.evaluate(() => { JC.pat = 'all'; _jcPopTf = '1h'; jcOpenFull('HRLY'); });
  await page.waitForFunction(() => JC.full && JC.full.cs, null, { timeout: 20000 });
  const toTf = async tf => { await page.evaluate(t => jcSet(t), tf); await page.waitForFunction(t => JC.full && JC.full.tf === t && JC.full.cs, tf, { timeout: 20000 }); await page.waitForTimeout(300); };

  // buttons
  const btns = await page.evaluate(() => [...document.querySelectorAll('#jc-full .fbtn')].map(b => b.innerText.trim()));
  const i1 = btns.indexOf('1 hour');
  ok(btns.slice(i1, i1 + 6).join('|') === '1 hour|3 hour|4 hour|6 hour|12 hour|Day', `${tag}: buttons 1 hour | 3 hour | 4 hour | 6 hour | 12 hour | Day (${btns.join(', ')})`);
  const fit = await page.evaluate(() => { const vw = document.documentElement.clientWidth; return { over: document.documentElement.scrollWidth - vw, cut: [...document.querySelectorAll('#jc-full .fbtn')].filter(b => ['3 hour', '4 hour', '6 hour', '12 hour'].includes(b.innerText.trim())).filter(b => { const r = b.getBoundingClientRect(); return r.right > vw + 1 || r.left < -1 || r.width < 10; }).length }; });
  // on a phone the time-frame row is a swipe strip (by design): the page itself must not scroll sideways, and a real tap on "6 hour" must work
  ok(fit.over <= 1 && (phone || fit.cut === 0), `${tag}: ${phone ? 'the time-frame strip swipes, the page does not scroll sideways' : 'the four new buttons are fully on screen'}`);
  await page.locator('#jc-full .fbtn', { hasText: /^6 hour$/ }).click();
  await page.waitForFunction(() => JC.full && JC.full.tf === '6h' && JC.full.cs, null, { timeout: 20000 });
  ok(await page.evaluate(() => document.querySelector('#jc-full .fbtn.active').innerText.trim()) === '6 hour', `${tag}: a real click on "6 hour" switches the chart and highlights the button`);
  await page.waitForTimeout(800);
  const askedAtOpen = asked.filter(i => i === '1h').length;
  // candles for every new time frame, against the independent reference
  for (const [tf, hours] of [['3h', 3], ['4h', 4], ['6h', 6], ['12h', 12]]) {
    await toTf(tf);
    const got = await page.evaluate(() => JC.full.rows.map(r => ({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close, value: r.value })));
    const want = reference(hours);
    const same = got.length === want.length && want.every((w, i) => label(got[i].time) === w.label && got[i].open === w.open && got[i].high === w.high && got[i].low === w.low && got[i].close === w.close && got[i].value === w.value);
    ok(same, `${tag}: ${tf}: ${got.length} candles, OHLC + volume + start times match the 1-hour bars (${want.slice(0, 2).map(w => w.label.slice(5) + ' ×' + w.bars).join(', ')} …)`);
    const starts = got.map(r => label(r.time)), winter = starts.filter(s => s.startsWith('2026-12')), summer = starts.filter(s => s.startsWith('2026-07'));
    ok(winter.length && summer.length && winter[0].endsWith('04:00') && summer[0].endsWith('04:00') && starts.every(s => (+s.slice(11, 13) - 4) % hours === 0 && s.endsWith(':00')), `${tag}: ${tf}: every candle starts on the 4:00 AM grid in winter (${winter[0].slice(11)}) and summer (${summer[0].slice(11)}) time`);
  }
  // exact content of one day: 4h = 4:00–8:00 (4 bars), 8:00–12:00 (5), 12:00–16:00 (4), 16:00–20:00 (4); 12h = 4:00–16:00 (13) + 16:00–4:00 (4)
  ok(JSON.stringify(reference(4).slice(0, 4).map(b => b.bars)) === '[4,5,4,4]' && JSON.stringify(reference(12).slice(0, 2).map(b => b.bars)) === '[13,4]', `${tag}: reference check: 4h = 4/5/4/4 bars, 12h = 13 + 4 bars per day`);
  // the 1-hour chart is unchanged, and all of it came from ONE 1-hour request (same data source, same cache)
  await toTf('1h');
  ok(await page.evaluate(() => JC.full.rows.length) === RAW.length && !asked.some(i => /^(3|4|6|12)h$/.test(i)) && asked.filter(i => i === '1h').length === askedAtOpen, `${tag}: 1 hour unchanged (${RAW.length} bars); chart-data was asked only for 1h, and switching through 3h / 4h / 6h / 12h and back asked for nothing new (${askedAtOpen} 1-hour request(s) at opening, ${asked.filter(i => i === '1h').length} in the end)`);

  // moving averages, drawings and patterns on a new time frame
  await toTf('4h');
  const ma = await page.evaluate(() => { const H = JC.full; return { has: Object.keys(H.ma).length, three: jcSma(H.all, 3, H.start).length, vis: JC.ma[3] }; });
  ok(ma.has === 6 && ma.three > 0 && ma.vis, `${tag}: 4h: moving averages exist (${ma.has} lines, the 3-average has ${ma.three} points)`);
  await page.evaluate(() => { JC.ma[3] = 0; JC.full.ma[3].applyOptions({ visible: false }); JC.ma[3] = 1; JC.full.ma[3].applyOptions({ visible: true }); });
  const before = await page.evaluate(() => (JC.draw.HRLY || []).length);
  await page.evaluate(() => { JC.tool = 'hline'; jcToolApply(); });
  const box = await page.locator('#jc-full-box .jc-top').boundingBox();
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5); await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ n: (JC.draw.HRLY || []).length, type: (JC.draw.HRLY || []).at(-1)?.type, p: (JC.draw.HRLY || []).at(-1)?.p }));
  ok(after.n === before + 1 && after.type === 'hline' && Number.isFinite(after.p), `${tag}: 4h: a horizontal line can be drawn (${before} → ${after.n} drawings, at ${after.p?.toFixed?.(2)})`);
  await page.evaluate(() => { JC.tool = null; jcToolApply(); jcPaint(JC.full); });
  const inked = await page.evaluate(() => { const c = JC.full.canvas, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; });
  ok(inked, `${tag}: 4h: the drawing is painted on the chart`);
  await toTf('12h');
  ok(await page.evaluate(() => (JC.draw.HRLY || []).length) === after.n && await page.evaluate(() => { jcPaint(JC.full); return true; }), `${tag}: the drawing is still there on 12h`);
  const pat = await page.evaluate(() => { jcPatApply(JC.full); return { list: Array.isArray(JC.full.allPats), n: JC.full.allPats.length }; });
  ok(pat.list && warns.length === 0, `${tag}: patterns run on the new time frames (${pat.n} found on 12h, no warnings)`);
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
