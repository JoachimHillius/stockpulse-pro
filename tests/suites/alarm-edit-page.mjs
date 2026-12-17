// STEP 258: open / read / edit an alarm. A click on an alarm anywhere (the 🔔, a row in the Watchlist list, a row in the pop-up) opens it in EDIT mode with every field filled;
// text is readable (contrast checked in both colour themes); fired alarms show their time and ↻ Re-arm; the Repeat switch; edit + save.
// Mocked data only (made-up tickers, an in-memory stand-in for the two alarm tables); no Yahoo, no real login; the clock is fixed; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (c && process.env.V) console.log('PASS ' + m.slice(0, 90)); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET

// a stand-in for PostgREST: just the filters the page uses (id=eq.N, id=in.(..), type=eq.5, to_computer=eq.true, seen_at=is.null)
function makeDb() {
  const db = { rules: [], events: [], next: 1, log: [] };
  const match = (row, params) => [...params.entries()].every(([k, v]) => {
    if (['select', 'order', 'limit'].includes(k)) return true;
    const [op, val] = [v.slice(0, v.indexOf('.')), v.slice(v.indexOf('.') + 1)];
    if (op === 'eq') return String(row[k]) === val;
    if (op === 'is') return val === 'null' ? row[k] == null : row[k] != null;
    if (op === 'in') return val.replace(/^\(|\)$/g, '').split(',').includes(String(row[k]));
    return true;
  });
  db.handle = (method, table, params, body) => {
    const list = table === 'alarm_rules' ? db.rules : table === 'alarm_events' ? db.events : null; if (!list) return [];
    db.log.push({ method, table, query: params.toString(), body });
    if (method === 'GET') return list.filter(r => match(r, params));
    if (method === 'POST') { list.push({ id: db.next++, active: true, last_fired_at: null, created_at: NOW, ...body }); return []; }
    if (method === 'PATCH') { list.filter(r => match(r, params)).forEach(r => Object.assign(r, body)); return []; }
    if (method === 'DELETE') { for (const r of list.filter(x => match(x, params))) list.splice(list.indexOf(r), 1); return []; }
    return [];
  };
  return db;
}
const posts = db => db.log.filter(l => l.method === 'POST' && l.table === 'alarm_rules');
const lastPost = db => posts(db).at(-1)?.body;


const seed = () => [
  { id: 1, user_id: 'u', type: 1, symbols: ['GMEX'], params: { level: 1.5, direction: 'above' }, to_telegram: true, to_computer: true, repeat: false, active: false, note: 'the price is at 1.50', say: 'G M E X is at 1.50', created_at: NOW, last_fired_at: '2026-12-09T09:18:42Z' },
  { id: 2, user_id: 'u', type: 1, symbols: ['GMEX'], params: { level: 1.4, direction: 'below' }, to_telegram: true, to_computer: false, repeat: false, active: true, note: 'back below 1.40', say: 'G M E X dropped', created_at: NOW, last_fired_at: null },
  { id: 3, user_id: 'u', type: 2, symbols: ['TRNR'], params: { pct: 5, window: 5, dir: 'up' }, to_telegram: false, to_computer: true, repeat: true, active: true, note: null, say: null, created_at: NOW, last_fired_at: null },
  { id: 4, user_id: 'u', type: 5, symbols: null, params: { pct: 0.5, dir: 'either' }, to_telegram: true, to_computer: true, repeat: true, active: true, note: null, say: null, created_at: NOW, last_fired_at: null },
  { id: 5, user_id: 'u', type: 3, symbols: ['AAAA'], params: { mult: 4 }, to_telegram: true, to_computer: true, repeat: false, active: true, note: null, say: null, created_at: NOW, last_fired_at: null },
  { id: 6, user_id: 'u', type: 4, symbols: ['BBBB'], params: { shares: 10000000 }, to_telegram: true, to_computer: true, repeat: false, active: true, note: 'ten million', say: null, created_at: NOW, last_fired_at: null },
  { id: 7, user_id: 'u', type: 1, symbols: ['CCCC'], params: { level: 9, direction: 'above' }, to_telegram: true, to_computer: true, repeat: false, active: false, note: null, say: null, created_at: NOW, last_fired_at: '2026-12-08T20:30:00Z' },
];

