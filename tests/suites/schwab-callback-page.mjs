// STEP 326: the /schwab-callback page — success, error in plain words, no sign-in, no code, Schwab's own error, the code removed from the address, nothing stored, white text.
// Made-up sign-in and addresses; the "server" is answered locally. The vercel.json route is checked too.
import { chromium, webkit, devices } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(new URL('../../schwab-callback.html', import.meta.url), 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = exp => `${b64({ alg: 'none' })}.${b64({ iss: 'http://api.test/auth/v1', exp })}.sig`;
const GOOD = jwt(Math.floor(Date.now() / 1000) + 3600), OLD = jwt(Math.floor(Date.now() / 1000) - 3600);
const vercel = JSON.parse(fs.readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
const idx = vercel.rewrites.findIndex(r => r.source === '/schwab-callback'), gen = vercel.rewrites.findIndex(r => r.destination === '/index.html');
ok(idx === 0 && vercel.rewrites[idx].destination === '/schwab-callback.html' && idx < gen, 'vercel.json sends /schwab-callback to the static page, before the catch-all');
ok(!/orders|api_key|eyJ|https?:\/\/[a-z0-9]{10,}/i.test(html), 'the page holds no key, token or address');

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch();
  const probe = async (name, { session, url, reply, expectCall, extra }) => {
    const ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const calls = [];
    await page.route('http://api.test/**', async route => { const rq = route.request(); calls.push({ url: rq.url(), auth: rq.headers().authorization, body: JSON.parse(rq.postData() || '{}') }); if (reply === 'abort') return route.abort(); return route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body) }); });
    if (session) await page.addInitScript(s => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('sp-auth', JSON.stringify({ access_token: s })); sessionStorage.setItem('seeded', '1'); } } catch (_) {} }, session);
    await page.goto(BASE + url);
    await page.waitForFunction(() => !/Finishing/.test(document.getElementById('msg').textContent));
    const out = await page.evaluate(() => { const m = document.getElementById('msg'), cs = getComputedStyle(m); return { text: m.textContent, cls: m.className, color: cs.color, op: cs.opacity, bodyOp: getComputedStyle(document.body).opacity, href: location.href, ls: Object.keys(localStorage), ss: Object.keys(sessionStorage), bg: getComputedStyle(document.body).backgroundColor }; });
    await ctx.close();
    return { ...out, calls };
  };
  const good = { session: GOOD, url: '/schwab-callback?code=abc%40&state=' + 'a'.repeat(64), reply: { status: 200, body: { ok: true } } };
  let r = await probe('success', good);
  ok(/^Schwab connected ✓ — you can close this tab$/.test(r.text) && r.cls === 'ok', `${tag}: success shows "${r.text}"`);
  ok(r.calls.length === 1 && r.calls[0].url === 'http://api.test/functions/v1/schwab-auth' && r.calls[0].auth === 'Bearer ' + GOOD && r.calls[0].body.mode === 'callback' && r.calls[0].body.code === 'abc@' && r.calls[0].body.state === 'a'.repeat(64), `${tag}: one call to schwab-auth with the signed-in session, the decoded code and the state`);
  ok(!/code=|state=/.test(r.href) && r.ls.join() === 'sp-auth' && r.ss.join() === 'seeded', `${tag}: the code is removed from the address and nothing new is stored in the browser`);
  ok(r.color === 'rgb(255, 255, 255)' && r.op === '1' && r.bodyOp === '1' && r.bg === 'rgb(7, 13, 22)', `${tag}: white text (${r.color}), full opacity, dark background`);
  r = await probe('server error', { ...good, reply: { status: 200, body: { ok: false, error: 'This login link is not valid any more (used already, or older than 10 minutes). Start again from Settings.' } } });
  ok(/not valid any more/.test(r.text) && r.cls === 'bad' && !/connected ✓/.test(r.text) && r.color === 'rgb(255, 255, 255)', `${tag}: the server's error is shown in plain words`);
  r = await probe('not admin', { ...good, reply: { status: 403, body: { error: 'admin only' } } });
  ok(/Only the StockPulse admin/.test(r.text) && r.cls === 'bad', `${tag}: not the admin → says so`);
  r = await probe('server down', { ...good, reply: 'abort' });
  ok(/Could not reach the server/.test(r.text) && r.cls === 'bad', `${tag}: no connection → says so`);
  r = await probe('server 500', { ...good, reply: { status: 500, body: {} } });
  ok(/HTTP 500/.test(r.text) && r.cls === 'bad', `${tag}: an empty server error still gets words`);
  r = await probe('no code', { session: GOOD, url: '/schwab-callback', reply: { status: 200, body: { ok: true } } });
  ok(/needs the answer from Schwab/.test(r.text) && r.calls.length === 0, `${tag}: no code → asks to start again, no call made`);
  r = await probe('schwab error', { session: GOOD, url: '/schwab-callback?error=access_denied', reply: { status: 200, body: { ok: true } } });
  ok(/did not complete the login \(access_denied\)/.test(r.text) && r.calls.length === 0, `${tag}: Schwab's own error is shown, no call made`);
  r = await probe('no session', { ...good, session: null });
  ok(/not signed in/.test(r.text) && r.calls.length === 0, `${tag}: not signed in → says so, no call made`);
  r = await probe('old session', { ...good, session: OLD });
  ok(/not signed in|timed out/.test(r.text) && r.calls.length === 0, `${tag}: a timed-out sign-in → says so, no call made`);
  await browser.close();
}
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', devices['iPhone 13'], 'iphone');
srv.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
