// STEP 297: the Scan window's top bar with the longer "📊 Charts / Library" button — nothing overlaps or runs out of the window at any width, in the window and in the pop-out.
// Fake Supabase routes, made-up data, no real keys.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const bar = () => {
  const b = document.querySelector('#jr-eod [data-eod-drag]'); if (!b) return null;
  const vis = [...b.querySelectorAll('button')].filter(x => x.offsetParent !== null).map(x => ({ t: x.textContent.trim(), r: x.getBoundingClientRect() }));
  const B = b.getBoundingClientRect(), win = document.querySelector('#jr-eod > div'), overlaps = [];
  for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
    const a = vis[i].r, c = vis[j].r, w = Math.min(a.right, c.right) - Math.max(a.left, c.left), h = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
    if (w > 1 && h > 1) overlaps.push(vis[i].t + ' / ' + vis[j].t);
  }
  const lib = vis.find(x => x.t === '📊 Charts / Library');
  return { n: vis.length, overlaps, lib: !!lib, libInside: !!lib && lib.r.left >= B.left - 1 && lib.r.right <= B.right + 1, allInside: vis.every(x => x.r.left >= B.left - 1 && x.r.right <= B.right + 1 && x.r.right <= innerWidth + 1),
    sideways: win.scrollWidth > win.clientWidth + 1,   // the window itself (the page behind it has its own scroll at some widths, with or without this button)
     rows: new Set(vis.map(x => Math.round(x.r.top))).size };
};
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) {
  const browser = await bt.launch();
  for (const [w, h] of [[390, 844], [599, 800], [600, 800], [768, 900], [1024, 800], [1440, 900]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [];
    await ctx.addInitScript(s => localStorage.setItem('sp-auth', JSON.stringify(s)), SESSION);
    await ctx.route('**/*', async route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
      if (!u.hostname.endsWith('supabase.co')) return route.continue();
      if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
      if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
      return route.fulfill({ json: [] });
    });
    const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message)); await page.goto(BASE + '/');
    await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
    for (const tab of ['small', 'large', 'mag', 'etf']) {
      await page.evaluate(t => jrEodScan(t, 'live'), tab); await page.waitForTimeout(500);
      const r = await page.evaluate(bar);
      ok(r && r.lib && r.libInside && r.allInside && !r.overlaps.length && !r.sideways, `${bn} ${w}px ${tab}: button reads "📊 Charts / Library"; every top-bar button is inside the bar, none overlap, no sideways scroll (${r && JSON.stringify({ n: r.n, rows: r.rows, overlaps: r.overlaps, sideways: r.sideways, inside: r.allInside })})`);
    }
    ok(errs.length === 0, `${bn} ${w}px: no page errors (${errs.join(' | ')})`);
    await ctx.close();
  }
  // the pop-out window is the same page opened with ?view=scan
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } }), errs = [];
  await ctx.addInitScript(s => localStorage.setItem('sp-auth', JSON.stringify(s)), SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    return route.fulfill({ json: [] });
  });
  const pop = await ctx.newPage(); pop.on('pageerror', e => errs.push(e.message)); await pop.goto(BASE + '/?view=scan');
  await pop.waitForFunction(() => document.querySelector('#jr-eod [data-eod-drag]'), null, { timeout: 30000 });
  const r = await pop.evaluate(bar);
  ok(r && r.lib && r.libInside && !r.overlaps.length && !r.sideways, `${bn} pop-out window: the same "📊 Charts / Library" button, nothing overlaps (${r && JSON.stringify({ n: r.n, overlaps: r.overlaps })})`);
  ok(errs.length === 0, `${bn} pop-out: no page errors (${errs.join(' | ')})`);
  await browser.close();
}
srv.close(); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
