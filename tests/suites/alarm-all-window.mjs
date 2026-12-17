// 🔔 Alarms button (Scan window header + Journal header): ONE window with ALL alarms - Active / Old, Old sorted by last fired, delete selected with one question,
// same rows and same data as the Watchlist lists. Made-up data only; nothing real is touched.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const SEED_AT = '2026-12-01T17:00:00Z';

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
    if (method === 'POST') { list.push({ id: db.next++, active: true, last_fired_at: null, created_at: SEED_AT, to_phone: false, ...body }); return []; }
    if (method === 'PATCH') { list.filter(r => match(r, params)).forEach(r => Object.assign(r, body)); return []; }
    if (method === 'DELETE') { const gone = list.filter(r => match(r, params)); db.deleted = (db.deleted || []).concat(gone.map(r => r.id)); gone.forEach(r => list.splice(list.indexOf(r), 1)); return []; }
    return [];
  };
  return db;
}
const R = (id, sym, o = {}) => ({ id, user_id: 'u', type: 1, symbols: [sym], params: { level: 5 + id, direction: 'above' }, to_telegram: true, to_computer: true, to_phone: false, repeat: false, active: true, note: null, say: null, created_at: SEED_AT, last_fired_at: null, ...o });
const seed = () => [
  R(1, 'AAAA', { note: 'on a list' }), R(2, 'BBBB', { repeat: true, last_fired_at: '2026-12-08T20:00:00Z' }), R(3, 'ZZZZ', { note: 'not in the scan, not on any list' }),
  R(4, 'OLDA', { active: false, last_fired_at: '2026-12-07T15:00:00Z', note: 'fired a while ago' }), R(5, 'OLDB', { active: false, last_fired_at: '2026-12-08T14:30:00Z' }),
  R(6, 'OLDC', { active: false, last_fired_at: null, note: 'switched off, never fired' }),
];
async function run(bt, bname, phone) {
  const tag = `${bname}/${phone ? 'iPhone 390px' : 'desktop 1440px'}`, db = makeDb(), errs = [];
  db.rules = seed();
  const browser = await bt.launch(); const ctx = await browser.newContext(phone ? { ...devices['iPhone 13'], defaultBrowserType: undefined } : { viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
  page.setDefaultTimeout(8000); page.on('pageerror', e => { if (!/Load failed|Failed to fetch|NetworkError|supabase\.co/.test(e.message)) errs.push(e.message); }); page.on('dialog', d => d.dismiss());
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


  const win = () => page.evaluate(() => { const m = document.getElementById('ac-all-modal'); if (!m || m.style.display !== 'flex') return null;
    const ids = sec => [...m.querySelectorAll('[data-acrule]')].filter(e => sec === 'old' ? e.closest('.ac-pick') : !e.closest('.ac-pick')).map(e => +e.dataset.acrule);
    return { active: ids('active'), old: ids('old'), ahd: m.querySelector('#ac-all-active-hd')?.textContent, ohd: m.querySelector('#ac-all-old-hd')?.textContent, none: !!m.querySelector('#ac-all-none'), text: m.innerText.replace(/\s+/g, ' '), ask: m.querySelector('.ac-ask')?.innerText.replace(/\s+/g, ' ') || '' }; });
  const opn = async () => { await page.evaluate(() => acAllOpen()); await page.waitForTimeout(250); };
  const closeIt = async () => { await page.evaluate(() => acAllClose()); };
  const dels = () => (db.deleted || []).slice();

  // the two buttons
  await showJournal();
  const jb = await page.evaluate(() => { const c = document.getElementById('jr-calc-btn'), a = document.getElementById('jr-alarms-btn'); return { has: !!a, next: !!c && c.nextElementSibling === a, sameClass: !!a && a.className === c.className, txt: a?.innerText.replace(/\s+/g, ' ').trim() }; });
  ok(jb.has && jb.next && jb.sameClass && /Alarms/.test(jb.txt), `${tag}: the Journal header has "🔔 Alarms" right after the Calculator, same style (${jb.txt})`);
  await page.evaluate(() => jrEodScan('small', 'live', true)); await page.waitForTimeout(900);
  const sb = await page.evaluate(() => { const c = document.querySelector('#jr-eod .ex-open-btn'), a = document.querySelector('#jr-eod .ac-all-btn'); return { has: !!a, next: !!c && c.previousElementSibling === a, sameClass: !!a && /jr-btn sm/.test(a.className), txt: a?.innerText.trim() }; });
  ok(sb.has && sb.next && sb.sameClass && /Alarms/.test(sb.txt), `${tag}: the Scan window header has "🔔 Alarms" right next to "Charts", same style (${sb.txt})`);
  await page.evaluate(() => document.querySelector('#jr-eod .ac-all-btn').click()); await page.waitForTimeout(250);
  let w = await win(); ok(!!w, `${tag}: the Scan window's button opens the alarms window`); await closeIt();
  await page.evaluate(() => jrEodClose && jrEodClose());
  await showJournal(); await page.evaluate(() => document.getElementById('jr-alarms-btn').click()); await page.waitForTimeout(250);
  w = await win(); ok(!!w, `${tag}: the Journal's button opens the alarms window`);

  // everything, in two sections; old ones newest-fired first
  ok(w.active.join() === '1,2,3' || [...w.active].sort().join() === '1,2,3', `${tag}: Active has all 3 on alarms, including ZZZZ which is not in the scan or on any list (${w.active})`);
  ok(/^Active \(3\)$/.test(w.ahd) && /^Old \(3\)$/.test(w.ohd), `${tag}: the sections show their counts (${w.ahd} / ${w.ohd})`);
  ok(w.old.join() === '5,4,6', `${tag}: Old is sorted by last fired, newest first, never-fired last (${w.old})`);
  ok(/last fired 12\/8\/2026 9:30 AM ET/.test(w.text) && /last fired 12\/7\/2026 10:00 AM ET/.test(w.text) && /never fired/.test(w.text) && /last fired 12\/8\/2026 3:00 PM ET/.test(w.text), `${tag}: every row shows its last fired date and time`);
  ok(/OLDA/.test(w.text) && /fired a while ago/.test(w.text) && /not in the scan, not on any list/.test(w.text), `${tag}: ticker, condition and note are shown`);
  const ctl = await page.evaluate(() => { const r = document.querySelector('#ac-all-modal [data-acrule="4"]'); return { on: !!r.querySelector('.ac-sw.act'), rearm: !!r.querySelector('.ac-rearm'), tg: !!r.querySelector('.ac-sw.tg'), pc: !!r.querySelector('.ac-sw.pc'), ph: !!r.querySelector('.ac-sw.ph'), ed: !!r.querySelector('.ac-ed'), del: !!r.querySelector('.ac-del'), rep: /Repeat/i.test(r.innerText) || !!r.querySelector('.ac-sw.rep') }; });
  ok(ctl.on && ctl.rearm && ctl.tg && ctl.pc && ctl.ph && ctl.ed && ctl.del, `${tag}: the existing controls are on the row: On/Off, Re-arm, Telegram, Computer, Phone, Edit, Delete (${JSON.stringify(ctl)})`);
  const rep = await page.evaluate(() => [...document.querySelectorAll('#ac-all-modal [data-acrule="2"] button')].map(b => b.textContent.trim()).join('|')); ok(/Repeat/.test(rep), `${tag}: the Repeat switch is on the row (${rep})`);

  // same rows, same data as the Watchlist list
  await page.evaluate(() => { document.getElementById('ac-all-modal').style.display = 'none'; }); await showPage('page-watchlist'); await page.evaluate(() => _wlAlarmStrip());
  const norm = h => h.replace(/\s+/g, ' ');
  const same = await page.evaluate(() => { const strip = id => { const e = document.querySelector(`.ac-strip [data-acrule="${id}"]`); return e ? e.outerHTML.replace(/\s+/g, ' ') : null; }; acAllOpen(); const mine = id => { const e = document.querySelector(`#ac-all-modal [data-acrule="${id}"]`); return e ? e.outerHTML.replace(/\s+/g, ' ') : null; }; return [1, 2, 3, 4, 5, 6].map(i => strip(i) === mine(i)); });
  ok(same.every(Boolean), `${tag}: every row is the same HTML as the Watchlist list (${same.join()})`);
  // a change in one place shows everywhere
  await page.evaluate(() => acPatch(1, { to_phone: true })); await page.waitForTimeout(400);
  const ph1 = await page.evaluate(() => ({ win: document.querySelector('#ac-all-modal [data-acrule="1"] .ac-sw.ph')?.classList.contains('on'), list: document.querySelector('.ac-strip [data-acrule="1"] .ac-sw.ph')?.classList.contains('on') }));
  ok(ph1.win && ph1.list, `${tag}: Phone switched in the window shows in the Watchlist list at once (${JSON.stringify(ph1)})`);
  await page.evaluate(() => document.querySelector('.ac-strip [data-acrule="1"] .ac-sw.tg').click()); await page.waitForTimeout(400);
  ok(await page.evaluate(() => !document.querySelector('#ac-all-modal [data-acrule="1"] .ac-sw.tg').classList.contains('on')), `${tag}: Telegram switched in the Watchlist list shows in the window at once`);
  // the Journal's Watchlist list too
  await showJournal(); ok(await page.evaluate(() => !document.querySelector('.ac-strip [data-acrule="1"] .ac-sw.tg')?.classList.contains('on')), `${tag}: ...and in the Journal's Watchlist list`);
  await page.evaluate(() => { document.getElementById('ac-all-modal').style.display = 'flex'; acAllPaint(); });

  // fits
  const fit = await page.evaluate(() => { const m = document.getElementById('ac-all-modal'), vw = document.documentElement.clientWidth, c = m.querySelector('.ac-card').getBoundingClientRect(), bad = [];
    for (const e of m.querySelectorAll('.ac-card button, .ac-card input, .ac-item, .ac-last, .ac-hint')) { const b = e.getBoundingClientRect(); if (b.width && (b.left < -1 || b.right > vw + 1)) bad.push((e.className || e.tagName) + ' ' + Math.round(b.left) + '..' + Math.round(b.right)); }
    return { bad, side: m.scrollWidth <= m.clientWidth + 1, card: c.right <= vw + 1 && c.left >= -1 }; });
  ok(!fit.bad.length && fit.side && fit.card, `${tag}: the window fits the screen, nothing sticks out, no sideways scroll (${fit.bad.join(', ')})`);

  // re-arm
  await page.evaluate(() => document.querySelector('#ac-all-modal [data-acrule="4"] .ac-rearm').click()); await page.waitForTimeout(400);
  w = await win(); ok(w.active.includes(4) && !w.old.includes(4) && /^Active \(4\)$/.test(w.ahd) && /^Old \(2\)$/.test(w.ohd), `${tag}: Re-arm moves the alarm from Old to Active (${w.ahd} / ${w.ohd})`);
  ok(patches().at(-1)?.body?.active === true, `${tag}: Re-arm saved active = true`);

  // edit opens the alarm on top
  await page.evaluate(() => document.querySelector('#ac-all-modal [data-acrule="3"] .ac-ed').click()); await page.waitForTimeout(300);
  const ed = await page.evaluate(() => { const a = document.getElementById('ac-modal'), b = document.getElementById('ac-all-modal'); return { open: a.style.display === 'flex', above: +getComputedStyle(a).zIndex > +getComputedStyle(b).zIndex, sym: document.getElementById('ac-syms')?.value }; });
  ok(ed.open && ed.above && ed.sym === 'ZZZZ', `${tag}: Edit opens that alarm (ZZZZ, a ticker that is on no list) on top of the window`);
  await page.evaluate(() => acClose()); await page.waitForTimeout(150);

  // select, cancel, delete one, delete several
  w = await win(); ok(w.old.join() === '5,6', `${tag}: Old is now ${w.old}`);
  ok(await page.evaluate(() => document.getElementById('ac-all-del').disabled), `${tag}: "Delete selected" is off until something is ticked`);
  await page.evaluate(() => document.querySelector('#ac-all-modal [data-acall="5"] .ac-pickcb').click()); await page.waitForTimeout(120);
  await page.evaluate(() => document.getElementById('ac-all-del').click()); await page.waitForTimeout(150);
  w = await win(); ok(/Delete 1 alarm\? OLDB/.test(w.ask), `${tag}: it asks once and names the ticker (${w.ask})`);
  await page.evaluate(() => document.getElementById('ac-all-no').click()); await page.waitForTimeout(200);
  w = await win(); ok(w.ask === '' && dels().length === 0 && w.old.join() === '5,6', `${tag}: Cancel deletes nothing (${dels().length} deleted)`);
  await page.evaluate(() => document.getElementById('ac-all-del').click()); await page.waitForTimeout(150); await page.evaluate(() => document.getElementById('ac-all-yes').click()); await page.waitForTimeout(400);
  w = await win(); ok(dels().join() === '5' && w.old.join() === '6' && /^Old \(1\)$/.test(w.ohd) && !/OLDB/.test(w.text), `${tag}: delete one: only OLDB is gone (${dels()} / Old ${w.old})`);
  ok(db.rules.some(r => r.id === 3) && db.rules.some(r => r.id === 1), `${tag}: the other alarms are untouched`);
  // several: switch two off first so Old has three
  await page.evaluate(() => acPatch(3, { active: false })); await page.waitForTimeout(250); await page.evaluate(() => acPatch(2, { active: false })); await page.waitForTimeout(350);
  w = await win(); ok(w.old.length === 3, `${tag}: switching alarms off moves them to Old (${w.old})`);
  await page.evaluate(() => { for (const id of [3, 6]) document.querySelector(`#ac-all-modal [data-acall="${id}"] .ac-pickcb`).click(); }); await page.waitForTimeout(200);
  w = await win(); ok(/Delete selected \(2\)/.test(w.text), `${tag}: the button counts the ticked ones`);
  await page.evaluate(() => document.getElementById('ac-all-del').click()); await page.waitForTimeout(150); w = await win();
  ok(/Delete 2 alarms\?/.test(w.ask) && /ZZZZ/.test(w.ask) && /OLDC/.test(w.ask) && !/BBBB/.test(w.ask), `${tag}: it lists the tickers: ${w.ask}`);
  await page.evaluate(() => document.getElementById('ac-all-yes').click()); await page.waitForTimeout(400);
  w = await win(); ok(dels().sort().join() === '3,5,6' && w.old.join() === '2' && /^Old \(1\)$/.test(w.ohd), `${tag}: delete several: only the ticked ones are gone (${dels()})`);
  const mine = db.log.filter(l => l.method === 'DELETE').length; ok(mine === 2, `${tag}: two delete calls, nothing else deleted (${mine})`);
  ok(await page.evaluate(() => !document.querySelector('.ac-strip [data-acrule="3"]') && !document.querySelector('.ac-strip [data-acrule="6"]')), `${tag}: the Watchlist list lost them too`);

  // no alarms at all
  await page.evaluate(async () => { for (const r of AC.rules.filter(x => x.active)) await acPatch(r.id, { active: false }); }); await page.waitForTimeout(300);
  await page.evaluate(() => { for (const r of AC.rules) acAllPick(r.id, true); }); await page.waitForTimeout(150);
  await page.evaluate(() => document.getElementById('ac-all-del').click()); await page.waitForTimeout(150); await page.evaluate(() => document.getElementById('ac-all-yes').click()); await page.waitForTimeout(500);
  w = await win(); ok(w.none && /No alarms yet/.test(w.text) && !w.ahd, `${tag}: no alarms at all: a clear message, no empty sections (${w.text.slice(0, 120)})`);
  ok(db.rules.length === 0, `${tag}: everything deleted in the database`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' -> ' + errs[0].slice(0, 160) : ''}`);
  await browser.close();
}
for (const bt of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const phone of [false, true]) await run(bt[0], bt[1], phone);
srv.close(); process.exit(fails ? 1 : 0);
