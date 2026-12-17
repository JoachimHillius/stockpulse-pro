// STEP 14 phase 1: the "Alarm on phone" box in the Alarms list (Watchlist page). A fake push service / permission / service worker, a mocked
// database and a mocked send-push function; made-up data only. No real push is sent. Chromium + WebKit, iPhone and desktop.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const root = p => new URL('../../' + p, import.meta.url);

// ---- static checks: the files that make the app installable and the worker that must never cache ----
const swFull = fs.readFileSync(root('sw.js'), 'utf8'), sw = swFull.replace(/\/\/.*$/gm, ''),   // comments do not count
   manifest = JSON.parse(fs.readFileSync(root('manifest.webmanifest'), 'utf8')), vercel = JSON.parse(fs.readFileSync(root('vercel.json'), 'utf8'));
ok(!/addEventListener\(\s*['"]fetch['"]/.test(sw) && !/\bcaches\b|cache\.put|\.addAll\(/.test(sw), 'sw.js has no fetch handler and no cache: it can never serve an old version of the app');
ok(/addEventListener\(\s*['"]push['"]/.test(sw) && /addEventListener\(\s*['"]notificationclick['"]/.test(sw) && /showNotification/.test(sw), 'sw.js handles push and taps, and always shows the notification');
ok(manifest.display === 'standalone' && manifest.start_url === '/' && manifest.icons.every(i => fs.existsSync(root(i.src.slice(1)))), 'the manifest opens the app full screen and its icons exist');
ok(fs.existsSync(root('apple-touch-icon.png')) && /rel="manifest"/.test(html) && /rel="apple-touch-icon"/.test(html) && /apple-mobile-web-app-capable/.test(html), 'the page links the manifest and the Home Screen icon');
ok((vercel.headers || []).some(h => h.source === '/sw.js' && h.headers.some(x => /no-store|no-cache/.test(x.value))), 'sw.js is served so that it is never cached');
ok(/phSignOutCleanup\(\);\s*await c\.auth\.signOut\(\)/.test(html), 'signing out removes this phone first');

// ---- the fake phone ----
const FAKE = () => {
  window.__log = [];
  const read = () => JSON.parse(localStorage.getItem('__fake_sub') || 'null');
  const subObj = () => { const d = read(); return d ? { endpoint: d.endpoint, toJSON: () => ({ endpoint: d.endpoint, keys: { p256dh: 'pk', auth: 'ak' } }), unsubscribe: async () => { localStorage.removeItem('__fake_sub'); window.__log.push('unsubscribe'); return true; } } : null; };
  const reg = { pushManager: { getSubscription: async () => subObj(), subscribe: async () => { window.__log.push('subscribe'); localStorage.setItem('__fake_sub', JSON.stringify({ endpoint: 'https://push.example.test/' + Math.random().toString(36).slice(2) })); return subObj(); } } };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: async () => { window.__log.push('register-sw'); localStorage.setItem('__fake_sw', '1'); return reg; }, ready: Promise.resolve(reg), getRegistration: async () => (localStorage.getItem('__fake_sw') ? reg : undefined) } });
  if (!('PushManager' in window)) window.PushManager = function () {};
  const N = function () {};
  Object.defineProperty(N, 'permission', { get: () => localStorage.getItem('__fake_perm') || 'default' });
  N.requestPermission = async () => { window.__log.push('ask'); const next = localStorage.getItem('__fake_next') || 'granted'; localStorage.setItem('__fake_perm', next); return next; };
  window.Notification = N;
  if (localStorage.getItem('__fake_standalone') === '1') Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true });
};

async function run(bt, name, phone) {
  const browser = await bt.launch(); const ctx = await browser.newContext(phone ? { ...devices['iPhone 13'], defaultBrowserType: undefined } : { viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
  page.setDefaultTimeout(8000); const errs = []; page.on('pageerror', e => { if (!/Load failed|Failed to fetch|NetworkError|supabase\.co/.test(e.message)) errs.push(e.message); });   // a request cut off by my own reload is not a bug
  const S = { rows: [], seq: 0, calls: [] };   // the "database" and what the page asked for
  await page.addInitScript(FAKE);
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (u.hostname.startsWith('localhost') || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    const body = (() => { try { return JSON.parse(route.request().postData() || '{}'); } catch (_) { return {}; } })();
    if (p.endsWith('/functions/v1/send-push')) { S.calls.push(['fn', body]); return route.fulfill({ json: body.action === 'key' ? { publicKey: 'dGVzdC1wdWJsaWMta2V5' } : { sent: true } }); }
    if (p.endsWith('/rpc/push_register')) { S.calls.push(['register', body]); S.rows = S.rows.filter(r => r.endpoint !== body.p_endpoint); const id = ++S.seq; S.rows.push({ id, endpoint: body.p_endpoint }); return route.fulfill({ json: id }); }
    if (p.endsWith('/rpc/push_release')) { S.calls.push(['release', body]); S.rows = S.rows.filter(r => r.endpoint !== body.p_endpoint); return route.fulfill({ json: null }); }
    if (p.endsWith('/push_subscriptions') && m === 'GET') { const want = decodeURIComponent((u.search.match(/endpoint=eq\.([^&]+)/) || [])[1] || ''); const hit = S.rows.filter(r => r.endpoint === want); S.calls.push(['lookup', want]);
      if ((route.request().headers().accept || '').includes('object+json')) return hit.length ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(hit[0]) }) : route.fulfill({ status: 406, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST116', message: 'none', details: 'The result contains 0 rows' }) });
      return route.fulfill({ json: hit }); }
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (m !== 'GET') return route.abort();
    return route.fulfill({ json: [] });
  });
  const boot = async () => {
    await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof _wlAlarmStrip === 'function', null, { timeout: 30000 });
    await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(x => x.classList.remove('active')); document.getElementById('page-watchlist').classList.add('active'); SPA.me = { role: 'admin', status: 'active' }; AC.rules = [{ id: 1, type: 1, symbols: ['AAAA'], params: { level: 5, direction: 'above' }, active: true, to_telegram: true, to_computer: true, repeat: false }]; AC.loaded = true; _wlAlarmStrip(); });
    await page.waitForSelector('#wl-alarm-strip .ph-box', { state: 'attached' }); await page.waitForTimeout(400);
  };
  const state = () => page.evaluate(() => ({ checked: document.querySelector('#wl-alarm-strip .ph-box').checked, test: !!document.querySelector('#wl-alarm-strip .ph-test'), msg: (document.querySelector('#wl-alarm-strip .ph-msg') || {}).textContent || '', log: window.__log.slice(), newBtn: !!document.querySelector('#wl-alarm-strip .ac-new'), vis: (() => { const b = document.querySelector('#wl-alarm-strip .ph-box').getBoundingClientRect(); return b.width > 0 && b.right <= innerWidth; })() }));
  const setLs = (k, v) => page.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch (_) {} }, [k, v]);
  const n = `${name} ${phone ? 'iPhone' : 'desktop'}`;

  if (phone) {
    // 1. normal Safari (not on the Home Screen)
    await boot(); let s = await state();
    ok(s.vis && s.newBtn && !s.checked && !s.test && /Home Screen first/.test(s.msg), `${n}: in normal Safari the box says "Add StockPulse to your Home Screen first"`);
    await page.click('.ph-box >> visible=true'); await page.waitForTimeout(300); s = await state();
    ok(!s.checked && !s.log.includes('ask') && !S.calls.some(c => c[0] === 'register') && /Home Screen first/.test(s.msg), `${n}: ticking it there asks for nothing and stays off`);
    // 2. on the Home Screen, notifications blocked
    await page.evaluate(() => { localStorage.setItem('__fake_standalone', '1'); localStorage.setItem('__fake_next', 'denied'); }); await page.reload(); await boot();
    await page.click('.ph-box >> visible=true'); await page.waitForTimeout(400); s = await state();
    ok(!s.checked && s.log.includes('ask') && /blocked/i.test(s.msg) && !S.calls.some(c => c[0] === 'register'), `${n}: blocked notifications: the box stays off and says so`);
    // 3. allowed
    await page.evaluate(() => { localStorage.setItem('__fake_next', 'granted'); localStorage.removeItem('__fake_perm'); }); await page.reload(); await boot();
    s = await state(); ok(!s.checked && !s.test, `${n}: before ticking: off, and no test button`);
    await page.click('.ph-box >> visible=true'); await page.waitForSelector('.ph-test >> visible=true'); s = await state();
    const reg = S.calls.find(c => c[0] === 'register');
    ok(s.checked && s.test && s.log.indexOf('ask') >= 0 && s.log.includes('subscribe') && !!reg && /^https:\/\/push\.example\.test\//.test(reg[1].p_endpoint) && reg[1].p_keys.auth === 'ak', `${n}: ticking asks permission, subscribes, saves the phone, and shows "Send test alarm"`);
    ok(S.rows.length === 1, `${n}: exactly one saved row for this phone`);
    // 4. test alarm
    S.calls.length = 0; await page.click('.ph-test >> visible=true'); await page.waitForTimeout(500);
    const t = S.calls.find(c => c[0] === 'fn');
    ok(!!t && t[1].action === 'test' && t[1].device_id === S.rows[0].id && Object.keys(t[1]).sort().join() === 'action,device_id', `${n}: the test sends only the action and this phone's row id (no user id, no address)`);
    // 5. reload: real state
    await page.reload(); await boot(); s = await state();
    ok(s.checked && s.test, `${n}: after a reload the box shows this phone's real state (on)`);
    // 6. untick
    S.calls.length = 0; await page.click('.ph-box >> visible=true'); await page.waitForFunction(() => !document.querySelector('#wl-alarm-strip .ph-test')); s = await state();
    ok(!s.checked && !s.test && S.rows.length === 0 && s.log.includes('unsubscribe') && S.calls.some(c => c[0] === 'release'), `${n}: unticking unsubscribes, deletes the row and hides the test button`);
    await page.reload(); await boot(); s = await state(); ok(!s.checked, `${n}: after a reload it stays off`);
    // 7. a different account on the same phone
    await page.click('.ph-box >> visible=true'); await page.waitForSelector('.ph-test >> visible=true');
    S.rows = []; S.calls.length = 0;   // the row now belongs to someone else (this account cannot see it)
    await page.reload(); await boot(); s = await state();
    ok(!s.checked && !s.test && s.log.includes('unsubscribe') && S.calls.some(c => c[0] === 'release') && !(await page.evaluate(() => localStorage.getItem('__fake_sub'))), `${n}: another account's phone is released and unsubscribed here, so the old account stops ringing`);
    // 8. check at sign-in without the Alarms list
    await page.click('.ph-box >> visible=true'); await page.waitForSelector('.ph-test >> visible=true'); S.rows = []; S.calls.length = 0;
    await page.evaluate(() => phCheckOwner()); await page.waitForTimeout(300);
    ok(S.calls.some(c => c[0] === 'release') && !(await page.evaluate(() => localStorage.getItem('__fake_sub'))), `${n}: signing in as another account releases the phone even if the Alarms list is not shown`);
    // 9. sign out
    await page.click('.ph-box >> visible=true').catch(() => {}); await page.evaluate(() => { localStorage.removeItem('__fake_sub'); }); await page.reload(); await boot();
    await page.click('.ph-box >> visible=true'); await page.waitForSelector('.ph-test >> visible=true'); S.calls.length = 0;
    await page.evaluate(() => phSignOutCleanup()); await page.waitForTimeout(300);
    ok(S.rows.length === 0 && S.calls.some(c => c[0] === 'release') && !(await page.evaluate(() => localStorage.getItem('__fake_sub'))), `${n}: signing out removes this phone's subscription`);
  } else {
    await boot(); const s = await state();
    ok(s.vis && s.newBtn && !s.checked && !s.test, `${n}: the box is in the Alarms header next to "＋ New alarm", off by default, no test button`);
    ok(await page.evaluate(() => { const bar = document.querySelector('#wl-alarm-strip .ac-bar'); const kids = [...bar.children].map(e => e.className); return kids.indexOf('ac-new') >= 0 && kids.indexOf('ac-phone') === kids.indexOf('ac-new') + 1; }), `${n}: it sits right after the "＋ New alarm" button`);
  }
  ok(!errs.length, `${n}: no page errors ${errs.join(' | ')}`);
  await browser.close();
}
for (const [bt, nm] of [[chromium, 'chromium'], [webkit, 'webkit']]) { await run(bt, nm, true); await run(bt, nm, false); }
srv.close(); process.exit(fails ? 1 : 0);
