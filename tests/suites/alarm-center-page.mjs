// Alarm center on the page: the bell next to a ticker, the form for the five types, the Alarms list with its switches and the horn master switch,
// the computer side (banner that stays until clicked, browser notification, Web Audio sound, "click to enable sound" chip, seen_at).
// Spoken alarms (STEP 250): the Say field, the voice after the sound, one alarm after another, the Test button, no voice when the browser has none.
// Mocked data only (made-up tickers, an in-memory stand-in for the two alarm tables); no Yahoo, no real login; the clock is fixed; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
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

async function run(bt, bname, ctxOpts, label) {
  const tag = `${bname}/${label}`, db = makeDb(), errs = [];
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errs.push(e.message));
  await page.addInitScript(() => {   // fake Web Audio + Notification so the sounds can be counted
    const A = window.__audio = { ctxs: 0, osc: [], resumes: 0, blocked: false, gesture: false };
    document.addEventListener('pointerdown', () => { A.gesture = true; }, true);
    class FakeCtx {
      constructor() { A.ctxs++; this.state = A.blocked ? 'suspended' : 'running'; this.currentTime = 0; this.destination = {}; }
      resume() { A.resumes++; if (A.blocked && !A.gesture) return new Promise(() => {}); this.state = 'running'; return Promise.resolve(); }
      createOscillator() { const o = { type: '', freqs: [], frequency: { setValueAtTime: f => o.freqs.push(f) }, connect() {}, start() {}, stop() {} }; A.osc.push(o); return o; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    }
    window.AudioContext = FakeCtx; window.webkitAudioContext = FakeCtx;
    const S = window.__speech = { calls: [], overlap: false, active: 0 };   // fake speechSynthesis: records every utterance and what was playing when it was asked for
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class { constructor(text) { this.text = text; } }, configurable: true, writable: true });
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [{ lang: 'fr-FR', name: 'F' }, { lang: 'en-GB', name: 'GB' }, { lang: 'en-US', name: 'US' }], cancel() {},
      speak(u) { if (S.active > 0) S.overlap = true; S.active++; S.calls.push({ text: u.text, osc: __audio.osc.length, lang: u.lang, rate: u.rate, pitch: u.pitch, voice: u.voice && u.voice.lang, vname: u.voice && u.voice.name }); setTimeout(() => { S.active--; u.onend && u.onend(); }, 20); } } });
    const N = window.__notes = { shown: [], asked: 0 };
    window.Notification = class { constructor(t, o) { N.shown.push({ t, o }); } static get permission() { return window.__perm || 'granted'; } static requestPermission() { N.asked++; return Promise.resolve('granted'); } };
  });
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
    if (m === 'GET' && mm[1] === 'alarm_events' && db.noVoiceColumn && (u.searchParams.get('select') || '').includes('voice')) { db.log.push({ method: 'GET', table: 'alarm_events', query: u.searchParams.toString(), body: null }); return route.fulfill({ status: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '42703', message: 'column alarm_events.voice does not exist' }) }); }   // the database before migration 20261254
    const out = db.handle(m, mm[1], u.searchParams, body);
    return route.fulfill({ status: m === 'GET' ? 200 : 204, headers: { 'content-type': 'application/json' }, body: m === 'GET' ? JSON.stringify(out) : '' });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof acOpen === 'function' && typeof getSupabaseAsync === 'function' && typeof jrInit === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', status: 'active' }; AC.gap = { ding: 30, horn: 60 }; });
  const ids = (sel) => page.evaluate(s => [...document.querySelectorAll(s)].map(e => e.id), sel);
  const fill = async (o) => { for (const [k, v] of Object.entries(o)) await page.fill('#' + k, String(v)); };
  const modalOpen = () => page.evaluate(() => getComputedStyle(document.getElementById('ac-modal') || document.body).display === 'flex');

  // ── the bell next to a ticker ──
  const bell = await page.evaluate(() => { const d = document.createElement('div'); d.id = 'bell-test'; d.innerHTML = _wlSymBtns('NVDA'); document.body.appendChild(d); return { n: d.querySelectorAll('.wl-symbtn').length, bell: !!d.querySelector('[data-acbell="NVDA"]'), title: d.querySelector('[data-acbell]')?.title }; });
  ok(bell.bell && bell.n === 3, `${tag}: a 🔔 button sits with the News and Single Pattern buttons (${bell.n} small buttons)`);
  await page.evaluate(() => { SPA.me = { role: 'user' }; document.getElementById('bell-test').innerHTML = _wlSymBtns('NVDA'); });
  ok(await page.evaluate(() => !document.querySelector('#bell-test [data-acbell]')) , `${tag}: other accounts get no bell (the Telegram chat is the owner's)`);
  await page.evaluate(() => { acOpen('NVDA'); });
  ok(!(await modalOpen()), `${tag}: other accounts cannot open the alarm form`);
  await page.evaluate(() => { SPA.me = { role: 'admin', status: 'active' }; document.getElementById('bell-test').innerHTML = _wlSymBtns('NVDA'); });
  await page.locator('#bell-test [data-acbell="NVDA"]').click();
  ok(await modalOpen(), `${tag}: the bell opens the alarm form`);

  // ── the form: every type has its own fields; Telegram and Computer are ticked by default ──
  const types = await page.evaluate(() => [...document.querySelectorAll('#ac-type option')].map(o => o.value + ':' + o.textContent.trim()));
  ok(types.join('|') === '1:1 · Price level|2:2 · % move|3:3 · Volume spike|4:4 · Volume reached|5:5 · MAG 7+ horn', `${tag}: five types to pick from (${types.join(' | ')})`);
  ok(await page.evaluate(() => document.getElementById('ac-tg').checked && document.getElementById('ac-pc').checked && !document.getElementById('ac-rep').checked && document.getElementById('ac-syms').value === 'NVDA'), `${tag}: Telegram ☑ Computer ☑ Repeat ☐, the ticker is filled in`);
  const fieldsFor = async t => { await page.selectOption('#ac-type', String(t)); return ids('#ac-fields input, #ac-fields select'); };
  ok((await fieldsFor(1)).join() === 'ac-syms,ac-dir,ac-level', `${tag}: type 1 fields: ticker, above/below, price`);
  ok((await fieldsFor(2)).join() === 'ac-syms,ac-pct,ac-win,ac-dirm', `${tag}: type 2 fields: ticker, %, 1 or 5 minutes, direction`);
  ok((await fieldsFor(3)).join() === 'ac-syms,ac-mult', `${tag}: type 3 fields: ticker, × normal`);
  ok((await fieldsFor(4)).join() === 'ac-syms,ac-shares', `${tag}: type 4 fields: ticker, shares`);
  const f5 = await fieldsFor(5);
  ok(f5[0] === 'ac-all' && f5.filter(x => x === '').length === 14 && f5.includes('ac-pct') && f5.includes('ac-dirm') && !f5.includes('ac-syms'), `${tag}: type 5 fields: all-14 box, 14 stock boxes, %, direction (no ticker box)`);
  ok(await page.evaluate(() => document.getElementById('ac-rep').checked), `${tag}: the horn starts with Repeat ticked`);

  // ── save one of each type ──
  await page.selectOption('#ac-type', '1'); await page.fill('#ac-syms', 'NVDA'); ok(await page.evaluate(() => { const i = document.getElementById('ac-say'); return !!i && i.maxLength === 120 && i.placeholder === 'e.g. TSLA is moving to the 420 level'; }), `${tag}: the form has a Say field (max 120, with the example as placeholder)`);
  await fill({ 'ac-level': '127.5', 'ac-note': 'breakout', 'ac-say': '  NVDA is at the 127 level  ' }); await page.selectOption('#ac-dir', 'below');
  await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  let b = lastPost(db);
  ok(JSON.stringify(b) === JSON.stringify({ type: 1, to_telegram: true, to_computer: true, repeat: false, note: 'breakout', say: 'NVDA is at the 127 level', symbols: ['NVDA'], params: { level: 127.5, direction: 'below' } }), `${tag}: type 1 saved (with the trimmed Say text): ${JSON.stringify(b)}`);
  ok((await page.locator('#ac-list .ac-item').count()) === 1 && /NVDA/.test(await page.locator('#ac-list .ac-item').innerText()), `${tag}: the new alarm shows under the form`);
  await page.selectOption('#ac-type', '2'); await page.fill('#ac-syms', 'nvda'); await fill({ 'ac-pct': '3' }); await page.selectOption('#ac-win', '5'); await page.selectOption('#ac-dirm', 'up'); await page.locator('#ac-rep').check(); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(b.type === 2 && b.repeat === true && JSON.stringify(b.params) === '{"pct":3,"window":5,"dir":"up"}' && b.symbols[0] === 'NVDA', `${tag}: type 2 saved (5 minutes, up, repeat): ${JSON.stringify(b.params)}`);
  await page.selectOption('#ac-type', '3'); await fill({ 'ac-mult': '4' }); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(b.type === 3 && JSON.stringify(b.params) === '{"mult":4}', `${tag}: type 3 saved: ${JSON.stringify(b.params)}`);
  await page.selectOption('#ac-type', '4'); await fill({ 'ac-shares': '10M' }); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(b.type === 4 && b.params.shares === 10000000, `${tag}: type 4 saved: 10M = ${b.params.shares}`);
  await page.selectOption('#ac-type', '5'); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(b.type === 5 && b.symbols === null && JSON.stringify(b.params) === '{"pct":0.5,"dir":"either"}' && b.repeat === true, `${tag}: type 5 saved for all 14 (symbols null, 0.5%, either, repeat): ${JSON.stringify(b)}`);
  await page.selectOption('#ac-type', '5'); await page.locator('#ac-all').uncheck(); await page.locator('.ac-mag-cb[value="NVDA"]').check(); await page.locator('.ac-mag-cb[value="AMD"]').check(); await fill({ 'ac-pct': '0.8' }); await page.selectOption('#ac-dirm', 'down'); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(b.type === 5 && JSON.stringify(b.symbols) === '["AMD","NVDA"]' && b.params.pct === 0.8 && b.params.dir === 'down', `${tag}: type 5 saved for chosen stocks: ${JSON.stringify(b.symbols)} ${JSON.stringify(b.params)}`);
  const before = posts(db).length;
  await page.selectOption('#ac-type', '5'); await page.locator('#ac-all').uncheck(); await page.locator('.ac-save').click(); await page.waitForTimeout(200);
  ok(posts(db).length === before, `${tag}: type 5 with no stock picked is not saved`);
  // switches and checks
  await page.selectOption('#ac-type', '1'); await page.fill('#ac-syms', 'AMD'); await fill({ 'ac-level': '100' }); await page.locator('#ac-tg').uncheck(); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(b.to_telegram === false && b.to_computer === true, `${tag}: Telegram switched off, Computer on`);
  await page.selectOption('#ac-type', '1'); await page.fill('#ac-syms', 'AMD'); await fill({ 'ac-level': '101' }); await page.locator('#ac-tg').check(); await page.locator('#ac-pc').uncheck(); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(b.to_telegram === true && b.to_computer === false, `${tag}: Computer switched off, Telegram on`);
  const n1 = posts(db).length;
  await page.selectOption('#ac-type', '1'); await page.fill('#ac-syms', 'AMD'); await fill({ 'ac-level': '102' }); await page.locator('#ac-tg').uncheck(); await page.locator('#ac-pc').uncheck(); await page.locator('.ac-save').click(); await page.waitForTimeout(200);
  ok(posts(db).length === n1, `${tag}: both switches off is refused`);
  await page.locator('#ac-tg').check(); await page.locator('#ac-pc').check();
  await fill({ 'ac-level': '' }); await page.locator('.ac-save').click(); await page.waitForTimeout(200);
  ok(posts(db).length === n1, `${tag}: an empty price is refused`);
  await page.fill('#ac-level', '0'); await page.locator('.ac-save').click(); await page.waitForTimeout(200);
  await page.fill('#ac-syms', 'not a ticker!'); await page.fill('#ac-level', '5'); await page.locator('.ac-save').click(); await page.waitForTimeout(200);
  ok(posts(db).length === n1, `${tag}: a price of 0 and a bad ticker are refused`);
  ok((await page.evaluate(() => !!window.Notification && Notification.permission)) === 'granted' && await page.evaluate(() => window.__notes.asked) === 0, `${tag}: no notification question while permission is already granted`);

  // ── list under the form: On / Off, edit, delete ──
  await page.evaluate(() => { acOpen('NVDA'); });
  const firstId = db.rules.find(r => r.symbols && r.symbols[0] === 'NVDA' && r.type === 1).id;
  await page.locator(`#ac-list [data-acrule="${firstId}"] .ac-sw.act`).click(); await page.waitForTimeout(300);
  ok(db.rules.find(r => r.id === firstId).active === false && /Off/.test(await page.locator(`#ac-list [data-acrule="${firstId}"] .ac-sw.act`).innerText()), `${tag}: the On/Off switch turns the alarm Off (and back On)`);
  await page.locator(`#ac-list [data-acrule="${firstId}"] .ac-sw.act`).click(); await page.waitForTimeout(300);
  ok(db.rules.find(r => r.id === firstId).active === true, `${tag}: ...and On again`);
  await page.locator(`#ac-list [data-acrule="${firstId}"] .ac-ed`).click();
  ok(await page.evaluate(() => document.getElementById('ac-level').value === '127.5' && document.getElementById('ac-dir').value === 'below' && document.getElementById('ac-note').value === 'breakout' && document.getElementById('ac-say').value === 'NVDA is at the 127 level'), `${tag}: Edit fills the form with the alarm (Say text too)`);
  await fill({ 'ac-level': '130' }); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  ok(db.rules.find(r => r.id === firstId).params.level === 130 && db.log.some(l => l.method === 'PATCH' && l.query === `id=eq.${firstId}`), `${tag}: Save changes updates the same alarm (level 130)`);
  const nBefore = db.rules.length;
  await page.locator(`#ac-list [data-acrule="${firstId}"] .ac-del`).click(); await page.waitForTimeout(300);
  ok(db.rules.length === nBefore - 1 && !db.rules.some(r => r.id === firstId), `${tag}: Delete removes the alarm`);
  await page.evaluate(() => acClose());

  // ── the old entry points make type-1 rules ──
  const nb = posts(db).length;
  await page.evaluate(() => showAlarmForm('TSLA', 250.456, 'below'));
  ok(await page.evaluate(() => document.getElementById('ac-type').value === '1' && document.getElementById('ac-level').value === '250.46' && document.getElementById('ac-dir').value === 'below' && document.getElementById('ac-syms').value === 'TSLA' && document.getElementById('ac-tg').checked && document.getElementById('ac-pc').checked), `${tag}: "Arm alarm at this level" opens a type-1 form with the level, direction and both switches on`);
  await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  b = lastPost(db); ok(posts(db).length === nb + 1 && b.type === 1 && b.symbols[0] === 'TSLA' && b.params.level === 250.46 && b.to_telegram && b.to_computer && !b.repeat, `${tag}: ...and saves a type-1 rule: ${JSON.stringify(b.params)}`);
  await page.evaluate(() => acClose());
  await page.evaluate(() => armAlarm('IBM', 267.5, 'above', 'old way'));
  await page.waitForTimeout(300); b = lastPost(db);
  ok(b.type === 1 && b.symbols[0] === 'IBM' && b.params.level === 267.5 && b.to_telegram && b.to_computer && b.note === 'old way' && !db.log.some(l => l.table === 'alarms'), `${tag}: the Watchlist's armAlarm writes a type-1 rule, never the old table`);

  // ── the Alarms list in the Watchlist page and the horn master switch ──
  await page.evaluate(async () => { document.querySelectorAll('.page').forEach(x => x.classList.remove('active')); const pg = document.getElementById('page-watchlist'); pg.classList.add('active'); pg.style.display = 'block'; await acLoad(); });
  const strip = page.locator('#wl-alarm-strip');
  ok(await strip.isVisible() || await page.evaluate(() => getComputedStyle(document.getElementById('wl-alarm-strip')).display === 'block'), `${tag}: the Alarms list is filled in`);
  const rows = await page.evaluate(() => [...document.querySelectorAll('#wl-alarm-strip .ac-item')].map(r => ({ id: r.dataset.acrule, sw: [...r.querySelectorAll('.ac-sw')].map(s => s.textContent.trim()).join('/'), del: !!r.querySelector('.ac-del') })));
  ok(rows.length === db.rules.length && rows.every(r => r.sw === 'On/Telegram/Computer/Phone/Repeat' || r.sw === 'Off/Telegram/Computer/Phone/Repeat') && rows.every(r => r.del), `${tag}: every alarm has On/Off, Telegram, Computer, Phone, Repeat (STEP 258) and delete (${rows.length} alarms)`);
  const rid = db.rules.find(r => r.symbols && r.symbols[0] === 'IBM').id;
  const sw = cls => page.locator(`#wl-alarm-strip [data-acrule="${rid}"] .ac-sw.${cls}`);
  await sw('tg').click(); await page.waitForTimeout(250);
  ok(db.rules.find(r => r.id === rid).to_telegram === false, `${tag}: the Telegram switch in the list turns Telegram off for that alarm`);
  await sw('pc').click(); await page.waitForTimeout(250);
  ok(db.rules.find(r => r.id === rid).to_computer === false, `${tag}: the Computer switch turns Computer off`);
  await sw('act').click(); await page.waitForTimeout(250);
  ok(db.rules.find(r => r.id === rid).active === false, `${tag}: the On/Off switch in the list`);
  await page.locator(`#wl-alarm-strip [data-acrule="${rid}"] .ac-del`).click(); await page.waitForTimeout(250);
  ok(!db.rules.some(r => r.id === rid), `${tag}: delete in the list`);
  const hornOn = () => db.rules.filter(r => r.type === 5).map(r => r.active);
  ok(hornOn().length === 2 && hornOn().every(x => x), `${tag}: two horn alarms exist and are on`);
  await page.locator('#wl-alarm-strip .ac-sw.horn').click(); await page.waitForTimeout(300);
  ok(hornOn().every(x => x === false) && db.log.some(l => l.method === 'PATCH' && l.query === 'type=eq.5' && l.body.active === false) && /Off/.test(await page.locator('#wl-alarm-strip .ac-sw.horn').innerText()), `${tag}: the MAG 7+ horn master switch turns every type-5 alarm off (and leaves the others alone)`);
  ok(db.rules.filter(r => r.type !== 5).every(r => r.active), `${tag}: ...the other types are still on`);
  await page.locator('#wl-alarm-strip .ac-sw.horn').click(); await page.waitForTimeout(300);
  ok(hornOn().every(x => x === true), `${tag}: ...and on again`);

  // ── the computer side ──
  const audio = () => page.evaluate(() => ({ ctxs: __audio.ctxs, osc: __audio.osc.map(o => ({ type: o.type, f: o.freqs.join(',') })) }));
  db.events.push({ id: 101, symbol: 'XYZ', to_computer: true, seen_at: null, horn: false, text: '🔔 <b>ALARM XYZ $12.34</b> · ⬆️ crossed above $12.30 · +2.1% today\n📝 &lt;b&gt;x&lt;/b&gt; &amp; y', say: 'XYZ crossed above 12.3 dollars', px: 12.34, fired_at: NOW });
  await page.evaluate(() => { __audio.osc.length = 0; });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(500);
  const banner = await page.evaluate(() => [...document.querySelectorAll('.ac-banner')].map(x => ({ t: x.textContent, horn: x.classList.contains('horn'), role: x.getAttribute('role') })));
  ok(banner.length === 1 && banner[0].t.startsWith('🔔 ALARM XYZ $12.34 · ⬆️ crossed above $12.30 · +2.1% today\n📝 <b>x</b> & y') && !banner[0].horn && banner[0].role === 'alert', `${tag}: a banner shows the alarm text (tags removed, note text readable): ${JSON.stringify(banner[0]?.t)}`);
  const top = await page.evaluate(() => document.querySelector('.ac-banner').getBoundingClientRect().top);
  ok(top >= 0 && top < 60, `${tag}: the banner sits at the top of the screen (top ${Math.round(top)}px)`);
  let a = await audio();
  ok(a.osc.length === 2 && a.osc.every(o => o.type === 'sine') && a.osc.map(o => o.f).join('|') === '880|1320', `${tag}: types 1-4 play a short ding (two sine tones: ${a.osc.map(o => o.type + ' ' + o.f).join(' + ')})`);
  const speech = () => page.evaluate(() => ({ calls: __speech.calls.map(c => ({ ...c })), overlap: __speech.overlap }));
  let sp = await speech();
  ok(sp.calls.length === 1 && sp.calls[0].text === 'X, Y, Z crossed above 12.3 dollars' && sp.calls[0].osc === 2, `${tag}: after the ding the Say text is spoken once (the two ding tones were already made: ${JSON.stringify(sp.calls)})`);
  ok(sp.calls[0].lang === 'en-US' && sp.calls[0].rate === 1 && sp.calls[0].voice === 'en-US', `${tag}: English (US) voice, normal rate`);
  ok((await db.events[0].seen_at) !== null && db.log.some(l => l.method === 'PATCH' && l.table === 'alarm_events' && decodeURIComponent(l.query) === 'id=in.(101)' && l.body.seen_at), `${tag}: seen_at is set once it was shown`);
  ok(await page.evaluate(() => window.__notes.shown.length) === 1 && (await page.evaluate(() => window.__notes.shown[0].t)) === '🔔 ALARM XYZ $12.34 · ⬆️ crossed above $12.30 · +2.1% today', `${tag}: a browser notification was shown (permission granted)`);
  await page.waitForTimeout(3500);
  ok(await page.locator('.ac-banner').count() === 1, `${tag}: the banner stays on screen (3.5 s later it is still there)`);
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(200);
  ok(await page.locator('.ac-banner').count() === 1 && (await audio()).osc.length === 2, `${tag}: the same alarm is never shown twice`);
  await page.locator('.ac-banner').click();
  ok(await page.locator('.ac-banner').count() === 0, `${tag}: a click closes the banner`);
  // horn
  db.events.push({ id: 102, symbol: 'NVDA', to_computer: true, seen_at: null, horn: true, text: '🚨🚨 <b>MAG 7+ FAST MOVE — NVDA +0.6% IN 1 MIN</b> 🚨🚨 · $127.40 (from $126.64)', say: 'MAG 7 fast move. NVDA up 0.6 percent in one minute', px: 127.4, fired_at: NOW });
  await page.evaluate(() => { __audio.osc.length = 0; __speech.calls.length = 0; });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(500);
  a = await audio();
  ok(a.osc.length === 4 && a.osc.every(o => o.type === 'sawtooth') && a.osc.map(o => o.f).join('|') === '698|523|698|523', `${tag}: type 5 plays the two-tone horn twice (${a.osc.map(o => o.f).join(' ')})`);
  sp = await speech();
  ok(sp.calls.length === 2 && sp.calls.every(c => c.text === 'MAG 7 fast move. N, V, D, A up 0.6 percent in one minute' && c.osc === 4), `${tag}: type 5 is spoken twice, after the second horn (4 horn tones were made before each) (${sp.calls.length} times)`);
  ok(await page.evaluate(() => document.querySelector('.ac-banner').classList.contains('horn')) && /MAG 7\+ FAST MOVE — NVDA \+0\.6% IN 1 MIN/.test(await page.locator('.ac-banner').innerText()), `${tag}: the horn banner is the red one`);
  await page.locator('.ac-banner').click();
  // an event that must not run script, and one that is not for the computer
  db.events.push({ id: 103, symbol: 'EVIL', to_computer: true, seen_at: null, horn: false, text: 'EVIL <img src=x onerror="window.__xss=1"> <script>window.__xss=2</script>', px: 1, fired_at: NOW });
  db.events.push({ id: 104, symbol: 'TGONLY', to_computer: false, seen_at: null, horn: false, text: 'telegram only', px: 1, fired_at: NOW });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(400);
  ok(await page.evaluate(() => !window.__xss && !document.querySelector('.ac-banner img, .ac-banner script')) && await page.locator('.ac-banner').count() === 1, `${tag}: alarm text is shown as plain text (no script, no image), and a Telegram-only event is not shown`);
  await page.locator('.ac-banner').click();
  ok(db.events.find(e => e.id === 104).seen_at === null, `${tag}: an event that is not for the computer is left alone`);

  // ── sound blocked until a click ──
  await page.evaluate(() => { __audio.blocked = true; __audio.gesture = false; AC.ctx = null; __audio.osc.length = 0; __speech.calls.length = 0; });
  db.events.push({ id: 105, symbol: 'NVDA', to_computer: true, seen_at: null, horn: true, text: '🚨🚨 <b>MAG 7+ FAST MOVE — NVDA +0.7% IN 1 MIN</b> 🚨🚨', say: 'MAG 7 fast move. NVDA up 0.7 percent in one minute', px: 1, fired_at: NOW });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(900);
  ok(await page.locator('#ac-chip').count() === 1 && /click to enable alarm sound/.test(await page.locator('#ac-chip').innerText()) && (await audio()).osc.length === 0 && (await speech()).calls.length === 0, `${tag}: sound blocked: the "🔊 click to enable alarm sound" chip shows, nothing plays and nothing is spoken`);
  ok(await page.locator('.ac-banner').count() === 1, `${tag}: ...the banner still shows`);
  await page.locator('#ac-chip').click(); await page.waitForTimeout(700);
  a = await audio();
  ok(await page.locator('#ac-chip').count() === 0 && a.osc.length === 4 && a.osc[0].type === 'sawtooth' && (await speech()).calls.length === 2, `${tag}: one click on the chip removes it, plays the horn that was waiting (${a.osc.length} tones) and then speaks it twice`);
  await page.locator('.ac-banner').click();

  // ── several alarms at once: one after another, never on top of each other ──
  await page.evaluate(() => { __audio.blocked = false; AC.ctx = null; __audio.osc.length = 0; __speech.calls.length = 0; __speech.overlap = false; });
  db.events.push({ id: 201, symbol: 'AAA', to_computer: true, seen_at: null, horn: false, text: 'a', say: 'AAA first', px: 1, fired_at: NOW },
    { id: 202, symbol: 'BBB', to_computer: true, seen_at: null, horn: true, text: 'b', say: 'BBB horn', px: 1, fired_at: NOW },
    { id: 203, symbol: 'CCC', to_computer: true, seen_at: null, horn: false, text: 'c', say: 'CCC third', px: 1, fired_at: NOW },
    { id: 204, symbol: 'DDD', to_computer: true, seen_at: null, horn: false, text: 'd', say: null, px: 1, fired_at: NOW });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(1500);
  sp = await speech();
  ok(sp.calls.map(c => c.text).join('|') === 'A, A, A first|B, B, B horn|B, B, B horn|C, C, C third' && !sp.overlap, `${tag}: four alarms at once: spoken in order, the horn twice, nothing on top of anything, an alarm with no text says nothing (${sp.calls.map(c => c.text).join(' | ')})`);
  ok(sp.calls.map(c => c.osc).join() === '2,6,6,8', `${tag}: each voice starts after its own sound and before the next alarm's sound (tones made so far: ${sp.calls.map(c => c.osc).join(',')})`);
  ok(await page.locator('.ac-banner').count() === 4, `${tag}: all four banners are on screen`);
  await page.evaluate(() => document.querySelectorAll('.ac-banner').forEach(x => x.click()));

  // ── the 🔊 Test button: the sound and the voice, nothing saved ──
  await page.evaluate(() => { __audio.osc.length = 0; __speech.calls.length = 0; });
  await page.evaluate(() => acOpen('TSLA', { type: 1 })); await page.fill('#ac-level', '420'); const postsBefore = db.log.filter(l => l.method !== 'GET').length;
  await page.locator('.ac-test').click(); await page.waitForTimeout(700);
  sp = await speech(); a = await audio();
  ok(sp.calls.length === 1 && sp.calls[0].text === 'T, S, L, A crossed above 420 dollars' && a.osc.length === 2, `${tag}: Test with no Say text: the ding, then the automatic text "${sp.calls[0]?.text}"`);
  await page.fill('#ac-say', 'TSLA is moving to the 420 level'); await page.evaluate(() => { __audio.osc.length = 0; __speech.calls.length = 0; });
  await page.locator('.ac-test').click(); await page.waitForTimeout(700);
  sp = await speech();
  ok(sp.calls.length === 1 && sp.calls[0].text === 'T, S, L, A is moving to the 420 level', `${tag}: Test with a Say text speaks it`);
  await page.selectOption('#ac-type', '5'); await page.evaluate(() => { __audio.osc.length = 0; __speech.calls.length = 0; }); await page.fill('#ac-say', '');
  await page.locator('.ac-test').click(); await page.waitForTimeout(900);
  sp = await speech(); a = await audio();
  ok(a.osc.length === 4 && a.osc[0].type === 'sawtooth' && sp.calls.length === 2 && sp.calls[0].text === 'MAG 7 fast move. N, V, D, A up 0.5 percent in one minute', `${tag}: Test of the horn: two horn tones twice, then the automatic text twice (${sp.calls[0]?.text})`);
  ok(db.log.filter(l => l.method !== 'GET').length === postsBefore, `${tag}: Test saves nothing`);
  const autos = await page.evaluate(() => [acAutoSay(2, 'XYZ', { pct: 3.2, window: 1, dir: 'up' }), acAutoSay(2, 'XYZ', { pct: 2.5, window: 5, dir: 'down' }), acAutoSay(3, 'XYZ', { mult: 4 }), acAutoSay(4, 'XYZ', { shares: 10000000 }), acAutoSay(4, 'XYZ', { shares: 750000 }), acAutoSay(1, 'XYZ', { level: 0.5, direction: 'below' })]);
  ok(autos.join(' / ') === 'XYZ up 3.2 percent in one minute / XYZ down 2.5 percent in five minutes / XYZ volume spike, 4 times normal / XYZ volume reached 10 million / XYZ volume reached 750 thousand / XYZ crossed below 0.5 dollars', `${tag}: the automatic words of the Test button match the database's (${autos.join(' / ')})`);
  await page.evaluate(() => acClose());

  // ── STEP 305: the tickers are spelled, and the most natural voice is used ──
  await page.evaluate(() => { __audio.osc.length = 0; __speech.calls.length = 0; AC.voice = null; });
  await page.evaluate(() => acAnnounce({ say: 'Watch HTCR — volume and price now.', symbol: 'HTCR', horn: false }));
  await page.evaluate(() => acAnnounce({ say: 'AMD good news: OpenAI Helped AMD Beat Blackwell. MAG 7 fast move.', symbol: 'AMD', horn: false }));
  sp = await speech();
  ok(sp.calls.map(c => c.text).join(' | ') === 'Watch H, T, C, R — volume and price now. | A, M, D good news: OpenAI Helped A, M, D Beat Blackwell. MAG 7 fast move.', `${tag}: what is spoken has the tickers spelled (${sp.calls.map(c => c.text).join(' | ')})`);
  ok(sp.calls.every(c => c.rate === 1 && c.pitch === 1 && c.vname === 'US'), `${tag}: rate 1, pitch 1, and with only plain voices the US English one`);
  // a Premium voice is offered: it wins over a known natural voice, and it is chosen once (the list is not asked again for every sentence)
  await page.evaluate(() => { window.__voiceAsks = 0; window.__voices = [{ lang: 'en-US', name: 'Samantha' }, { lang: 'en-US', name: 'Zoe (Premium)' }, { lang: 'fr-FR', name: 'Amelie (Premium)' }];
    speechSynthesis.getVoices = () => { window.__voiceAsks++; return window.__voices; }; AC.voice = null; __speech.calls.length = 0; });
  await page.evaluate(() => acSpeak('one')); await page.evaluate(() => acSpeak('two'));
  sp = await speech(); const asks = await page.evaluate(() => window.__voiceAsks);
  ok(sp.calls.length === 2 && sp.calls.every(c => c.vname === 'Zoe (Premium)'), `${tag}: a Premium English voice is preferred (${sp.calls.map(c => c.vname).join(', ')})`);
  ok(asks === 1, `${tag}: the voice is chosen once and kept (the list was read ${asks} time)`);
  // the list arrives late: first nothing, then voices appear and the browser says so
  await page.evaluate(() => { window.__voices = []; AC.voice = null; AC.voiceWatch = false; speechSynthesis.onvoiceschanged = null; __speech.calls.length = 0; });
  await page.evaluate(() => acSpeak('early'));
  await page.evaluate(() => { window.__voices = [{ lang: 'en-US', name: 'Alex' }, { lang: 'en-US', name: 'Evan (Enhanced)' }]; speechSynthesis.onvoiceschanged && speechSynthesis.onvoiceschanged(); });
  await page.evaluate(() => acSpeak('late'));
  sp = await speech();
  ok(sp.calls.length === 2 && sp.calls[0].vname === undefined && sp.calls[1].vname === 'Evan (Enhanced)', `${tag}: no voices yet: still spoken; when they load, the Enhanced one is chosen (${sp.calls.map(c => c.vname).join(', ')})`);
  await page.evaluate(() => { speechSynthesis.getVoices = () => [{ lang: 'fr-FR', name: 'F' }, { lang: 'en-GB', name: 'GB' }, { lang: 'en-US', name: 'US' }]; AC.voice = null; AC.voiceWatch = false; });

  // ── STEP 306: voice = false shows the banner only: no sound, no voice, a silent notification ──
  await page.evaluate(() => { __audio.osc.length = 0; __speech.calls.length = 0; __notes.shown.length = 0; });
  const banners0 = await page.locator('.ac-banner').count();
  db.events.push({ id: 9201, symbol: 'HTCR', to_computer: true, seen_at: null, horn: false, voice: false, text: 'Watch HTCR — volume and price now.', say: 'Watch HTCR — volume and price now.', px: 1.5, fired_at: NOW });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(400);
  ok(await page.locator('.ac-banner').count() === banners0 + 1 && (await page.locator('.ac-banner').last().innerText()).startsWith('Watch HTCR — volume and price now.'), `${tag}: a silent alert still shows its banner`);
  ok((await audio()).osc.length === 0 && (await speech()).calls.length === 0, `${tag}: voice = false: no ding and no voice`);
  ok(await page.evaluate(() => __notes.shown.length === 1 && __notes.shown[0].o.silent === true), `${tag}: its browser notification is silent`);
  ok(db.events.find(e => e.id === 9201).seen_at != null, `${tag}: it is marked seen`);
  db.events.push({ id: 9202, symbol: 'HTCR', to_computer: true, seen_at: null, horn: false, voice: true, text: 'HTCR good news: Test Corp Wins Contract.', say: 'HTCR good news: Test Corp Wins Contract.', px: 1.5, fired_at: NOW });
  db.events.push({ id: 9203, symbol: 'TSLA', to_computer: true, seen_at: null, horn: false, voice: false, text: 'TSLA on watch', say: 'TSLA on watch', px: 9, fired_at: NOW });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(600);
  sp = await speech();
  ok(sp.calls.length === 1 && sp.calls[0].text === 'H, T, C, R good news: Test Corp Wins Contract.' && (await audio()).osc.length === 2, `${tag}: two alerts at once: only the voice = true one is heard (one ding, one sentence: ${sp.calls.map(c => c.text).join(' | ')})`);
  ok(await page.locator('.ac-banner').count() === banners0 + 3, `${tag}: all three banners are on screen`);
  // the database does not have the column yet: the page asks again without it, remembers that, and speaks as before
  await page.evaluate(() => { __audio.osc.length = 0; __speech.calls.length = 0; });
  db.noVoiceColumn = true; const g0b = db.log.length;
  db.events.push({ id: 9204, symbol: 'ABC', to_computer: true, seen_at: null, horn: false, text: 'ABC crossed', say: 'ABC crossed above 5 dollars', px: 5, fired_at: NOW });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(500);
  const asked = db.log.slice(g0b).filter(l => l.method === 'GET' && l.table === 'alarm_events').map(l => /voice/.test(decodeURIComponent(l.query)));
  ok(asked.join() === 'true,false' && (await speech()).calls.length === 1 && await page.evaluate(() => AC.noVoiceCol === true), `${tag}: before the migration: asked with voice, then without, spoken as before (${asked.join()})`);
  db.events.push({ id: 9205, symbol: 'ABC', to_computer: true, seen_at: null, horn: false, text: 'ABC again', say: 'ABC again', px: 5, fired_at: NOW }); const g1b = db.log.length;
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(300);
  ok(db.log.slice(g1b).filter(l => l.method === 'GET' && l.table === 'alarm_events').every(l => !/voice/.test(decodeURIComponent(l.query))), `${tag}: and it does not ask for the missing column again`);
  db.noVoiceColumn = false; await page.evaluate(() => { AC.noVoiceCol = false; document.querySelectorAll('.ac-banner').forEach(b => b.remove()); });

  // ── a browser without speechSynthesis: no voice, no error, banner and sound still work ──
  await page.evaluate(() => { Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true }); __audio.osc.length = 0; __speech.calls.length = 0; });
  const errsBefore = errs.length;
  db.events.push({ id: 301, symbol: 'ZZZ', to_computer: true, seen_at: null, horn: false, text: 'ZZZ alarm', say: 'ZZZ should stay silent', px: 1, fired_at: NOW });
  await page.evaluate(async () => { await acPoll(); }); await page.waitForTimeout(500);
  ok(await page.locator('.ac-banner').count() === 1 && (await audio()).osc.length === 2 && (await speech()).calls.length === 0 && errs.length === errsBefore, `${tag}: no speechSynthesis: the banner and the ding still work, nothing is said, no error`);
  await page.evaluate(() => { document.querySelectorAll('.ac-banner').forEach(x => x.click()); });
  await page.evaluate(() => acOpen('TSLA', { type: 1 })); await page.fill('#ac-level', '420'); await page.locator('.ac-test').click(); await page.waitForTimeout(500);
  ok(errs.length === errsBefore, `${tag}: the Test button without speechSynthesis does not break either`);
  await page.evaluate(() => acClose());

  // ── STEP 310: "Clear all (N)" on top of the banner stack: screen only, nothing is written anywhere ──
  await page.evaluate(() => document.querySelectorAll('.ac-banner, .ac-clear').forEach(x => x.remove()));
  const show = n => page.evaluate(k => { for (let i = 0; i < k; i++) acShow({ id: 9000 + Math.floor(Math.random() * 1e6), symbol: 'TST', text: 'Test banner ' + i, voice: false }); }, n);
  const clr = page.locator('.ac-clear');
  await show(1);
  ok(await page.locator('.ac-banner').count() === 1 && await clr.count() === 0, `${tag}: one banner: no Clear all button`);
  await show(2);
  ok(await page.locator('.ac-banner').count() === 3 && await clr.count() === 1 && (await clr.innerText()) === '✕ Clear all (3)', `${tag}: three banners: "✕ Clear all (3)"`);
  ok(await page.evaluate(() => document.querySelector('#ac-banners').firstElementChild.classList.contains('ac-clear')), `${tag}: the button is at the TOP of the stack`);
  const geo = await page.evaluate(() => { const b = document.querySelector('.ac-clear').getBoundingClientRect(), a = document.querySelector('.ac-banner').getBoundingClientRect(),
    cx = b.left + b.width / 2, cy = b.top + b.height / 2; return { sameWidth: Math.abs(b.width - a.width) < 2, hit: document.elementFromPoint(cx, cy) === document.querySelector('.ac-clear'), compact: b.height < a.height }; });
  ok(geo.sameWidth && geo.compact, `${tag}: the button has the width of the banners and is smaller`);
  ok(geo.hit, `${tag}: the button can be clicked (pointer-events)`);
  await page.locator('.ac-banner').first().click();
  ok(await page.locator('.ac-banner').count() === 2 && (await clr.innerText()) === '✕ Clear all (2)', `${tag}: closing one banner: "✕ Clear all (2)"`);
  await page.locator('.ac-banner').first().click();
  ok(await page.locator('.ac-banner').count() === 1 && await clr.count() === 0, `${tag}: one banner left: the button goes away`);
  await show(3);
  ok((await clr.innerText()) === '✕ Clear all (4)', `${tag}: banners added later: the number follows ("(4)")`);
  const logBefore = db.log.length, reqs = []; const onReq = r => reqs.push(r.method() + ' ' + r.url()); page.on('request', onReq);
  const spoken0 = (await speech()).calls.length, osc0 = (await audio()).osc.length;
  await clr.click(); await page.waitForTimeout(300); page.off('request', onReq);
  ok(await page.locator('.ac-banner').count() === 0 && await clr.count() === 0, `${tag}: Clear all removes every banner and the button`);
  ok(db.log.length === logBefore && reqs.filter(u => !/localhost/.test(u)).length === 0, `${tag}: Clear all makes no database or network call`);
  ok((await speech()).calls.length === spoken0 && (await audio()).osc.length === osc0, `${tag}: Clear all does not touch the sound or the voice`);
  await show(1);
  ok(await page.locator('.ac-banner').count() === 1 && await clr.count() === 0 && (await page.locator('.ac-banner').innerText()).startsWith('Test banner 0'), `${tag}: a banner after Clear all shows alone, no button`);
  await page.locator('.ac-banner').click();

  // ── the 15-second timer ──
  await page.evaluate(() => { clearInterval(AC.timer); AC.timer = 0; });
  await page.evaluate(() => acStart());
  ok(await page.evaluate(() => !!AC.timer), `${tag}: acStart starts the 15-second timer`);
  await page.waitForTimeout(600);   // acStart reads once straight away
  const gets = () => db.log.filter(l => l.method === 'GET' && l.table === 'alarm_events').length, g0 = gets();
  await page.clock.fastForward(16000); await page.waitForTimeout(500); const g1 = gets();
  await page.clock.fastForward(16000); await page.waitForTimeout(500);
  ok(g1 === g0 + 1 && gets() === g0 + 2, `${tag}: every 15 seconds the events are read again (+${g1 - g0} after 16 s, +${gets() - g0} after 32 s)`);

  // ── asking for notification permission: once, from the Save click ──
  await page.evaluate(() => { window.__perm = 'default'; localStorage.removeItem('ac_notify_asked'); });
  await page.evaluate(() => acOpen('MU', { type: 1 })); await page.fill('#ac-level', '90'); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  await page.fill('#ac-level', '91'); await page.locator('.ac-save').click(); await page.waitForTimeout(300);
  ok(await page.evaluate(() => window.__notes.asked) === 1, `${tag}: browser notification permission is asked once, from a click`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' -> ' + errs[0].slice(0, 160) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
