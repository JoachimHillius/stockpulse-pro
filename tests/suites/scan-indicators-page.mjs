// Scan indicators (Supernova / PSD / SSE, typed by hand): the Small stocks scan and the Journal > Watchlist penny list. Values come from my own rows only, today only,
// dimmed after 15 minutes, never change Score or sorting, admin account only. Made-up stocks and fake routes; nothing is fetched from any outside site. Chromium + WebKit, 390px and 1440px.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const row = (symbol, o = {}) => ({ symbol, close: 0.2, chg: 12, vol: 3.78e6, rv: 3, dollars: 756000, cl: 0.9, runner: 0, spikes: 0, score: 50, d: TODAY, sess: 'pre-market', ...o });
const IND = { rows: [], asked: [], posts: [], missing: false };
for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1440, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`; IND.rows = []; IND.posts = []; IND.asked = [];
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], calls = []; let feed = { down: false }, noFeedRpc = false, nid = 0;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const body = () => JSON.parse(route.request().postData() || '{}'), name = p.split('/').pop();
    if (name === 'scan_indicators') {
      if (m === 'GET') { IND.asked.push(u.search); return IND.missing ? route.fulfill({ status: 404, json: { message: 'relation does not exist' } }) : route.fulfill({ json: IND.rows }); }   // sends everything it has, also old days: the page must keep only today
      if (m === 'POST') { const b = body(); IND.posts.push(b); const at = IND.rows.find(r => r.symbol === b.symbol && r.d === b.d); if (at) Object.assign(at, b); else IND.rows.push({ user_id: 'u', ...b }); return route.fulfill({ status: 201, json: [] }); }
    }
    if (name === 'vol_feed_state') return noFeedRpc ? route.fulfill({ status: 404, json: { message: 'function not found' } }) : route.fulfill({ json: [feed] });
    if (name === 'jr_live_scan') {
      calls.push(body());
      return route.fulfill({ json: [row('K1', { chg: 40, vol: 5.2e6, rv: 4, dollars: 1040000 }), row('K2', { chg: 35, vol: null, rv: null, dollars: null, vol_na: true }), row('K3', { chg: 20, vol: 1.5e6, rv: 2, dollars: 300000 }), row('K4', { chg: 12, vol: null, rv: null, dollars: null, vol_na: true })] });
    }
    if (name === 'jr_eod_snaps') { if (m === 'POST') { const x = { id: ++nid, scanned_at: new Date(Date.now() + nid).toISOString(), ...body() }; return route.fulfill({ status: 201, json: [{ scanned_at: x.scanned_at }] }); } return route.fulfill({ json: [] }); }
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message)); await page.goto(BASE + '/');
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  const scan = async () => { await page.evaluate(() => jrEodScan('small', 'live', true)); await page.waitForTimeout(900); };
  const today = await page.evaluate(() => jrToday());
  const iso = mins => new Date(Date.now() - mins * 60e3).toISOString();
  const view = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('#jr-eod-tbl tbody tr')].filter(r => r.querySelector('b'));
    const hd = [...document.querySelectorAll('#jr-eod-tbl th')].map(t => t.textContent.replace(/\s+/g, ' ').trim());
    const cell = (sym, k) => { const r = rows.find(x => x.querySelector('b')?.textContent.trim() === sym); const c = r?.querySelector(`td.ind-c[data-ind="${k}"] .ind-b`); return c ? { txt: c.innerText.replace(/\s+/g, ' ').trim(), col: c.dataset.col || '', old: c.classList.contains('ind-old'), title: c.title } : null; };
    const sc = document.querySelector('#jr-eod .eod-scroll'), win = document.getElementById('jr-eod');
    return { syms: rows.map(r => r.querySelector('b').textContent.trim()), hd, note: document.getElementById('ind-read')?.innerText || '', cell,
      nova: ['K1', 'K2', 'K3'].map(s => cell(s, 'supernova')), scrollX: sc ? sc.scrollWidth > sc.clientWidth + 1 : null, winRight: win ? win.getBoundingClientRect().right : null, vw: document.documentElement.clientWidth, winW: win?.getBoundingClientRect().width };
  });
  const cellOf = async (sym, k) => page.evaluate(([s, k]) => { const rows = [...document.querySelectorAll('#jr-eod-tbl tbody tr')].filter(r => r.querySelector('b')); const r = rows.find(x => x.querySelector('b')?.textContent.trim() === s); const c = r?.querySelector(`td.ind-c[data-ind="${k}"] .ind-b`); return c ? { txt: c.innerText.replace(/\s+/g, ' ').trim(), col: c.dataset.col || '', old: c.classList.contains('ind-old'), title: c.title } : null; }, [sym, k]);
  const phone = w < 600;

  // 1) no values at all
  IND.rows = []; await scan(); let v = await view();
  ok(/Score\|Super ?nova ?🚀\|PSD\|SSE/.test(v.hd.join('|')), `${tag}: three columns right after Score: ${v.hd.slice(-6).join(' | ')}`);
  const empt = [await cellOf('K1', 'supernova'), await cellOf('K1', 'psd'), await cellOf('K1', 'sse')];
  ok(empt.every(c => c && c.txt === '—'), `${tag}: no value for today = a dash in all three (${empt.map(c => c && c.txt)})`);
  ok(v.note === '', `${tag}: no "Indicators read at" line when nothing was read`);
  const order0 = v.syms.join();
  // 2) only one of three
  IND.rows = [{ user_id: 'u', symbol: 'K1', d: today, supernova: 'A', supernova_color: 'purple', supernova_at: iso(5), psd: null, psd_color: null, psd_at: null, sse: null, sse_kind: null, sse_color: null, sse_at: null }];
  await scan(); v = await view();
  let a = await cellOf('K1', 'supernova'), b = await cellOf('K1', 'psd'), c = await cellOf('K1', 'sse');
  ok(a.txt === 'A' && a.col === 'purple' && !a.old && /read at \d{1,2}:\d{2} (AM|PM)/.test(a.title) && /Supernova grade/.test(a.title), `${tag}: only one value: A in purple with its name and "read at" in the tooltip (${a.title})`);
  ok(b.txt === '—' && c.txt === '—', `${tag}: ...the other two are dashes`);
  ok(/^Indicators read at \d{1,2}:\d{2} (AM|PM)$/.test(v.note), `${tag}: above the table: "${v.note}"`);
  // 3) all three, colors, kinds, oldest time, old values dimmed
  IND.rows = [{ user_id: 'u', symbol: 'K1', d: today, supernova: 'B', supernova_color: 'green', supernova_at: iso(2), psd: 7.5, psd_color: 'yellow', psd_at: iso(20), sse: 12.25, sse_kind: 'rotation', sse_color: 'purple', sse_at: iso(4) },
              { user_id: 'u', symbol: 'K2', d: today, supernova: 'D', supernova_color: 'none', supernova_at: iso(1), psd: 3, psd_color: 'none', psd_at: iso(1), sse: 55, sse_kind: 'score', sse_color: 'none', sse_at: iso(1) }];
  await scan(); v = await view();
  a = await cellOf('K1', 'supernova'); b = await cellOf('K1', 'psd'); c = await cellOf('K1', 'sse');
  ok(a.txt === 'B' && a.col === 'green' && !a.old && b.txt === '7.5' && b.col === 'yellow' && c.txt.startsWith('12.25') && c.col === 'purple' && /rot/.test(c.txt), `${tag}: all three, each in its own saved color (${a.txt}/${a.col}, ${b.txt}/${b.col}, ${c.txt}/${c.col})`);
  ok(b.old && !a.old && !c.old, `${tag}: only the value read 20 minutes ago is dimmed`);
  ok(/read at/.test(c.title) && /rotation/.test(c.title) && /Squeeze Score Engine/.test(c.title), `${tag}: SSE tooltip has the full name, the kind and the time (${c.title})`);
  const k2 = [await cellOf('K2', 'supernova'), await cellOf('K2', 'sse')]; ok(k2[0].col === 'none' && /score/.test(k2[1].txt), `${tag}: no color = grey (none), kind "score" shown`);
  const want = new Date(Date.now() - 20 * 60e3).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
  ok(v.note.includes('Indicators read at ' + want) && /older than 15 minutes/.test(v.note), `${tag}: the line shows the OLDEST of the times (${want}): ${v.note}`);
  // 4) yesterday's values are never shown, even if the database sends them
  IND.rows = [{ user_id: 'u', symbol: 'K1', d: '2026-12-08', supernova: 'A', supernova_color: 'purple', supernova_at: iso(3), psd: 9, psd_color: 'green', psd_at: iso(3), sse: 1, sse_kind: 'score', sse_color: 'green', sse_at: iso(3) }];
  await scan(); v = await view(); a = await cellOf('K1', 'supernova'); b = await cellOf('K1', 'psd');
  ok(a.txt === '—' && b.txt === '—' && v.note === '', `${tag}: yesterday's values are not shown (dash), no "read at" line`);
  // 5) another user's rows are not mine: the page only asks for its own and never shows a row with another owner? (RLS does the hiding; here: the request asks for today only)
  ok(IND.asked.length > 0 && IND.asked.every(q => /d=eq\./.test(q)), `${tag}: the page asks for one day only (${IND.asked.at(-1)})`);
  // 6) nothing else changes: same rows, same order, same Score
  IND.rows = [{ user_id: 'u', symbol: 'K3', d: today, supernova: 'A', supernova_color: 'purple', supernova_at: iso(1), psd: 99, psd_color: 'purple', psd_at: iso(1), sse: 99, sse_kind: 'score', sse_color: 'purple', sse_at: iso(1) }];
  await scan(); v = await view(); ok(v.syms.join() === order0, `${tag}: the list and its order are the same with values (${v.syms.join()})`);
  const scores = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tbody tr')].filter(r => r.querySelector('b')).map(r => (r.querySelector('td.ind-c')?.previousElementSibling.innerText || '').trim()).join()); IND.rows = []; await scan();
  const scores0 = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tbody tr')].filter(r => r.querySelector('b')).map(r => (r.querySelector('td.ind-c')?.previousElementSibling.innerText || '').trim()).join());
  ok(scores === scores0, `${tag}: Score is the same with and without values (${scores0})`);
  // 7) type by hand, change, clear
  await page.evaluate(() => { const r = [...document.querySelectorAll('#jr-eod-tbl tbody tr')].find(x => x.querySelector('b')?.textContent.trim() === 'K1'); (r.querySelector('td.ind-c[data-ind="psd"] .ind-b') || r.querySelector('.ind-b')).click(); });
  await page.waitForTimeout(200);
  ok(await page.evaluate(() => !!document.getElementById('ind-edit')), `${tag}: clicking a dash opens the box`);
  await page.fill('#ind-v', 'abc'); await page.click('#ind-save'); ok((await page.textContent('#ind-err')).length > 0 && IND.posts.length === 0, `${tag}: a bad number is refused with a message, nothing saved`);
  await page.fill('#ind-v', '6.25'); await page.selectOption('#ind-col', 'green'); await page.click('#ind-save'); await page.waitForTimeout(900);
  b = await cellOf('K1', 'psd'); ok(b && b.txt === '6.25' && b.col === 'green' && !b.old, `${tag}: typed 6.25 in green: saved and shown (${b && b.txt}/${b && b.col})`);
  const post = IND.posts.at(-1); ok(post && post.symbol === 'K1' && post.d === today && post.psd === 6.25 && post.psd_color === 'green' && !!post.psd_at && post.supernova === undefined, `${tag}: only that value and its own read-at time were sent (${JSON.stringify(post)})`);
  await page.evaluate(() => { const r = [...document.querySelectorAll('#jr-eod-tbl tbody tr')].find(x => x.querySelector('b')?.textContent.trim() === 'K1'); r.querySelector('td.ind-c[data-ind="supernova"] .ind-b').click(); }); await page.waitForTimeout(150);
  await page.fill('#ind-v', 'e'); await page.click('#ind-save'); ok((await page.textContent('#ind-err')).includes('A, B, C or D'), `${tag}: grade "e" is refused`);
  await page.fill('#ind-v', 'c'); await page.selectOption('#ind-col', 'yellow'); await page.click('#ind-save'); await page.waitForTimeout(900);
  a = await cellOf('K1', 'supernova'); ok(a.txt === 'C' && a.col === 'yellow', `${tag}: grade c saved as C in yellow`);
  await page.evaluate(() => { const r = [...document.querySelectorAll('#jr-eod-tbl tbody tr')].find(x => x.querySelector('b')?.textContent.trim() === 'K1'); r.querySelector('td.ind-c[data-ind="psd"] .ind-b').click(); }); await page.waitForTimeout(150);
  await page.click('#ind-clear'); await page.waitForTimeout(900); b = await cellOf('K1', 'psd'); a = await cellOf('K1', 'supernova');
  ok(b.txt === '—' && a.txt === 'C', `${tag}: Clear removes just that value (PSD back to a dash, the grade stays)`);
  // 8) fits
  await page.evaluate(() => { SPA.me.role = 'user'; }); await scan(); const baseX = (await view()).scrollX; await page.evaluate(() => { SPA.me.role = 'admin'; }); await scan();
  v = await view(); ok(v.scrollX === false || (phone && baseX === true), `${tag}: no column is cut off: the table does not scroll sideways inside the window (scroll ${v.scrollX}; without indicators ${baseX})`);
  ok(v.winRight <= v.vw + 1, `${tag}: the window fits the screen (${Math.round(v.winRight)} of ${v.vw})`);
  if (!phone) ok(v.winW > 1130, `${tag}: the Scan window is wider than before (${Math.round(v.winW)} px)`);
  if (phone) {
    const ph = await page.evaluate(() => { const r = [...document.querySelectorAll('#jr-eod-tbl tbody tr')].find(x => x.querySelector('b')?.textContent.trim() === 'K1'); const line = r.querySelector('.ind-line'), cols = [...r.querySelectorAll('td.ind-c')], t = r.querySelector('td:nth-child(3)'); const lr = line.getBoundingClientRect(), tr = t.getBoundingClientRect(), sym = t.querySelector('b').getBoundingClientRect();
      return { showLine: getComputedStyle(line).display !== 'none', colsHidden: cols.every(c => getComputedStyle(c).display === 'none'), below: lr.top >= sym.bottom - 1, inside: lr.right <= document.documentElement.clientWidth + 1, n: line.querySelectorAll('.ind-b').length }; });
    ok(ph.showLine && ph.colsHidden && ph.below && ph.inside && ph.n === 3, `${tag}: phone: the three badges are on a second line under the ticker, the columns are hidden (${JSON.stringify(ph)})`);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${tag}: phone: the page does not scroll sideways`);
  }
  // 9) legend
  const lg = await page.evaluate(() => { document.querySelector('#jr-eod .lg-btn')?.click(); return document.querySelector('#jr-eod .lg-panel')?.textContent.replace(/\s+/g, ' ') || ''; });
  ok(/Supernova grade A–D/.test(lg) && /PSD/.test(lg) && /Power Surge Detector/.test(lg) && /SSE/.test(lg) && /Squeeze Score Engine/.test(lg) && /purple/.test(lg) && /green/.test(lg) && /yellow/.test(lg), `${tag}: the legend explains 🚀 grade A–D, PSD, SSE and the colors`);
  // 10) Large caps and others have no indicator columns
  await page.evaluate(() => jrEodScan('large', 'live', true)); await page.waitForTimeout(700);
  ok(await page.evaluate(() => !document.querySelector('#jr-eod .ind-c')), `${tag}: Large caps has no indicator columns (Small stocks only)`);
  // 11) not admin: nothing
  await page.evaluate(() => { SPA.me.role = 'user'; }); await page.evaluate(() => jrEodScan('small', 'live', true)); await page.waitForTimeout(800);
  ok(await page.evaluate(() => !document.querySelector('#jr-eod .ind-c') && !document.querySelector('#jr-eod .ind-line') && !document.getElementById('ind-read')), `${tag}: a non-admin account sees no indicators`);
  await page.evaluate(() => { SPA.me.role = 'admin'; });
  // 12) the table is missing (migration not run yet): dashes, no errors
  IND.missing = true; await page.evaluate(() => { JR_IND.ok = false; JR_IND.rows = {}; }); await scan(); const miss = await cellOf('K1', 'psd'); ok(miss && miss.txt === '—', `${tag}: before the database step: dashes, the scan still works`); IND.missing = false;
  // 13) Journal > Watchlist penny list
  IND.rows = [{ user_id: 'u', symbol: 'PNY1', d: today, supernova: 'A', supernova_color: 'purple', supernova_at: iso(3), psd: 4, psd_color: 'green', psd_at: iso(3), sse: 8, sse_kind: 'rotation', sse_color: 'yellow', sse_at: iso(3) }];
  await page.evaluate(() => { JR_IND.ok = false; document.getElementById('jr-eod')?.remove(); document.querySelectorAll('.page').forEach(x => x.classList.remove('active')); document.getElementById('page-journal').classList.add('active'); JR.tab = 'watch'; JR.watch = [{ id: 1, d: JR.d, symbol: 'PNY1', kind: 'penny', note: null }, { id: 2, d: JR.d, symbol: 'PNY2', kind: 'penny', note: null }, { id: 3, d: JR.d, symbol: 'LRG1', kind: 'large', note: null }]; jrRender(); });
  await page.waitForTimeout(1200);
  const wl = await page.evaluate(() => { const tbls = [...document.querySelectorAll('.jr-plan')].filter(t => t.querySelector('th')); const pen = tbls.find(t => /PNY1/.test(t.innerText)), lrg = tbls.find(t => /LRG1/.test(t.innerText));
    const g = (k, s) => { const r = [...pen.querySelectorAll('tr')].find(x => x.innerText.includes(s)); const c = r?.querySelector(`td.ind-c[data-ind="${k}"] .ind-b`); return c ? c.innerText.replace(/\s+/g, ' ').trim() : null; };
    return { hd: [...pen.querySelectorAll('th')].map(t => t.innerText.replace(/\s+/g, ' ').trim()).slice(0, 8), a: g('supernova', 'PNY1'), p: g('psd', 'PNY1'), s: g('sse', 'PNY1'), dash: g('psd', 'PNY2'), lrg: !!lrg && !!lrg.querySelector('.ind-c'), note: document.getElementById('ind-read')?.innerText || '', line: !!pen.querySelector('.ind-line'), fit: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 }; });
  ok(wl.a === 'A' && wl.p === '4' && /^8/.test(wl.s) && wl.dash === '—' && !wl.lrg, `${tag}: Journal > Watchlist penny list shows the three (${wl.a}/${wl.p}/${wl.s}), a dash where there is none, none on the large-cap list`);
  ok(/Indicators read at/.test(wl.note) && wl.line, `${tag}: the penny list has the "read at" line and the phone line (${wl.note})`);
  await page.evaluate(() => { SPA.me.role = 'user'; jrRender(); }); await page.waitForTimeout(400);
  const base = await page.evaluate(() => document.documentElement.scrollWidth); await page.evaluate(() => { SPA.me.role = 'admin'; jrRender(); }); await page.waitForTimeout(400);
  const withInd = await page.evaluate(() => document.documentElement.scrollWidth);
  if (phone) ok(withInd <= base + 1, `${tag}: phone: the indicators add no sideways scroll to the Watchlist page (${withInd} px; ${base} px without them)`);
  ok(errs.length === 0, `${tag}: no page errors ${errs.join(' | ').slice(0, 200)}`);
  await browser.close();
}
srv.close(); process.exit(fails ? 1 : 0);