async function run(bt, bname, ctxOpts, label) {
  const tag = `${bname}/${label}`, db = makeDb(), errs = [], dialogs = [];
  db.rules = seed(); db.next = 100;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => { dialogs.push(d.message()); d.dismiss(); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    const p = u.pathname;
    if (p.includes('/functions/v1/') || p.includes('/rpc/')) return route.fulfill({ json: p.includes('/rpc/') ? [] : {} });
    const mm = p.match(/\/rest\/v1\/(\w+)$/);
    if (!mm) return route.fulfill({ json: [] });
    let body = null; try { body = JSON.parse(route.request().postData() || 'null'); } catch (_) { /* no body */ }
    const out = db.handle(m, mm[1], u.searchParams, body);
    return route.fulfill({ status: m === 'GET' ? 200 : 204, headers: { 'content-type': 'application/json' }, body: m === 'GET' ? JSON.stringify(out) : '' });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof acOpen === 'function' && typeof getSupabaseAsync === 'function' && typeof jrInit === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', status: 'active' }; });
  await page.evaluate(async () => { await acLoad(); document.getElementById('page-watchlist').classList.add('active'); _wlAlarmStrip(); });
  await page.waitForTimeout(300);
  const patches = () => db.log.filter(l => l.method === 'PATCH' && l.table === 'alarm_rules');
  const form = () => page.evaluate(() => {
    const v = id => { const e = document.getElementById(id); return e ? (e.type === 'checkbox' ? e.checked : e.value) : undefined; };
    return { sub: document.querySelector('#ac-modal .ac-sub:nth-of-type(2)')?.textContent, subs: [...document.querySelectorAll('#ac-modal .ac-sub')].map(x => x.textContent).join('|'), type: v('ac-type'), syms: v('ac-syms'), dir: v('ac-dir'), level: v('ac-level'), pct: v('ac-pct'), win: v('ac-win'), dirm: v('ac-dirm'), mult: v('ac-mult'), shares: v('ac-shares'),
      tg: v('ac-tg'), pc: v('ac-pc'), rep: v('ac-rep'), note: v('ac-note'), say: v('ac-say'), all: v('ac-all'), open: getComputedStyle(document.getElementById('ac-modal')).display === 'flex', head: document.querySelector('#ac-modal .ac-head b')?.textContent };
  });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ── 1) the 🔔 of a ticker with alarms opens one for editing, every field filled ──
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'bell-test'; document.body.appendChild(d); });
  const bellClick = async sym => { await page.evaluate(s => { document.getElementById('bell-test').innerHTML = _wlSymBtns(s); }, sym); await page.locator(`#bell-test [data-acbell="${sym}"]`).click(); await page.waitForTimeout(150); };
  await bellClick('GMEX'); let f = await form();
  ok(f.open && /EDIT ALARM/.test(f.subs) && f.type === '1' && f.syms === 'GMEX' && f.dir === 'below' && f.level === '1.4' && f.tg === true && f.pc === false && f.rep === false && f.note === 'back below 1.40' && f.say === 'G M E X dropped',
    `${tag}: the 🔔 of GMEX opens its ACTIVE alarm (1.40 below) in edit mode, all fields filled ${JSON.stringify(f)}`);
  ok(await page.locator('#ac-list .ac-item').count() === 2, `${tag}: both GMEX alarms are listed above the form`);
  // a click on the other alarm in the list (the fired one) opens that one
  await page.locator('#ac-list [data-acrule="1"] .ac-txt').click(); f = await form();
  ok(/EDIT ALARM/.test(f.subs) && f.dir === 'above' && f.level === '1.5' && f.tg === true && f.pc === true && f.note === 'the price is at 1.50' && f.say === 'G M E X is at 1.50', `${tag}: a click on a row in the pop-up opens that alarm (1.50 above, both switches, note, say)`);
  await page.locator('#ac-list [data-acrule="2"] .ac-ed').click(); f = await form(); ok(f.level === '1.4', `${tag}: the ✎ button of a row opens it too`);
  await page.locator('#ac-list [data-acrule="1"] .ac-txt').focus(); await page.keyboard.press('Enter'); f = await form(); ok(f.level === '1.5', `${tag}: Enter on a row opens it (keyboard)`);
  await page.evaluate(() => acClose());
  await bellClick('TRNR'); f = await form();
  ok(/EDIT ALARM/.test(f.subs) && f.type === '2' && f.pct === '5' && f.win === '5' && f.dirm === 'up' && f.tg === false && f.pc === true && f.rep === true, `${tag}: TRNR opens the % move alarm (5% in 5 min, up, Computer only, Repeat on)`);
  await page.evaluate(() => acClose());
  await bellClick('AAAA'); f = await form(); ok(f.type === '3' && f.mult === '4' && /EDIT ALARM/.test(f.subs), `${tag}: a volume spike alarm opens with its ×4`);
  await page.evaluate(() => acClose());
  await bellClick('BBBB'); f = await form(); ok(f.type === '4' && f.shares === '10000000' && f.note === 'ten million', `${tag}: a volume reached alarm opens with its shares and note`);
  await page.evaluate(() => acClose());
  await bellClick('NVDA'); f = await form(); ok(f.type === '5' && f.all === true && f.pct === '0.5' && f.rep === true && /EDIT ALARM/.test(f.subs), `${tag}: NVDA (in MAG 7+) opens the horn alarm that covers it`);
  await page.evaluate(() => acClose());
  await bellClick('ZZZZ'); f = await form(); ok(/NEW ALARM/.test(f.subs) && !/EDIT/.test(f.subs) && f.syms === 'ZZZZ', `${tag}: a ticker without any alarm starts a NEW one`);
  await page.evaluate(() => acClose());
  // only a fired alarm on the ticker → still opens it
  await bellClick('CCCC'); f = await form(); ok(/EDIT ALARM/.test(f.subs) && f.level === '9', `${tag}: a ticker whose only alarm has fired opens that alarm`);
  await page.evaluate(() => acClose());

  // ── 2) the Watchlist list: click a row, ✎ Edit, Repeat switch ──
  const strip = '#wl-alarm-strip';
  ok(await page.locator(`${strip} .ac-item`).count() === 7, `${tag}: the Watchlist list shows all 7 alarms`);
  await page.locator(`${strip} [data-acrule="3"] .ac-txt`).click(); f = await form();
  ok(f.open && f.type === '2' && f.pct === '5' && /EDIT ALARM/.test(f.subs) && f.head.includes('TRNR'), `${tag}: a click on a Watchlist row opens it in edit mode (${f.head})`);
  await page.evaluate(() => acClose());
  await page.locator(`${strip} [data-acrule="6"] .ac-ed`).click(); f = await form();
  ok(f.type === '4' && f.shares === '10000000' && /EDIT ALARM/.test(f.subs), `${tag}: the ✎ Edit button on a Watchlist row opens it`);
  ok(/Edit/.test(await page.locator(`${strip} [data-acrule="6"] .ac-ed`).innerText()), `${tag}: the Watchlist row's button says "✎ Edit"`);
  await page.evaluate(() => acClose());
  await page.locator(`${strip} [data-acrule="4"] .ac-txt`).click(); f = await form();
  ok(f.type === '5' && /EDIT ALARM/.test(f.subs) && /ALL ALARMS/.test(f.subs), `${tag}: the horn row opens the horn alarm (the pop-up lists all alarms)`);
  await page.evaluate(() => acClose());
  const sw = id => page.evaluate(i => [...document.querySelectorAll(`#wl-alarm-strip [data-acrule="${i}"] .ac-sw`)].map(b => b.textContent.trim() + (b.classList.contains('on') ? '*' : '')).join('/'), id);
  ok(await sw(2) === 'On*/Telegram*/Computer/Phone/Repeat', `${tag}: switches on a row: On / Telegram / Computer / Phone / Repeat (${await sw(2)})`);
  await page.locator(`${strip} [data-acrule="2"] .ac-sw.rep`).click(); await page.waitForTimeout(250);
  ok(same(patches().at(-1).body, { repeat: true }) && await sw(2) === 'On*/Telegram*/Computer/Phone/Repeat*', `${tag}: Repeat switch on an active alarm → {repeat:true}`);
  await page.locator(`${strip} [data-acrule="2"] .ac-sw.rep`).click(); await page.waitForTimeout(250);
  ok(same(patches().at(-1).body, { repeat: false }), `${tag}: and off again → {repeat:false}`);

  // ── 3) fired alarms ──
  const row = id => page.evaluate(i => { const r = document.querySelector(`#wl-alarm-strip [data-acrule="${i}"]`); return { cls: r.className, text: r.querySelector('.ac-txt').textContent.replace(/\s+/g, ' ').trim(), fired: r.querySelector('.ac-fired')?.textContent || null, rearm: !!r.querySelector('.ac-rearm'), act: r.querySelector('.ac-sw.act').textContent.trim() }; }, id);
  let r1 = await row(1);
  ok(r1.fired === 'fired 4:18 AM' && r1.act === 'Off' && r1.rearm && /fired/.test(r1.cls) && /off/.test(r1.cls), `${tag}: a one-shot alarm that fired shows "fired 4:18 AM", Off and ↻ Re-arm (${r1.fired})`);
  ok((await row(7)).fired === 'fired 12/8 3:30 PM', `${tag}: an older one shows its date too (${(await row(7)).fired})`);
  const r2 = await row(2), r3 = await row(3);
  ok(r2.fired === null && !r2.rearm && !/off/.test(r2.cls) && r3.fired === null, `${tag}: active alarms show no fired time and no Re-arm`);
  await page.locator(`${strip} [data-acrule="1"] .ac-rearm`).click(); await page.waitForTimeout(250);
  r1 = await row(1);
  ok(same(patches().at(-1).body, { active: true }) && r1.act === 'On' && r1.fired === null && !r1.rearm, `${tag}: ↻ Re-arm sets active = true; the row is active again, no fired time`);
  // Repeat switched on for an alarm that has already fired: re-arms it as repeating, asks nothing
  await page.locator(`${strip} [data-acrule="7"] .ac-sw.rep`).click(); await page.waitForTimeout(250);
  const r7 = await row(7);
  ok(same(patches().at(-1).body, { repeat: true, active: true }) && r7.act === 'On' && /repeat/.test(r7.text) && dialogs.length === 0, `${tag}: Repeat on for a fired alarm → re-armed as repeating, no question (${JSON.stringify(patches().at(-1).body)})`);
  // the same from the form: edit a fired alarm, tick Repeat, Save
  db.rules.find(x => x.id === 7).active = false; db.rules.find(x => x.id === 7).repeat = false; await page.evaluate(() => acLoad()); await page.waitForTimeout(250);
  if (process.env.V) console.log(await page.evaluate(() => { const r = document.querySelector('#wl-alarm-strip [data-acrule="7"] .ac-txt'); const b = r && r.getBoundingClientRect(); return JSON.stringify({ n: AC.rules.length, disp: getComputedStyle(document.getElementById('wl-alarm-strip')).display, b: b && [b.width, b.height], html: r && r.outerHTML.slice(0, 200) }); }));
  await page.locator(`${strip} [data-acrule="7"] .ac-txt`).click(); await page.locator('#ac-rep').check(); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  ok(patches().at(-1).body.repeat === true && patches().at(-1).body.active === true && dialogs.length === 0, `${tag}: Repeat ticked in the form of a fired alarm and saved → re-armed as repeating`);
  await page.evaluate(() => acClose());

  // ── 4) edit + save changes the rule ──
  await page.locator(`${strip} [data-acrule="2"] .ac-txt`).click();
  await page.fill('#ac-level', '1.35'); await page.fill('#ac-note', 'now 1.35'); await page.fill('#ac-say', 'G M E X is at 1.35'); await page.locator('#ac-pc').check(); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  const saved = patches().at(-1).body, rule2 = db.rules.find(x => x.id === 2);
  ok(saved.params.level === 1.35 && saved.note === 'now 1.35' && saved.say === 'G M E X is at 1.35' && saved.to_computer === true && rule2.params.level === 1.35 && !('active' in saved), `${tag}: edit + Save changes the rule (level 1.35, note, say, Computer on)`);
  ok(/1\.35/.test(await page.locator(`${strip} [data-acrule="2"] .ac-txt`).innerText()), `${tag}: the Watchlist list shows the new level`);
  await page.evaluate(() => acClose());

  // ── 5) readable: contrast of every text in the pop-up and the list, in both colour themes ──
  const contrast = () => page.evaluate(() => {
    const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return [0, 0, 0, 1]; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] == null ? 1 : p[3]]; };
    const over = (top, bottom) => { const a = top[3]; return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1]; };
    const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const bgOf = el => { const chain = []; for (let e = el; e; e = e.parentElement) chain.push(parse(getComputedStyle(e).backgroundColor)); let c = [255, 255, 255, 1]; for (let i = chain.length - 1; i >= 0; i--) c = over(chain[i], c); return c; };
    const opacityOf = el => { let o = 1; for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
    const bad = [], seen = new Set();
    const roots = [document.querySelector('#ac-modal .ac-card'), document.getElementById('wl-alarm-strip')].filter(Boolean);
    for (const root of roots) for (const el of root.querySelectorAll('*')) {
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      const field = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && el.type !== 'checkbox';
      if (!own && !field) continue;
      if (el.getBoundingClientRect().width === 0) continue;
      const bg = bgOf(el), op = opacityOf(el), fg = over([...parse(cs.color).slice(0, 3), parse(cs.color)[3] * op], bg);
      const hi = Math.max(lum(fg), lum(bg)), lo = Math.min(lum(fg), lum(bg)), ratio = (hi + 0.05) / (lo + 0.05);
      const key = el.className + '|' + cs.color + '|' + cs.backgroundColor;
      if (ratio < 4.5 && !seen.has(key)) { seen.add(key); bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${(el.value || el.textContent).trim().slice(0, 18)}" ${ratio.toFixed(2)}`); }
    }
    return { bad, checked: roots.length };
  });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(t => document.body.classList.toggle('light-mode', t === 'light'), theme);
    await page.evaluate(() => { acOpenRule(1); });   // a fired alarm in the form, list rows of every kind beneath
    await page.waitForTimeout(200);
    const c = await contrast();
    ok(c.checked === 2 && c.bad.length === 0, `${tag}: every text in the pop-up and the Watchlist list has a contrast of at least 4.5 (${theme} theme)${c.bad.length ? ' — too low: ' + c.bad.join('; ') : ''}`);
    await page.evaluate(() => acClose());
  }
  await page.evaluate(() => document.body.classList.remove('light-mode'));
  // the input boxes show their values
  await page.evaluate(() => acOpenRule(2)); ok(await page.evaluate(() => ['ac-syms', 'ac-level', 'ac-note', 'ac-say'].every(id => document.getElementById(id).value.length > 0)), `${tag}: the input boxes show their values`);
  ok(errs.length === 0 && dialogs.length === 0, `${tag}: no page errors, no question dialogs${errs.length ? ' -> ' + errs[0].slice(0, 160) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
