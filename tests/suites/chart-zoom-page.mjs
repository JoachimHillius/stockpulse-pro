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
const U1 = SESSION.user.id;
// a real 1200x800 picture (opaque, with a gradient), built here with checksums so every browser decodes it
import zlib from 'node:zlib';
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
const W = 1200, H = 800, ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
const raw = Buffer.alloc((W * 4 + 1) * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = y * (W * 4 + 1) + 1 + x * 4; raw[o] = x % 256; raw[o + 1] = y % 256; raw[o + 2] = 120; raw[o + 3] = 255; }
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
const row = (n, o = {}) => ({ id: 'id-' + n, user_id: U1, title: 'Chart ' + n, notes: 'note ' + n, tags: [], file_path: `${U1}/f${n}.png`, width: W, height: H, created_at: `2026-12-0${n}T10:00:00Z`, ...o });

async function run(bt, bname) {
  const tag = `${bname}/desktop`;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage(), errs = [], reqs = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); localStorage.setItem('jr_ex_open', '1'); } catch (_) {} }, SESSION);
  await page.route('**/*', async route => {
    const rq = route.request(), u = new URL(rq.url()), p = u.pathname, m = rq.method();
    if (u.protocol === 'blob:' || u.protocol === 'data:' || u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    reqs.push(m + ' ' + p + u.search);
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rest/v1/chart_examples') && m === 'GET') return route.fulfill({ json: [row(1), row(3), row(2)].sort((a, b) => b.created_at.localeCompare(a.created_at)) });
    if (p.includes('/storage/v1/object/sign/chart-examples') && m === 'POST') { const b = JSON.parse(rq.postData()); return route.fulfill({ json: b.paths.map(pt => ({ path: pt, error: null, signedURL: `/object/sign/chart-examples/${pt}?token=short-lived` })) }); }
    if (p.includes('/storage/v1/object/sign/chart-examples/') && m === 'GET') return route.fulfill({ body: PNG, contentType: 'image/png' });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof exLoad === 'function' && typeof jrInit === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); });
  await page.waitForTimeout(900);
  const wait = ms => page.waitForTimeout(ms);
  const open = async () => { await page.evaluate(() => { document.querySelector('#jr-ex .ex-tile').click(); }); await page.waitForFunction(() => { const i = document.querySelector('#ex-viewer .ex-img'); return i && i.complete && i.naturalWidth > 0; }); await wait(100); };
  const state = () => page.evaluate(() => { const st = document.querySelector('#ex-viewer .ex-stage').getBoundingClientRect(), im = document.querySelector('#ex-viewer .ex-img').getBoundingClientRect(); return { zoom: EX.zoom, panX: EX.panX, panY: EX.panY, label: document.querySelector('#ex-viewer .ex-zl').textContent, tf: document.querySelector('#ex-viewer .ex-img').style.transform, tr: document.querySelector('#ex-viewer .ex-img').style.transition, st: { l: st.left, r: st.right, t: st.top, b: st.bottom, cx: st.left + st.width / 2, cy: st.top + st.height / 2 }, im: { l: im.left, r: im.right, t: im.top, b: im.bottom, w: im.width, h: im.height }, open: !!document.getElementById('ex-viewer') }; });
  const frac = (s, x, y) => ({ fx: (x - s.im.l) / s.im.w, fy: (y - s.im.t) / s.im.h });   // where a screen point sits on the picture, 0..1
  const near = (a, b, t) => Math.abs(a - b) <= t;

  await open();
  let s0 = await state();
  ok(s0.zoom === 1 && /scale\(1\)/.test(s0.tf) && s0.label === '100%', `${tag}: the viewer opens fitted (${s0.label})`);
  const src = await page.evaluate(() => document.querySelector('#ex-viewer .ex-img').getAttribute('src'));
  ok(/\/object\/sign\/chart-examples\/.+\/f\d\.png\?token=[^&]+$/.test(src) && !/[?&](width|height|resize|quality|format)=/.test(src), `${tag}: the original file is shown (no resized or thumbnail address)`);
  ok(await page.evaluate(() => document.querySelector('#ex-viewer .ex-img').naturalWidth === 1200), `${tag}: it is the full 1200 px picture`);

  // click → 3× centred on the spot
  const px = s0.im.l + s0.im.w * 0.6, py = s0.im.t + s0.im.h * 0.45, f0 = frac(s0, px, py);
  await page.mouse.click(px, py); await wait(60);
  const mid = await state(); ok(/150ms/.test(mid.tr), `${tag}: zooming is animated (~150 ms)`);
  await wait(260);
  const s1 = await state(), f1 = frac(s1, s1.st.cx, s1.st.cy);
  ok(s1.zoom === 3 && /scale\(3\)/.test(s1.tf) && s1.label === '300%', `${tag}: one click zooms to 3× (${s1.label})`);
  ok(near(f1.fx, f0.fx, 0.01) && near(f1.fy, f0.fy, 0.01), `${tag}: the clicked spot (${f0.fx.toFixed(3)}, ${f0.fy.toFixed(3)}) is now in the middle (${f1.fx.toFixed(3)}, ${f1.fy.toFixed(3)})`);
  ok(near(s1.im.w, s0.im.w * 3, 2), `${tag}: the picture is 3× as wide on screen`);
  // click again → fit
  await page.mouse.click(s1.st.cx, s1.st.cy); await wait(300);
  const s2 = await state(); ok(s2.zoom === 1 && s2.panX === 0 && s2.panY === 0 && near(s2.im.w, s0.im.w, 1), `${tag}: a second click goes back to fit`);
  // Esc → fit first, then close
  await page.mouse.click(px, py); await wait(300); await page.keyboard.press('Escape'); await wait(300);
  const s3 = await state(); ok(s3.open && s3.zoom === 1, `${tag}: Esc while zoomed goes back to fit and keeps the viewer open`);
  await page.keyboard.press('Escape'); ok(await page.evaluate(() => !document.getElementById('ex-viewer')), `${tag}: Esc at fit closes the viewer`);

  // corner click: clamped, no gap inside the frame
  await open(); s0 = await state();
  await page.mouse.click(s0.im.l + 4, s0.im.t + 4); await wait(320);
  let c = await state();
  ok(c.zoom === 3 && c.im.l <= c.st.l + 1 && c.im.t <= c.st.t + 1 && c.im.r >= c.st.r - 1 && c.im.b >= c.st.b - 1, `${tag}: clicking a corner is clamped: the picture still fills the frame`);
  ok(near(c.im.l, c.st.l, 1.5) && near(c.im.t, c.st.t, 1.5), `${tag}: ...and its top-left corner sits in the frame's corner`);
  await page.mouse.click(c.st.cx, c.st.cy); await wait(300);

  // drag pans (and is not a click)
  await page.mouse.click(s0.im.l + s0.im.w * 0.5, s0.im.t + s0.im.h * 0.5); await wait(300);
  const d0 = await state();
  await page.mouse.move(d0.st.cx, d0.st.cy); await page.mouse.down(); await page.mouse.move(d0.st.cx + 30, d0.st.cy + 20, { steps: 4 }); await page.mouse.move(d0.st.cx + 60, d0.st.cy + 40, { steps: 4 }); await page.mouse.up(); await wait(100);
  const d1 = await state();
  ok(d1.zoom === 3 && near(d1.panX - d0.panX, 60, 2) && near(d1.panY - d0.panY, 40, 2), `${tag}: dragging pans the picture with the mouse (${d1.panX - d0.panX}, ${d1.panY - d0.panY}) and does not toggle the zoom`);
  await page.mouse.move(d1.st.cx, d1.st.cy); await page.mouse.down(); await page.mouse.move(d1.st.cx + 3000, d1.st.cy + 3000, { steps: 8 }); await page.mouse.up(); await wait(100);
  const d2 = await state(); ok(near(d2.im.l, d2.st.l, 1.5) && near(d2.im.t, d2.st.t, 1.5) && d2.zoom === 3, `${tag}: dragging far stops at the edges (picture edge meets the frame edge)`);
  await page.mouse.move(d2.st.cx, d2.st.cy); await page.mouse.down(); await page.mouse.move(d2.st.cx - 3000, d2.st.cy - 3000, { steps: 8 }); await page.mouse.up(); await wait(100);
  const d3 = await state(); ok(near(d3.im.r, d3.st.r, 1.5) && near(d3.im.b, d3.st.b, 1.5), `${tag}: ...also on the opposite side`);
  await page.keyboard.press('Escape'); await wait(300);

  // + / − steps
  const lab = async () => (await state()).label, btn = t => page.locator('#ex-viewer .jr-btn.sm', { hasText: new RegExp('^' + t + '$') }).first();
  await btn('\\+').click(); await wait(250); const a1 = await lab();
  await btn('\\+').click(); await wait(250); const a2 = await lab();
  await btn('\\+').click(); await wait(250); const a3 = await lab();
  await btn('−').click(); await wait(250); const a4 = await lab();
  await btn('−').click(); await wait(250); const a5 = await lab();
  await btn('−').click(); await wait(250); const a6 = await lab();
  ok([a1, a2, a3, a4, a5, a6].join() === '200%,300%,300%,200%,100%,100%', `${tag}: + / − step 1× → 2× → 3× and back, and stop at the ends (${[a1, a2, a3, a4, a5, a6]})`);
  await btn('\\+').click(); await wait(250); await page.keyboard.press('0'); await wait(250); ok((await state()).zoom === 1, `${tag}: 0 and Fit go back to fit`);
  await page.keyboard.press('='); await wait(250); ok((await state()).zoom === 2, `${tag}: the + key steps in`); await page.keyboard.press('-'); await wait(250); ok((await state()).zoom === 1, `${tag}: the − key steps out`);

  // wheel around the cursor
  const w0 = await state(), wx = w0.im.l + w0.im.w * 0.55, wy = w0.im.t + w0.im.h * 0.5, wf = frac(w0, wx, wy);
  await page.mouse.move(wx, wy); await page.mouse.wheel(0, -120); await wait(350);
  const w1 = await state(), wf1 = frac(w1, wx, wy);
  ok(w1.zoom === 2 && near(wf1.fx, wf.fx, 0.01) && near(wf1.fy, wf.fy, 0.01), `${tag}: wheel up zooms to 2× and keeps the spot under the cursor`);
  await page.mouse.wheel(0, -120); await page.mouse.wheel(0, -120); await wait(350);   // a quick burst is one gesture = one step
  const w2 = await state(); ok(w2.zoom === 3, `${tag}: a burst of wheel events is one step (2× → 3×)`);
  await page.mouse.wheel(0, 120); await wait(350); ok((await state()).zoom === 2, `${tag}: wheel down steps out`);
  await page.mouse.wheel(0, 120); await wait(350); const w4 = await state(); ok(w4.zoom === 1 && w4.panX === 0, `${tag}: and back to fit`);

  // prev / next resets to fit; title and notes stay
  await page.mouse.click(s0.im.l + s0.im.w * 0.4, s0.im.t + s0.im.h * 0.4); await wait(300);
  const t0 = await page.evaluate(() => document.querySelector('#ex-viewer .ex-vt').value);
  await page.keyboard.press('ArrowRight'); await wait(400);
  const n1 = await state(); ok(n1.zoom === 1 && n1.panX === 0 && /scale\(1\)/.test(n1.tf), `${tag}: next image starts at fit`);
  ok(await page.evaluate(t => document.querySelector('#ex-viewer .ex-vt').value !== t && /^note /.test(document.querySelector('#ex-viewer .ex-vn').value), t0), `${tag}: the next image shows its own title and notes`);
  await page.locator('#ex-viewer .ex-img').click(); await wait(300); ok((await state()).zoom === 3, `${tag}: the next image zooms too`);
  await page.locator('#ex-viewer .ex-prev').click(); await wait(400); ok((await state()).zoom === 1, `${tag}: previous image starts at fit`);
  await page.keyboard.press('Escape');

  // the same viewer in the scanner's pop-up
  await page.evaluate(() => exPopupOpen()); await wait(700);
  await page.evaluate(() => document.querySelector('#ex-pop .ex-tile').click()); await page.waitForFunction(() => { const i = document.querySelector('#ex-viewer .ex-img'); return i && i.complete && i.naturalWidth > 0; }); await wait(100);
  const q0 = await state(); await page.mouse.click(q0.im.l + q0.im.w * 0.5, q0.im.t + q0.im.h * 0.5); await wait(320);
  ok((await state()).zoom === 3, `${tag}: click-to-zoom works in the 📊 Charts / Library pop-up too`);

  ok(!reqs.some(r => r.includes('/object/public/')), `${tag}: no public picture addresses`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 140) : ''}`);
  await browser.close();
}
await run(chromium, 'chromium');
await run(webkit, 'webkit');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
