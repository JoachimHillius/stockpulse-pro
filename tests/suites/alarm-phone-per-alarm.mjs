// STEP 14 phase 2: "Phone" per alarm. The alarm window, the Watchlist list and the Journal > Watchlist list: Telegram | Computer | Phone | Repeat fit at 390px and 1440px,
// every combination saves the right choices, old alarms are left alone, the two lists always agree, and the "no phone yet" message. Made-up data only; no real push is sent.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-09T17:00:00Z';
const NO_PHONE = 'No phone set up yet. Open StockPulse from your iPhone Home Screen and tick Alarm on phone once.';

const FAKE = () => {   // a fake phone: service worker, push service and permission
  window.__log = [];
  const read = () => JSON.parse(localStorage.getItem('__fake_sub') || 'null');
  const subObj = () => { const d = read(); return d ? { endpoint: d.endpoint, toJSON: () => ({ endpoint: d.endpoint, keys: { p256dh: 'pk', auth: 'ak' } }), unsubscribe: async () => { localStorage.removeItem('__fake_sub'); window.__log.push('unsubscribe'); return true; } } : null; };
  const reg = { pushManager: { getSubscription: async () => subObj(), subscribe: async () => { window.__log.push('subscribe'); localStorage.setItem('__fake_sub', JSON.stringify({ endpoint: 'https://push.example.test/' + Math.random().toString(36).slice(2) })); return subObj(); } } };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: async () => reg, ready: Promise.resolve(reg), getRegistration: async () => reg } });
  if (!('PushManager' in window)) window.PushManager = function () {};
  const N = function () {};
  Object.defineProperty(N, 'permission', { get: () => localStorage.getItem('__fake_perm') || 'default' });
  N.requestPermission = async () => { window.__log.push('ask'); localStorage.setItem('__fake_perm', 'granted'); return 'granted'; };
  window.Notification = N;
  if (localStorage.getItem('__fake_standalone') === '1') Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true });
};

function makeDb() {
  const db = { rules: [], events: [], phones: 0, next: 100, log: [], fn: [], regs: [] };
  const match = (row, params) => [...params.entries()].every(([k, v]) => {
    if (['select', 'order', 'limit'].includes(k)) return true;
    const i = v.indexOf('.'), op = v.slice(0, i), val = v.slice(i + 1);
    if (op === 'eq') return String(row[k]) === val;
    if (op === 'is') return val === 'null' ? row[k] == null : row[k] != null;
    if (op === 'in') return val.replace(/^\(|\)$/g, '').split(',').includes(String(row[k]));
    return true;
  });
  db.handle = (method, table, params, body) => {
    const list = table === 'alarm_rules' ? db.rules : table === 'alarm_events' ? db.events : null; if (!list) return [];
    db.log.push({ method, table, body });
    if (method === 'GET') return list.filter(r => match(r, params));
    if (method === 'POST') { list.push({ id: db.next++, active: true, last_fired_at: null, created_at: NOW, to_phone: false, ...body }); return []; }
    if (method === 'PATCH') { list.filter(r => match(r, params)).forEach(r => Object.assign(r, body)); return []; }
    return [];
  };
  return db;
}
const seed = () => [
  { id: 1, user_id: 'u', type: 1, symbols: ['AAAA'], params: { level: 5, direction: 'above' }, to_telegram: true, to_computer: true, repeat: false, active: true, note: 'old alarm one', say: null, created_at: NOW, last_fired_at: null },
  { id: 2, user_id: 'u', type: 1, symbols: ['BBBB'], params: { level: 7, direction: 'below' }, to_telegram: false, to_computer: true, to_phone: true, repeat: true, active: true, note: 'phone alarm', say: null, created_at: NOW, last_fired_at: null },
  { id: 3, user_id: 'u', type: 2, symbols: ['CCCC'], params: { pct: 5, window: 5, dir: 'up' }, to_telegram: true, to_computer: false, repeat: false, active: true, note: null, say: null, created_at: NOW, last_fired_at: null },
];

