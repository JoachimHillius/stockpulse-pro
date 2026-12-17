// STEP 14 phase 1: sw.js. Its push / tap logic runs against a fake worker; in a real Chromium it registers, activates and creates no cache. Made-up data only.
import { chromium } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const code = fs.readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');

function makeWorker(openClients = []) {
  const handlers = {}, shown = [], log = [];
  const self = { location: { origin: 'https://app.example.test' }, addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting: () => log.push('skip'),
    registration: { showNotification: (title, opts) => { shown.push({ title, opts }); return Promise.resolve(); } },
    clients: { claim: () => Promise.resolve(), matchAll: async () => openClients, openWindow: async u => { log.push('open ' + u); } } };
  new Function('self', code)(self);
  return { handlers, shown, log };
}
const pushEvent = data => { let p; return { data: data === undefined ? null : { json: () => { if (data === 'BAD') throw new Error('not json'); return data; } }, waitUntil: x => { p = x; }, done: () => p }; };

let w = makeWorker();
const e1 = pushEvent({ title: 'ALARM AAAA 5.10', body: 'crossed above 5', url: '/?t=AAAA', tag: 'a-AAAA' }); w.handlers.push(e1); await e1.done();
ok(w.shown.length === 1 && w.shown[0].title === 'ALARM AAAA 5.10' && w.shown[0].opts.tag === 'a-AAAA' && w.shown[0].opts.data.url === '/?t=AAAA', 'a push shows its title, text and tag, and remembers where a tap should go');
for (const bad of ['BAD', undefined, {}]) { w = makeWorker(); const e = pushEvent(bad); w.handlers.push(e); await e.done(); ok(w.shown.length === 1 && w.shown[0].opts.data.url === '/', 'a broken or empty push still shows a notification (iPhone needs one) and opens the app'); }
w = makeWorker(); const e2 = pushEvent({ title: 'x', url: 'https://evil.example.test/' }); w.handlers.push(e2); await e2.done();
ok(w.shown[0].opts.data.url === '/', 'a tap address that is not on this site is replaced with the app');
for (const evil of ['//evil.example.test/x', '/\\evil.example.test', 'javascript:alert(1)']) { w = makeWorker(); const ev = pushEvent({ title: 'x', url: evil }); w.handlers.push(ev); await ev.done(); ok(w.shown[0].opts.data.url === '/', 'a tap address that tries to leave the site is replaced: ' + evil); }
ok(!w.handlers.fetch, 'there is no fetch handler: the worker never answers page requests');

const tap = async (clients, url) => { const w2 = makeWorker(clients); let closed = false; const e = { notification: { close: () => { closed = true; }, data: { url } }, waitUntil: p => { e.p = p; } }; w2.handlers.notificationclick(e); await e.p; return { ...w2, closed }; };
let r = await tap([], '/?t=AAAA'); ok(r.closed && r.log.includes('open https://app.example.test/?t=AAAA'), 'a tap with the app closed opens StockPulse');
const win = { url: 'https://app.example.test/', focused: false, navigated: null, focus() { this.focused = true; return Promise.resolve(this); }, navigate(u) { this.navigated = u; return Promise.resolve(this); } };
r = await tap([win], '/?t=AAAA'); ok(win.focused && win.navigated === 'https://app.example.test/?t=AAAA' && !r.log.some(l => l.startsWith('open')), 'a tap with the app open brings that window forward and opens the ticker');

// a real browser: it registers, becomes active and caches nothing
const srv = http.createServer((q, s) => { if (q.url === '/sw.js') { s.setHeader('content-type', 'text/javascript'); s.end(code); } else { s.setHeader('content-type', 'text/html'); s.end('<html><body>x</body></html>'); } }).listen(0);
const browser = await chromium.launch(); const page = await (await browser.newContext()).newPage();
await page.goto(`http://localhost:${srv.address().port}/`);
const real = await page.evaluate(async () => { const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }); await navigator.serviceWorker.ready; return { scope: new URL(reg.scope).pathname, caches: (await caches.keys()).length }; });
ok(real.scope === '/' && real.caches === 0, 'in a real browser sw.js registers for the whole site and creates no cache');
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);
