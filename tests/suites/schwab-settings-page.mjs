// STEP 326: the admin-only "Schwab" line in Settings — status text, the Connect / Re-login button, white readable text, nothing for other users. Made-up answers only.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const LOGIN = 'https://login.schwab.test/authorize?state=' + 'b'.repeat(64);

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`, browser = await bt.launch();
  const open = async (status, role = 'admin') => {
    const ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [], fnCalls = []; page.setDefaultTimeout(10000);
    page.on('pageerror', e => errs.push(e.message));
    await ctx.route('https://login.schwab.test/**', r => r.fulfill({ body: '<html>login</html>', contentType: 'text/html' }));
    await page.route('**/*', async route => {
      const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
      if (u.hostname.startsWith('localhost') || ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com'].includes(u.hostname)) return route.continue();
      if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
      if (p.includes('/functions/v1/schwab-auth')) { const body = JSON.parse(route.request().postData() || '{}'); fnCalls.push(body.mode); return route.fulfill({ json: body.mode === 'start' ? { ok: true, url: LOGIN } : status }); }
      if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
      return route.fulfill({ json: m === 'POST' ? [] : [] });
    });
    await page.goto(APP); await page.waitForFunction(() => typeof spaAccountCard === 'function' && typeof getSupabaseAsync === 'function', null, { timeout: 30000 });
    await page.evaluate(role => { document.getElementById('spa-gate')?.remove(); SPA.me = { role, email: 'someone@example.invalid', username: 'someone', first_name: 'A', last_name: 'B', phone: '', referrals: 0 }; document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-settings'); pg.classList.add('active'); pg.style.display = 'block'; spaAccountCard(); }, role);
    return { ctx, page, errs, fnCalls };
  };
  // connected
  let t = await open({ ok: true, configured: true, connected: true, refresh_left_text: '5 d 3 h', last_error: null });
  await t.page.waitForFunction(() => /Connected/.test(document.getElementById('sw-text')?.textContent || ''));
  let info = await t.page.evaluate(() => { const l = document.getElementById('sw-line'), x = document.getElementById('sw-text'), b = document.getElementById('sw-btn'); const lum = c => { const v = c.match(/\d+/g).map(Number).map(n => { n /= 255; return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    const bg = (() => { for (let e = x; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!/rgba\(.*, 0\)|transparent/.test(c)) return c; } return 'rgb(0, 0, 0)'; })(), fg = getComputedStyle(x).color; const a = lum(fg), c = lum(bg);
    let op = 1; for (let e = x; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
    return { line: l.innerText.replace(/\s+/g, ' '), btn: b.textContent, ratio: (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05), op, size: parseFloat(getComputedStyle(x).fontSize), bold: l.querySelector('b').textContent }; });
  ok(/Schwab Connected · re-login due in 5 d 3 h Re-login Schwab$/.test(info.line) && info.btn === 'Re-login Schwab', `${tag}: connected → "${info.line}"`);
  ok(info.ratio >= 7 && info.op === 1 && info.size >= 12, `${tag}: the status text is readable (contrast ${info.ratio.toFixed(1)}:1, opacity ${info.op}, ${info.size}px)`);
  const popup = t.page.waitForEvent('popup');
  await t.page.click('#sw-btn');
  const pop = await popup; await pop.waitForURL(u => String(u) === LOGIN).catch(() => {});
  ok(t.fnCalls.includes('start') && pop.url() === LOGIN, `${tag}: the button asks the server for the login address and opens it (${pop.url().slice(0, 40)}…)`);
  ok(t.fnCalls.filter(m => m !== 'status' && m !== 'start').length === 0 && t.errs.length === 0, `${tag}: only status and start are asked; no page errors${t.errs.length ? ' → ' + t.errs[0] : ''}`);
  await t.ctx.close();
  // not connected, with the last problem
  t = await open({ ok: true, configured: true, connected: false, refresh_left_text: null, last_error: 'Schwab refused it (invalid_grant) — log in again' });
  await t.page.waitForFunction(() => /Not connected/.test(document.getElementById('sw-text')?.textContent || ''));
  info = await t.page.evaluate(() => ({ line: document.getElementById('sw-line').innerText.replace(/\s+/g, ' '), btn: document.getElementById('sw-btn').textContent }));
  ok(/Schwab Not connected — last problem: Schwab refused it \(invalid_grant\) — log in again Connect Schwab$/.test(info.line) && info.btn === 'Connect Schwab', `${tag}: not connected → "${info.line}"`);
  await t.ctx.close();
  // status not available → says so, the button still works
  t = await open({ nope: true });
  await t.page.waitForFunction(() => /not available/.test(document.getElementById('sw-text')?.textContent || ''));
  ok(await t.page.evaluate(() => !!document.getElementById('sw-btn')), `${tag}: when the status cannot be read the line says so and keeps its button`);
  await t.ctx.close();
  // another user: nothing at all
  t = await open({ ok: true, connected: true }, 'user');
  await t.page.waitForTimeout(500);
  ok(await t.page.evaluate(() => !document.getElementById('sw-line')) && t.fnCalls.length === 0, `${tag}: a normal user sees no Schwab line and the server is never asked`);
  await t.ctx.close();
  await browser.close();
}
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', devices['iPhone 13'], 'iphone');
srv.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