async function run(bt, bname, phone) {
  const tag = `${bname}/${phone ? 'iPhone 390px' : 'desktop 1440px'}`, db = makeDb(), errs = [];
  db.rules = seed();
  const browser = await bt.launch(); const ctx = await browser.newContext(phone ? { ...devices['iPhone 13'], defaultBrowserType: undefined } : { viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
  page.setDefaultTimeout(8000); page.on('pageerror', e => { if (!/Load failed|Failed to fetch|NetworkError|supabase\.co/.test(e.message)) errs.push(e.message); }); page.on('dialog', d => d.dismiss());
  await page.addInitScript(FAKE);
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (u.hostname.startsWith('localhost') || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    let body = null; try { body = JSON.parse(route.request().postData() || 'null'); } catch (_) { /* none */ }
    if (p.endsWith('/functions/v1/send-push')) { db.fn.push(body); return route.fulfill({ json: body && body.action === 'key' ? { publicKey: 'dGVzdC1wdWJsaWMta2V5' } : db.phones ? { sent: db.phones } : { sent: 0, none: true } }); }
    if (p.endsWith('/rpc/push_register')) { db.regs.push(body); db.phones++; return route.fulfill({ json: db.phones }); }
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (p.endsWith('/push_subscriptions')) return route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'content-range': `*/${db.phones}` }, body: m === 'HEAD' ? '' : '[]' });
    const mm = p.match(/\/rest\/v1\/(\w+)$/); if (!mm) return route.fulfill({ json: [] });
    const out = db.handle(m, mm[1], u.searchParams, body);
    return route.fulfill({ status: m === 'GET' ? 200 : 204, headers: { 'content-type': 'application/json' }, body: m === 'GET' ? JSON.stringify(out) : '' });
  });
  await page.goto(APP); await page.waitForFunction(() => typeof acOpen === 'function' && typeof jrWatchHtml === 'function' && typeof getSupabaseAsync === 'function', null, { timeout: 30000 });
  await page.evaluate(async () => {
    document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', status: 'active' };
    window.__toasts = []; const orig = window.showToast; window.showToast = (a, b, c) => { window.__toasts.push(String(b)); try { return orig(a, b, c); } catch (_) { /* ignore */ } };
    await acLoad(); document.querySelectorAll('.page').forEach(x => x.classList.remove('active')); document.getElementById('page-watchlist').classList.add('active'); _wlAlarmStrip();
  });
  await page.waitForTimeout(400);
  const toasts = () => page.evaluate(() => window.__toasts.slice()); const clearToasts = () => page.evaluate(() => { window.__toasts.length = 0; });
  const patches = () => db.log.filter(l => l.method === 'PATCH' && l.table === 'alarm_rules'), posts = () => db.log.filter(l => l.method === 'POST' && l.table === 'alarm_rules');
  const showPage = id => page.evaluate(i => { document.querySelectorAll('.page').forEach(x => x.classList.remove('active')); document.getElementById(i).classList.add('active'); }, id);
  const showJournal = async () => { await showPage('page-journal'); await page.evaluate(() => { JR.tab = 'watch'; jrRender(); _wlAlarmStrip(); }); await page.waitForTimeout(300); };
  const fits = async sel => page.evaluate(s => { const vw = document.documentElement.clientWidth, el = document.querySelector(s); if (!el) return 'missing ' + s;
    const r = el.getBoundingClientRect(); if (r.left < -1 || r.right > vw + 1) return `${s} sticks out (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`;
    for (const c of el.querySelectorAll('button,label,input,.ac-item')) { const b = c.getBoundingClientRect(); if (b.width && (b.left < -1 || b.right > vw + 1)) return `${c.className || c.tagName} sticks out (${Math.round(b.left)}..${Math.round(b.right)} of ${vw})`; }
    return ''; }   // (the Watchlist page itself is a little wider than 1440px on main too: not part of this check)
  , sel);

  // ── 1) the alarm window: four boxes in one row, nothing cut off ──
  await page.evaluate(() => acOpen('ZZZZ')); await page.waitForTimeout(200);
  const row = await page.evaluate(() => { const ids = ['ac-tg', 'ac-pc', 'ac-ph', 'ac-rep'], m = document.querySelector('#ac-modal .ac-box, #ac-modal > div') || document.getElementById('ac-modal'); const mr = document.getElementById('ac-modal').getBoundingClientRect();
    const rs = ids.map(i => { const e = document.getElementById(i); const l = e && (e.closest('label') || e); return e ? l.getBoundingClientRect() : null; });
    return { have: rs.every(Boolean), tops: rs.map(r => r && Math.round(r.top)), lefts: rs.map(r => r && r.left), rights: rs.map(r => r && r.right), vw: document.documentElement.clientWidth, order: rs.every((r, i) => !i || r.left > rs[i - 1].left), txt: ['ac-tg', 'ac-pc', 'ac-ph', 'ac-rep'].map(i => (document.getElementById(i)?.closest('label')?.textContent || '').trim()) }; });
  ok(row.have && row.order && row.txt.join('|').match(/Telegram.*\|.*Computer.*\|.*Phone.*\|.*Repeat/), `${tag}: the alarm window has Telegram | Computer | Phone | Repeat in that order (${row.txt.join(' / ')})`);
  ok(row.have && Math.max(...row.tops) - Math.min(...row.tops) <= 4, `${tag}: all four are in ONE row`);
  ok(row.have && Math.min(...row.lefts) >= 0 && Math.max(...row.rights) <= row.vw, `${tag}: nothing is cut off at the edge of the window (${Math.round(Math.max(...row.rights))} of ${row.vw})`);
  ok(await page.evaluate(() => { const m = document.getElementById('ac-modal'); return m.scrollWidth <= m.clientWidth + 1; }), `${tag}: the alarm window does not scroll sideways`);
  ok(await page.evaluate(() => document.getElementById('ac-ph').checked === false), `${tag}: Phone starts off`);
  await page.evaluate(() => acClose());

  // ── 2) every combination saves exactly the ticked choices ──
  const combos = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  let n = 0;
  for (const [tg, pc, ph] of combos) for (const rep of [0, 1]) {
    db.phones = 1; await page.evaluate(() => acOpen('')); n++;
    await page.evaluate(([tg, pc, ph, rep, n]) => { const set = (i, v) => { document.getElementById(i).checked = !!v; }; document.getElementById('ac-syms').value = 'T' + String.fromCharCode(65 + n % 26) + 'X'; document.getElementById('ac-level').value = '10'; set('ac-tg', tg); set('ac-pc', pc); set('ac-ph', ph); set('ac-rep', rep); }, [tg, pc, ph, rep, n]);
    await page.evaluate(() => acSave()); await page.waitForTimeout(120);
    const b = posts().at(-1)?.body || {};
    ok(b.to_telegram === !!tg && b.to_computer === !!pc && (ph ? b.to_phone === true : !b.to_phone) && b.repeat === !!rep, `${tag}: Telegram ${tg} Computer ${pc} Phone ${ph} Repeat ${rep} saves exactly that`);
    await page.evaluate(() => acClose());
  }
  // nothing ticked: refused, with a message that names Phone
  const before = posts().length; await clearToasts(); await page.evaluate(() => acOpen(''));
  await page.evaluate(() => { document.getElementById('ac-syms').value = 'NONE'; document.getElementById('ac-level').value = '10'; for (const i of ['ac-tg', 'ac-pc', 'ac-ph']) document.getElementById(i).checked = false; });
  await page.evaluate(() => acSave()); await page.waitForTimeout(100);
  ok(posts().length === before && (await toasts()).some(t => /Phone/.test(t) && /Telegram/.test(t)), `${tag}: nothing ticked: not saved, and the message names Telegram, Computer and Phone`);
  await page.evaluate(() => acClose());

  // ── 3) old alarms stay exactly as they are ──
  db.rules = seed(); await page.evaluate(() => acLoad());
  await page.evaluate(() => acOpenRule(1)); await page.evaluate(() => { document.getElementById('ac-note').value = 'changed note'; }); await page.evaluate(() => acSave()); await page.waitForTimeout(120);
  const pu = patches().at(-1)?.body || {};
  ok(!('to_phone' in pu) && pu.to_telegram === true && pu.to_computer === true, `${tag}: editing an old alarm without touching Phone does not send "to_phone" at all`);
  ok(db.rules.find(r => r.id === 1).to_phone === undefined || db.rules.find(r => r.id === 1).to_phone === false, `${tag}: the old alarm still has Phone off`);
  await page.evaluate(() => acClose());
  await page.evaluate(() => acOpenRule(2)); ok(await page.evaluate(() => document.getElementById('ac-ph').checked === true), `${tag}: an alarm with Phone on opens with the Phone box ticked`);
  await page.evaluate(() => acClose());
  await page.evaluate(() => acOpenRule(3)); ok(await page.evaluate(() => document.getElementById('ac-ph').checked === false), `${tag}: an alarm with Phone off opens with the Phone box empty`);
  await page.evaluate(() => acClose());
  db.log.length = 0; await page.evaluate(() => acPatch(1, { repeat: true })); ok(!('to_phone' in (patches().at(-1)?.body || {})), `${tag}: the Repeat button on an old alarm changes only Repeat`);
  db.rules = seed(); await page.evaluate(() => acLoad());

  // ── 4) the summary line shows Phone ──
  await page.evaluate(() => _wlAlarmStrip());
  const sum = await page.evaluate(() => [...document.querySelectorAll('#wl-alarm-strip .ac-item')].map(e => ({ id: e.dataset.acrule, to: e.querySelector('.ac-to')?.textContent || '' })));
  ok(sum.find(s => s.id === '2')?.to.includes('📱 Phone') && !sum.find(s => s.id === '1')?.to.includes('Phone'), `${tag}: the list line says "📱 Phone" only for the alarm that has it`);

  // ── 5) both lists: same code, same data ──
  await page.evaluate(() => { const bar = document.getElementById('wl-alarm-strip'); return bar && 1; });
  await showJournal();
  const both = await page.evaluate(() => ({ jr: !!document.getElementById('jr-alarm-strip'), jrRows: document.querySelectorAll('#jr-alarm-strip .ac-item').length, wlRows: document.querySelectorAll('#wl-alarm-strip .ac-item').length,
    jrBits: ['.ac-new', '.ph-box', '.ac-sw.tg', '.ac-sw.pc', '.ac-sw.ph', '.ac-sw.rp'].map(s => !!document.querySelector('#jr-alarm-strip ' + s)), jrTitle: !!document.querySelector('#jr-alarm-strip .ac-title') }));
  ok(both.jr && both.jrRows === 3 && both.jrRows === both.wlRows && both.jrTitle, `${tag}: Journal > Watchlist has the same alarm list (${both.jrRows} alarms)`);
  ok(both.jrBits.slice(0, 3).every(Boolean) && both.jrBits[3] && both.jrBits[4], `${tag}: it has "+ New alarm", the Alarm on phone box and Telegram / Computer / Phone buttons per alarm ${JSON.stringify(both.jrBits)}`);
  const sw = async (where, id) => page.evaluate(([w, i]) => { const e = document.querySelector(`${w} [data-acrule="${i}"] .ac-sw.ph`); return e ? e.classList.contains('on') : null; }, [where, id]);
  ok(await sw('#jr-alarm-strip', 3) === false && await sw('#wl-alarm-strip', 3) === false, `${tag}: Phone is off for alarm 3 in both lists`);
  await page.locator('#jr-alarm-strip [data-acrule="3"] .ac-sw.ph').click(); await page.waitForTimeout(300);
  ok(db.rules.find(r => r.id === 3).to_phone === true && await sw('#jr-alarm-strip', 3) === true && await sw('#wl-alarm-strip', 3) === true, `${tag}: Phone switched on in the Journal list shows on the Watchlist page too`);
  ok(await fits('#jr-alarm-strip') === '', `${tag}: the Journal Watchlist alarm list fits ${await fits('#jr-alarm-strip')}`);
  await showPage('page-watchlist'); await page.waitForTimeout(150);
  await page.locator('#wl-alarm-strip [data-acrule="3"] .ac-sw.ph').click(); await page.waitForTimeout(300);
  ok(db.rules.find(r => r.id === 3).to_phone === false && await sw('#jr-alarm-strip', 3) === false && await sw('#wl-alarm-strip', 3) === false, `${tag}: Phone switched off on the Watchlist page shows in the Journal list too`);
  ok(await fits('#wl-alarm-strip') === '', `${tag}: the main Watchlist alarm list fits ${await fits('#wl-alarm-strip')}`);
  await page.evaluate(() => acOpen('ZZZZ')); await page.waitForTimeout(150); ok(await fits('#ac-modal') === '', `${tag}: the alarm window fits ${await fits('#ac-modal')}`); await page.evaluate(() => acClose());

  // ── 6) no phone yet / two phones / a removed phone ──
  const phoneSave = async sym => { await clearToasts(); await page.evaluate(() => acOpen('')); await page.evaluate(s => { document.getElementById('ac-syms').value = s; document.getElementById('ac-level').value = '11'; document.getElementById('ac-ph').checked = true; }, sym); await page.evaluate(() => acSave()); await page.waitForTimeout(250); await page.evaluate(() => acClose()); return toasts(); };
  db.phones = 0; let t = await phoneSave('NOPH');
  ok(t.includes(NO_PHONE) && posts().at(-1).body.to_phone === true, `${tag}: no phone set up: the alarm is saved and the message tells what to do`);
  db.phones = 2; t = await phoneSave('TWOPH'); ok(!t.includes(NO_PHONE) && posts().at(-1).body.to_phone === true, `${tag}: two phones registered: saved, no warning`);
  db.phones = 1; t = await phoneSave('ONEPH'); ok(!t.includes(NO_PHONE), `${tag}: one phone registered: no warning`);
  db.phones = 0; t = await phoneSave('GONE'); ok(t.includes(NO_PHONE), `${tag}: the phone was removed: the warning comes back`);
  await clearToasts(); db.phones = 0; await page.evaluate(() => acPhoneSw(1)); await page.waitForTimeout(300); ok((await toasts()).includes(NO_PHONE), `${tag}: the Phone button on a list row warns too when no phone is registered`);

  // ── 7) the test button also tests the phone ──
  db.fn.length = 0; db.phones = 1;
  await page.evaluate(() => acOpen('ZZZZ')); await page.evaluate(() => { document.getElementById('ac-level').value = '10'; document.getElementById('ac-ph').checked = false; });
  await page.evaluate(() => acTest()); await page.waitForTimeout(250); ok(!db.fn.some(b => b && b.action === 'test_mine'), `${tag}: Test with Phone not ticked sends nothing to the phone`);
  await page.evaluate(() => { document.getElementById('ac-ph').checked = true; }); await page.evaluate(() => acTest()); await page.waitForTimeout(400);
  ok(db.fn.some(b => b && b.action === 'test_mine' && Object.keys(b).join() === 'action'), `${tag}: Test with Phone ticked also sends a test push (action only, no user id or address)`);
  ok((await toasts()).some(x => /Test sent to your phone/.test(x)), `${tag}: it says the test went out`);
  db.phones = 0; await clearToasts(); await page.evaluate(() => acTest()); await page.waitForTimeout(400); ok((await toasts()).includes(NO_PHONE), `${tag}: Test with no phone registered: says what to do`);
  await page.evaluate(() => acClose());

  // ── 8) the hint and the box text ──
  ok(await page.evaluate(() => /Only alarms with Phone ticked will ring/.test(document.querySelector('#wl-alarm-strip .ac-phone').title)), `${tag}: the Alarm on phone box says only alarms with Phone ticked will ring`);

  // ── 9) a tap on a phone alarm opens that ticker ──
  await page.evaluate(() => { window.__popup = []; window.showHoverPopup = s => window.__popup.push(s); history.pushState(null, '', '/?t=ABCD'); acOpenFromLink(); }); await page.waitForTimeout(1300);
  ok(await page.evaluate(() => window.__popup.join() === 'ABCD' && !location.search), `${tag}: /?t=ABCD opens the stock pop-up for ABCD and tidies the address`);
  await page.evaluate(() => { window.__popup.length = 0; history.pushState(null, '', '/?t=%3Cscript%3E'); acOpenFromLink(); history.pushState(null, '', '/?t=//evil.test'); acOpenFromLink(); }); await page.waitForTimeout(1300);
  ok(await page.evaluate(() => window.__popup.length === 0), `${tag}: a bad ticker in the link opens nothing`);

  // ── 10) ticking Phone inside the Home Screen app asks permission and registers this phone ──
  if (phone) {
    await page.evaluate(() => { localStorage.setItem('__fake_standalone', '1'); localStorage.removeItem('__fake_perm'); localStorage.removeItem('__fake_sub'); });
    await page.reload(); await page.waitForFunction(() => typeof acOpen === 'function'); db.phones = 0; db.regs.length = 0;
    await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', status: 'active' }; await acLoad(); acOpen('ZZZZ'); });
    await page.waitForTimeout(300); await page.locator('#ac-ph').check(); await page.waitForTimeout(900);
    const lg = await page.evaluate(() => window.__log);
    ok(lg.includes('ask') && lg.includes('subscribe') && db.regs.length === 1 && /^https:\/\/push\.example\.test\//.test(db.regs[0].p_endpoint), `${tag}: ticking Phone in the Home Screen app asks permission and registers this phone in the same step`);
    await page.evaluate(() => acClose());
  }
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' -> ' + errs[0].slice(0, 160) : ''}`);
  await browser.close();
}
for (const bt of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const phone of [false, true]) await run(bt[0], bt[1], phone);
srv.close(); process.exit(fails ? 1 : 0);
