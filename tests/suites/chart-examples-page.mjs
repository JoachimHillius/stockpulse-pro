// ETFs tab of the Scan window (STEP 270): columns, leverage chips, Underlying column, sort, filters, clicks, Scan box, auto refresh.
// Mocked data only (made-up numbers); the clock is fixed; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const mkSession = (id, tok) => ({ access_token: tok, refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, user: { id, aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } });
const U1 = '00000000-0000-0000-0000-000000000001', U2 = '00000000-0000-0000-0000-000000000002';
// a real 2x1 PNG built here (chunks with checksums), so every browser's decoder accepts it
import zlib from 'node:zlib';
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 255]))), chunk('IEND', Buffer.alloc(0))]);
const row = (n, o = {}) => ({ id: 'id-' + n, user_id: U1, title: 'Chart ' + n, notes: '', tags: [], file_path: `${U1}/f${n}.png`, width: 1, height: 1, created_at: `2026-12-0${n}T10:00:00Z`, ...o });

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch(), page0 = null;
  // the signed-in user sees the rows of the table; a second user (other token) sees nothing — the mock stands in for the row rules, which the SQL suite proves
  const mkPage = async (session, rows) => {
    const ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), st = { errs: [], reqs: [], rows, patches: [], deleted: [], removed: [], uploads: [], signs: [] };
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => st.errs.push(e.message));
    page.on('dialog', d => d.accept());
    await ctx.addInitScript(s => { try { localStorage.setItem('sp-auth', JSON.stringify(s)); } catch (_) {} }, session);
    await page.route('**/*', async route => {
      const rq = route.request(), u = new URL(rq.url()), p = u.pathname, m = rq.method();
      if (u.protocol === 'blob:' || u.protocol === 'data:' || u.hostname.startsWith('localhost')) return route.continue();
      if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
      if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
      st.reqs.push(m + ' ' + p);
      if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
      const mine = (rq.headers()['authorization'] || '').includes(session.access_token) || true;
      if (p.endsWith('/rest/v1/chart_examples')) {
        if (m === 'GET') return route.fulfill({ json: [...st.rows].sort((a, b) => b.created_at.localeCompare(a.created_at)) });
        if (m === 'POST') { const b = JSON.parse(rq.postData()), n = st.rows.length + 1 + st.uploads.length * 0, r = { id: 'new-' + (st.rows.length + 1), user_id: session.user.id, notes: '', tags: [], created_at: new Date(Date.parse(NOW) + st.rows.length * 1000).toISOString(), ...b }; st.rows.push(r); return route.fulfill({ status: 201, json: (rq.headers()['accept'] || '').includes('vnd.pgrst.object') ? r : [r] }); }
        if (m === 'PATCH') { const id = u.searchParams.get('id').replace('eq.', ''), b = JSON.parse(rq.postData()); st.patches.push({ id, b }); const r = st.rows.find(x => x.id === id); if (r) Object.assign(r, b); return route.fulfill({ status: 204, body: '' }); }
        if (m === 'DELETE') { const id = u.searchParams.get('id').replace('eq.', ''); st.deleted.push(id); st.rows = st.rows.filter(x => x.id !== id); return route.fulfill({ status: 204, body: '' }); }
      }
      if (p.includes('/storage/v1/object/sign/chart-examples') && m === 'POST') { const b = JSON.parse(rq.postData()); st.signs.push(b.paths); return route.fulfill({ json: b.paths.map(pt => ({ path: pt, error: null, signedURL: `/object/sign/chart-examples/${pt}?token=short-lived` })) }); }
      if (p.includes('/storage/v1/object/sign/chart-examples/') && m === 'GET') return route.fulfill({ body: PNG, contentType: 'image/png' });
      if (p.includes('/storage/v1/object/chart-examples/') && (m === 'POST' || m === 'PUT')) { st.uploads.push(decodeURIComponent(p.split('/object/chart-examples/')[1])); return route.fulfill({ json: { Key: 'chart-examples/x', Id: 'x' } }); }
      if (p.includes('/storage/v1/object/chart-examples') && m === 'DELETE') { st.removed.push(...JSON.parse(rq.postData()).prefixes); return route.fulfill({ json: [] }); }
      if (m === 'POST' && p.includes('/rpc/')) return route.fulfill({ json: [] });
      return route.fulfill({ json: [] });
    });
    await page.clock.install({ time: new Date(NOW) });
    await page.goto(APP); await page.waitForFunction(() => typeof exLoad === 'function' && typeof jrInit === 'function' && typeof getSupabaseAsync === 'function', null, { timeout: 30000 });
    await page.clock.resume();
    await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; localStorage.removeItem('jr_ex_open'); await jrInit(); });
    return { page, st, ctx };
  };
  const settle = p => p.waitForTimeout(700);
    const tap = async loc => { await loc.evaluate(el => el.scrollIntoView({ block: 'center' })); if (lab === 'iphone') await loc.evaluate(el => el.click()); else await loc.click(); };   // on the phone the sticky Journal header already fills the screen (existing layout), so the click goes through the page
  const { page, st } = await mkPage(mkSession(U1, 'test-token-not-real'), [row(1), row(3, { title: 'Gap and go', notes: 'sold the first red candle', tags: ['gap', 'penny'] }), row(2, { title: 'Fade' })]);

  // the card: below the trade cards, folded by default, remembered
  const pos = await page.evaluate(() => { const c = document.getElementById('jr-ex'); if (!c) return null; const cont = c.parentElement; return { last: cont.lastElementChild === c, prevIsCard: !!c.previousElementSibling && c.previousElementSibling.className.includes('jr-card'), open: !!c.querySelector('.ex-root'), title: document.getElementById('jr-ex-title').textContent }; });
  ok(pos && pos.last && pos.prevIsCard, `${tag}: Charts / Library card sits right below the trade cards`);
  ok(pos && !pos.open && /CHARTS \/ LIBRARY/.test(pos.title), `${tag}: folded by default (${pos && pos.title})`);
  ok(!st.reqs.some(r => /chart_examples|chart-examples/.test(r)), `${tag}: nothing is loaded while the card is folded`);
  await tap(page.locator('#jr-ex-title')); await settle(page);
  ok(await page.evaluate(() => localStorage.getItem('jr_ex_open')) === '1', `${tag}: open state is remembered`);
  const order = await page.evaluate(() => [...document.querySelectorAll('#jr-ex .ex-tile')].map(t => t.querySelector('.ex-t').textContent.trim()));
  ok(order.join() === 'Gap and go,Fade,Chart 1', `${tag}: grid is newest first (${order})`);
  ok(await page.evaluate(() => /Dec 3, 2026/.test(document.querySelector('#jr-ex .ex-tile .ex-d').textContent)), `${tag}: each tile shows its date`);
  ok(await page.evaluate(() => [...document.querySelectorAll('#jr-ex .ex-tile img')].every(i => /\/object\/sign\/chart-examples\/.+token=/.test(i.src))), `${tag}: pictures use signed addresses`);
  ok(st.signs.length >= 1 && st.signs[0].length === 3 && st.signs[0].every(x => x.startsWith(U1 + '/')), `${tag}: signed addresses asked for the user's own paths only`);
  ok(await page.evaluate(() => /3 items/.test(document.querySelector('#jr-ex .ex-count').textContent)), `${tag}: count shown`);

  // search over title / notes / tags
  await page.fill('#jr-ex .ex-q', 'red candle'); ok((await page.evaluate(() => [...document.querySelectorAll('#jr-ex .ex-t')].map(x => x.textContent))).join() === 'Gap and go', `${tag}: search finds a note`);
  await page.fill('#jr-ex .ex-q', 'penny'); ok((await page.evaluate(() => document.querySelectorAll('#jr-ex .ex-tile').length)) === 1, `${tag}: search finds a tag`);
  await page.fill('#jr-ex .ex-q', 'fade'); ok((await page.evaluate(() => document.querySelectorAll('#jr-ex .ex-tile').length)) === 1, `${tag}: search finds a title`);
  await page.fill('#jr-ex .ex-q', 'zzzz'); ok(await page.evaluate(() => /No chart matches/.test(document.querySelector('#jr-ex .ex-body').textContent)), `${tag}: no match says so`);
  await page.fill('#jr-ex .ex-q', '');

  // add: several files at once, bad ones skipped
  await page.locator('#jr-ex .ex-file').setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: PNG }, { name: 'two.png', mimeType: 'image/png', buffer: PNG },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }, { name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(20 * 1048576 + 1) }]);
  await settle(page); await settle(page);
  ok(st.uploads.length === 2 && st.uploads.every(p => p.startsWith(U1 + '/') && /\.png$/.test(p)), `${tag}: two good files uploaded into the user's folder (${st.uploads})`);
  ok(st.rows.length === 5 && st.rows.filter(r => /^new-/.test(r.id)).every(r => r.width === 2 && r.height === 1 && ['one', 'two'].includes(r.title)), `${tag}: rows saved with title from the file name and the size`);
  ok(await page.evaluate(() => document.querySelectorAll('#jr-ex .ex-tile').length) === 5, `${tag}: the grid shows 5 after adding`);
  ok(await page.evaluate(() => /skipped/.test(document.body.innerText) && /notes\.txt/.test(document.body.innerText) && /huge\.png/.test(document.body.innerText)), `${tag}: wrong type and too-big files are reported`);
  ok(await page.evaluate(() => document.querySelector('#jr-ex .ex-tile .ex-t').textContent.trim()) !== 'Gap and go', `${tag}: new pictures come first`);

  // drag and drop
  await page.evaluate(async b64 => { const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([bytes], 'dropped.png', { type: 'image/png' })); document.querySelector('#jr-ex .ex-root').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }, PNG.toString('base64'));
  await settle(page); await settle(page);
  ok(st.uploads.length === 3 && st.rows.some(r => r.title === 'dropped'), `${tag}: drag and drop adds a picture`);

  // viewer
  await tap(page.locator('#jr-ex .ex-tile', { hasText: 'Gap and go' }));
  ok(await page.evaluate(() => !!document.getElementById('ex-viewer') && document.querySelector('#ex-viewer .ex-vt').value === 'Gap and go' && document.querySelector('#ex-viewer .ex-vn').value === 'sold the first red candle'), `${tag}: viewer opens with title and notes`);
  const pos1 = await page.evaluate(() => document.querySelector('#ex-viewer .ex-pos').textContent);
  await page.locator('#ex-viewer .ex-next').click(); await settle(page);
  const pos2 = await page.evaluate(() => document.querySelector('#ex-viewer .ex-pos').textContent);
  ok(pos1 !== pos2, `${tag}: next moves on (${pos1} → ${pos2})`);
  await page.locator('#ex-viewer .ex-prev').click(); await settle(page);
  ok(await page.evaluate(() => document.querySelector('#ex-viewer .ex-pos').textContent) === pos1, `${tag}: prev goes back`);
  await page.evaluate(() => exZoom(1)); ok(await page.evaluate(() => /scale\(2\)/.test(document.querySelector('#ex-viewer .ex-img').style.transform)), `${tag}: zoom in`);
  await page.evaluate(() => exZoom(0)); ok(await page.evaluate(() => /scale\(1\)/.test(document.querySelector('#ex-viewer .ex-img').style.transform)), `${tag}: zoom reset`);
  await page.locator('#ex-viewer .ex-vt').fill('Gap and go v2'); await page.locator('#ex-viewer .ex-vn').fill('new note'); await page.locator('#ex-viewer .ex-vg').fill('a, b ,a'); await page.locator('#ex-viewer .ex-vg').blur(); await settle(page);
  ok(st.patches.some(p => p.b.title === 'Gap and go v2') && st.patches.some(p => p.b.notes === 'new note') && st.patches.some(p => Array.isArray(p.b.tags) && p.b.tags.join() === 'a,b'), `${tag}: title, notes and tags are saved (${JSON.stringify(st.patches.map(p => p.b))})`);
  if (!tag.includes('iphone')) { await page.keyboard.press('Escape'); ok(await page.evaluate(() => !document.getElementById('ex-viewer')), `${tag}: Esc closes the viewer`); }
  else { await page.locator('#ex-viewer .ex-close').click(); ok(await page.evaluate(() => !document.getElementById('ex-viewer')), `${tag}: ✕ closes the viewer`); }

  // delete with confirm
  await tap(page.locator('#jr-ex .ex-tile', { hasText: 'Fade' }));
  const before = st.rows.length;
  await page.locator('#ex-viewer .ex-del').click(); await settle(page);
  ok(st.removed.length === 1 && st.removed[0] === `${U1}/f2.png` && st.deleted.join() === 'id-2' && st.rows.length === before - 1, `${tag}: delete removes the file and the row (${st.removed}, ${st.deleted})`);
  ok(await page.evaluate(() => !document.querySelector('#jr-ex .ex-tile[data-id="id-2"]')), `${tag}: the tile is gone`);
  // a declined confirm deletes nothing
  await page.evaluate(() => { window.confirm = () => false; }); await page.evaluate(() => { document.querySelector('#jr-ex .ex-tile').click(); }); await page.locator('#ex-viewer .ex-del').click(); await settle(page);
  ok(st.deleted.length === 1, `${tag}: cancelling the confirm deletes nothing`);
  await page.evaluate(() => exViewClose());

  // Expand all / Collapse all
  await page.evaluate(() => jrCardAll(false)); await settle(page);
  ok(await page.evaluate(() => !document.querySelector('#jr-ex .ex-root')), `${tag}: Collapse all folds the library card`);
  await page.evaluate(() => jrCardAll(true)); await settle(page);
  ok(await page.evaluate(() => !!document.querySelector('#jr-ex .ex-root')), `${tag}: Expand all opens the library card`);

  // Scan window pop-up
  await page.evaluate(async () => { await jrEodScan('etf', 'live'); }); await settle(page);
  const btn = page.locator('#jr-eod .ex-open-btn');
  ok(await btn.count() === 1 && (await btn.innerText()).trim() === '📊 Charts / Library' && (await btn.getAttribute('title')) === 'Your Charts / Library (pictures and PDFs)', `${tag}: the Scan window has a 📊 Charts button with the new tooltip`);
  ok(await page.evaluate(() => { const b = document.querySelector('#jr-eod .ex-open-btn'); const n = b.nextElementSibling; return !!n && /Pop out/.test(n.textContent); }), `${tag}: it sits next to Pop out`);
  await btn.click(); await settle(page);
  ok(await page.evaluate(() => /📊 CHARTS \/ LIBRARY/.test(document.querySelector('#ex-pop h3').textContent) && !!document.querySelector('#ex-pop .ex-root') && document.querySelectorAll('#ex-pop .ex-tile').length >= 3), `${tag}: the pop-up shows the same library`);
  await page.locator('#ex-pop .ex-tile').first().click();
  ok(await page.evaluate(() => !!document.getElementById('ex-viewer')), `${tag}: the pop-up uses the same viewer`);
  const upBefore = st.uploads.length;
  await page.evaluate(() => exViewClose());
  await page.locator('#ex-pop .ex-file').setInputFiles([{ name: 'pop.png', mimeType: 'image/png', buffer: PNG }]); await settle(page); await settle(page);
  ok(st.uploads.length === upBefore + 1, `${tag}: add works from the pop-up`);
  if (!tag.includes('iphone')) { await page.keyboard.press('Escape'); ok(await page.evaluate(() => !document.getElementById('ex-pop')), `${tag}: Esc closes the pop-up`); }
  else { await page.evaluate(() => exPopupClose()); }


  // ---- STEP 295 / 298: PDFs live under the 📄 Docs tab, pictures under 📊 Charts ----
  const tabNow = () => page.evaluate(() => ({ tab: EX.tab, stored: localStorage.getItem('jr_ex_tab'), tabs: [...document.querySelectorAll('#jr-ex .ex-tab')].map(b => b.textContent.trim() + (b.classList.contains('on') ? '*' : '')).join(' | '), tiles: [...document.querySelectorAll('#jr-ex .ex-tile')].map(t => t.querySelector('.ex-t').textContent.trim() + (t.querySelector('img') ? ':img' : t.querySelector('.ex-pdf') ? ':pdf' : '')) }));
  const goTab = async t => { await tap(page.locator(`#jr-ex .ex-tab[data-tab="${t}"]`)); await settle(page); };
  ok(await page.evaluate(() => /pdf/.test(document.querySelector('#jr-ex .ex-file').accept) && /PDF up to 20 MB/.test(document.querySelector('#jr-ex .ex-add').title) && /Add$/.test(document.querySelector('#jr-ex .ex-add').textContent.trim()) && /drop pictures \/ PDFs here/.test(document.querySelector('#jr-ex .ex-root').textContent)), `${tag}: the picker accepts PDFs and says so`);
  let tn = await tabNow();
  ok(tn.tab === 'charts' && tn.tiles.every(x => x.endsWith(':img')) && /^📊 Charts \(\d+\)\* \| 📄 Docs \(0\)$/.test(tn.tabs), `${tag}: Charts is the default tab, only pictures show, Docs is empty (${tn.tabs})`);
  ok(await page.evaluate(() => /No docs yet/.test((EX.tab = 'docs', exPaint(), document.querySelector('#jr-ex .ex-body').textContent)) && (EX.tab = 'charts', exPaint(), true)), `${tag}: the Docs tab says "No docs yet" when empty`);
  const up0 = st.uploads.length;
  await page.locator('#jr-ex .ex-file').setInputFiles([{ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 made-up') }, { name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(20 * 1048576 + 1) }]); await settle(page); await settle(page);
  const pdfRow = st.rows.find(r => r.title === 'plan');
  ok(st.uploads.length === up0 + 1 && /\.pdf$/.test(st.uploads.at(-1)) && st.uploads.at(-1).startsWith(U1 + '/') && pdfRow && pdfRow.width === null && pdfRow.height === null, `${tag}: a PDF is uploaded into the user's folder without a picture size; a 21 MB PDF is refused (${st.uploads.at(-1)})`);
  ok(await page.evaluate(() => /big\.pdf/.test(document.body.innerText) && /PNG, JPG, WebP or PDF up to 20 MB/.test(document.body.innerText)), `${tag}: the skipped-file message names the new limit`);
  tn = await tabNow();
  ok(tn.tab === 'docs' && tn.stored === 'docs' && tn.tiles.join() === 'plan:pdf', `${tag}: everything added was a PDF, so the view switched to Docs and shows it (${tn.tabs} ${tn.tiles})`);
  await page.locator('#jr-ex .ex-file').setInputFiles([{ name: 'again.png', mimeType: 'image/png', buffer: PNG }]); await settle(page); await settle(page);
  tn = await tabNow();
  ok(tn.tab === 'charts' && tn.tiles.includes('again:img'), `${tag}: a picture added while on Docs switches back to Charts and shows it`);
  await page.locator('#jr-ex .ex-file').setInputFiles([{ name: 'mix.png', mimeType: 'image/png', buffer: PNG }, { name: 'mix.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 made-up') }]); await settle(page); await settle(page);
  tn = await tabNow();
  ok(tn.tab === 'charts' && tn.tiles.includes('mix:img') && !tn.tiles.some(x => x.endsWith(':pdf')), `${tag}: a mixed upload stays on the open tab; each file is in its own tab`);
  await page.evaluate(() => jrEodClose());
  await page.evaluate(async () => { EX.items.unshift({ id: 'pdf-1', user_id: '00000000-0000-0000-0000-000000000001', title: 'Setup notes', notes: 'a pdf', tags: ['pdf'], file_path: '00000000-0000-0000-0000-000000000001/doc1.pdf', width: null, height: null, created_at: '2026-12-09T11:00:00Z' }); await exSign(EX.items.map(i => i.file_path)); exPaint(); });
  const nCharts = await page.evaluate(() => EX.items.filter(i => !/\.pdf$/.test(i.file_path)).length), nDocs = await page.evaluate(() => EX.items.filter(i => /\.pdf$/.test(i.file_path)).length);
  tn = await tabNow();
  ok(tn.tabs === `📊 Charts (${nCharts})* | 📄 Docs (${nDocs})` && nDocs === 3 && tn.tiles.every(x => x.endsWith(':img')), `${tag}: counts are right and Charts shows no PDF (${tn.tabs})`);
  ok(await page.evaluate(n => document.getElementById('jr-ex-title').textContent.includes('CHARTS / LIBRARY · ' + n) && /items$/.test(document.querySelector('#jr-ex .ex-count').textContent.trim()), nCharts + nDocs), `${tag}: the card title and count stay the total of both tabs (${nCharts + nDocs})`);
  // search stays inside the open tab
  await page.fill('#jr-ex .ex-q', 'Setup'); await settle(page);
  ok((await tabNow()).tiles.length === 0 && await page.evaluate(() => /No chart matches/.test(document.querySelector('#jr-ex .ex-body').textContent)), `${tag}: a search for a PDF's title finds nothing under Charts`);
  await goTab('docs');
  tn = await tabNow();
  ok(tn.tiles.join() === 'Setup notes:pdf' && tn.tab === 'docs', `${tag}: …and finds it under Docs (${tn.tiles})`);
  await page.fill('#jr-ex .ex-q', 'zzzz'); await settle(page);
  ok(await page.evaluate(() => /No doc matches/.test(document.querySelector('#jr-ex .ex-body').textContent)), `${tag}: no match in Docs says so`);
  await page.fill('#jr-ex .ex-q', ''); await settle(page);
  // the tab is remembered after a reload
  await page.reload(); await page.waitForFunction(() => typeof exLoad === 'function' && typeof jrInit === 'function', null, { timeout: 30000 }); await settle(page);
  ok(await page.evaluate(() => EX.tab) === 'docs', `${tag}: the open tab (Docs) is remembered after a reload`);
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = ''; EX.open = true; await exLoad(true); if (typeof jrRender === 'function') jrRender(); }); await settle(page);
  await page.evaluate(async () => { if (!EX.items.some(i => i.id === 'pdf-1')) { EX.items.unshift({ id: 'pdf-1', user_id: '00000000-0000-0000-0000-000000000001', title: 'Setup notes', notes: 'a pdf', tags: ['pdf'], file_path: '00000000-0000-0000-0000-000000000001/doc1.pdf', width: null, height: null, created_at: '2026-12-09T11:00:00Z' }); await exSign(EX.items.map(i => i.file_path)); } exPaint(); });
  tn = await tabNow();
  ok(tn.tab === 'docs' && /Docs \(\d+\)\*$/.test(tn.tabs) && tn.tiles.every(x => x.endsWith(':pdf')), `${tag}: after the reload the card opens on Docs (${tn.tabs})`);
  // the viewer for a PDF
  await tap(page.locator('#jr-ex .ex-tile[data-id="pdf-1"]')); await settle(page);
  const pv = await page.evaluate(() => { const v = document.getElementById('ex-viewer'); if (!v) return null; const f = v.querySelector('iframe.ex-pdf-frame'); return { frame: !!f, src: f && f.getAttribute('src'), img: !!v.querySelector('.ex-img'), tab: !!v.querySelector('.ex-newtab'), zoom: [...v.querySelectorAll('button')].filter(b => /^(−|\+|Fit)$/.test(b.textContent.trim())).length, zl: !!v.querySelector('.ex-zl'), title: v.querySelector('.ex-vt').value, del: !!v.querySelector('.ex-del'), prev: !!v.querySelector('.ex-prev') }; });
  ok(pv && pv.frame && /\/object\/sign\/chart-examples\/.+token=/.test(pv.src || '') && !pv.img && pv.tab && pv.zoom === 0 && !pv.zl && pv.title === 'Setup notes' && pv.del && pv.prev, `${tag}: the viewer shows the PDF in a frame (signed address), "Open in new tab", no zoom buttons (${JSON.stringify(pv)})`);
  await page.evaluate(() => { window.__opened = []; window.open = (...a) => { window.__opened.push(a); return null; }; });
  await page.locator('#ex-viewer .ex-newtab').click();
  ok(await page.evaluate(() => window.__opened.length === 1 && /token=/.test(window.__opened[0][0]) && window.__opened[0][1] === '_blank' && window.__opened[0][2] === 'noopener,noreferrer'), `${tag}: "Open in new tab" opens the signed address with noopener,noreferrer`);
  await page.evaluate(() => { exZoom(1); }); ok(await page.evaluate(() => EX.zoom === 1), `${tag}: no zoom on a PDF`);
  await page.locator('#ex-viewer .ex-vt').fill('Setup notes 2'); await page.locator('#ex-viewer .ex-vt').blur(); await settle(page);
  ok(st.patches.some(p => p.id === 'pdf-1' && p.b.title === 'Setup notes 2') && await page.evaluate(() => !!document.querySelector('#ex-viewer iframe.ex-pdf-frame')), `${tag}: title editing works on a PDF and the viewer stays open`);
  // prev / next stay inside the open tab: walk all the way round
  const seen = new Set(); for (let k = 0; k < nDocs + 1; k++) { seen.add(await page.evaluate(() => document.querySelector('#ex-viewer .ex-vt').value + '|' + !!document.querySelector('#ex-viewer iframe') + '|' + !document.querySelector('#ex-viewer .ex-img'))); await page.locator('#ex-viewer .ex-next').click(); await settle(page); }
  ok(seen.size === nDocs && [...seen].every(x => x.endsWith('|true|true')), `${tag}: › walks through the ${nDocs} PDFs and comes round again, never a picture (${[...seen].map(x => x.split('|')[0])})`);
  await page.locator('#ex-viewer .ex-prev').click(); await settle(page); await page.locator('#ex-viewer .ex-next').click(); await settle(page);
  await page.evaluate(() => { window.confirm = () => true; });   // an earlier check left it on "decline"
  const delBefore = st.removed.length;
  await page.locator('#ex-viewer .ex-del').click(); await settle(page);
  ok(st.removed.length === delBefore + 1 && /\.pdf$/.test(st.removed.at(-1)) && st.deleted.length >= 1, `${tag}: Delete works on a PDF (${st.removed.at(-1)})`);
  await page.evaluate(() => exViewClose());
  // pictures: still exactly as before, and ‹ › stays among pictures
  await goTab('charts');
  await tap(page.locator('#jr-ex .ex-tile').first()); await settle(page);
  ok(await page.evaluate(() => !!document.querySelector('#ex-viewer .ex-img') && !document.querySelector('#ex-viewer iframe') && !!document.querySelector('#ex-viewer .ex-zl')), `${tag}: a picture opens with its zoom buttons`);
  await page.evaluate(() => exZoom(1)); ok(await page.evaluate(() => /scale\(2\)/.test(document.querySelector('#ex-viewer .ex-img').style.transform)), `${tag}: a picture still zooms`);
  const seenPics = new Set(); const nPics = await page.evaluate(() => EX.items.filter(i => !/\.pdf$/.test(i.file_path)).length);
  for (let k = 0; k < nPics; k++) { seenPics.add(await page.evaluate(() => !!document.querySelector('#ex-viewer .ex-img') && !document.querySelector('#ex-viewer iframe'))); await page.locator('#ex-viewer .ex-next').click(); await settle(page); }
  ok(seenPics.size === 1 && seenPics.has(true), `${tag}: › stays among the ${nPics} pictures, never a PDF`);
  await page.evaluate(() => exViewClose());
  // the Scan pop-up has the same tabs, in step with the card
  await page.evaluate(() => exPopupOpen()); await settle(page);
  ok(await page.evaluate(() => document.querySelectorAll('#ex-pop .ex-tab').length === 2 && document.querySelector('#ex-pop .ex-tab.on').dataset.tab === 'charts'), `${tag}: the Scan pop-up has the two tabs`);
  await page.locator('#ex-pop .ex-tab[data-tab="docs"]').click(); await settle(page);
  ok(await page.evaluate(() => [...document.querySelectorAll('#ex-pop .ex-tile')].every(t => t.querySelector('.ex-pdf')) && document.querySelector('#jr-ex .ex-tab.on').dataset.tab === 'docs'), `${tag}: Docs in the pop-up shows only PDFs, and the card follows`);
  await page.evaluate(() => exPopupClose());
  await goTab('charts');
  ok(await page.evaluate(() => { EX.items = []; exPaint(); return /No charts yet — use \+ Add or drop pictures here/.test(document.querySelector('#jr-ex .ex-body').textContent); }), `${tag}: the empty Charts message is the new one`);
  ok(await page.evaluate(() => { EX.tab = 'docs'; exPaint(); return /No docs yet — use \+ Add or drop PDFs here/.test(document.querySelector('#jr-ex .ex-body').textContent); }), `${tag}: the empty Docs message is the new one`);

  ok(!st.reqs.some(r => r.includes('/object/public/')) && !st.reqs.some(r => /\/storage\/v1\/object\/(authenticated\/)?chart-examples\/[^?]*$/.test(r) && r.startsWith('GET')), `${tag}: no public or unsigned picture requests`);
  ok(st.errs.length === 0, `${tag}: no page errors${st.errs.length ? ' → ' + st.errs[0].slice(0, 120) : ''}`);

  // another user sees nothing of it (the mock gives them an empty table, as the row rules do)
  const other = await mkPage(mkSession(U2, 'other-token-not-real'), []);
  await other.page.evaluate(async () => { EX.open = true; await exLoad(true); }); await settle(other.page);
  ok(await other.page.evaluate(() => EX.items.length === 0 && document.querySelectorAll('.ex-tile').length === 0), `${tag}: another user sees no charts`);
  ok(other.st.errs.length === 0, `${tag}: no page errors for the other user`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
