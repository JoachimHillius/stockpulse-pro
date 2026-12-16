// STEP 273: MAG 7+ RSI 4D on the page — the Scan window column and badges, the Single Pattern pop-up block, and the RSI panel on the full chart.
// Mocked data only (made-up numbers); the clock is fixed; every outside request is answered locally (the chart library itself loads from its CDN).
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const mk = (symbol, chg, o = {}) => ({ symbol, close: 100, chg, rv: 1.1, level: 1, step: 1.5, score: 5, vol: 1e6, dollars: 1e8, odds: 40, d: '2026-12-08', ...o });
const MAG_ROWS = [mk('TSLA', -3.1), mk('MU', 2.2), mk('NVDA', 0.4), mk('AMD', -1.0)];   // the other MAG 7+ stocks are listed by the page with "no live quote"
const rsiRow = (symbol, o) => ({ symbol, rsi4: 50, rsi14: 50, down_streak: 0, status: '—', signal: null, score_pct: null, stats_line: null, last_d: '2026-12-09', live: true, bucket: null, prev_down: 0, ...o });
const RSI_START = [
  rsiRow('TSLA', { rsi4: 12.3, rsi14: 38.1, down_streak: 3, status: '3rd down day', signal: 'dip', score_pct: 61, bucket: 3, stats_line: 'next day closes higher 61% · best high avg +3.0% · +2.2% after 5 days · 50 cases' }),
  rsiRow('MU', { rsi4: 41.0, rsi14: 47.5, down_streak: 0, status: '1st up day after 3 down days', signal: 'bounce', score_pct: 84, bucket: 3, prev_down: 3, stats_line: 'next day trades above that close 84% · +1% within 2 days 78% · a 2nd up close only 50% · 100 cases' }),
  rsiRow('NVDA', { rsi4: 55.2, rsi14: 52.0 }),
  rsiRow('AMD', { rsi4: 15, rsi14: 44.4, down_streak: 2, status: '2nd down day' }),
];
let RSI_ROWS = RSI_START;
// ── chart data: 70 weekdays of made-up closes (zig-zag with a drift so the RSI moves) ──
const DAYS = []; for (let d = new Date('2026-09-01T12:00:00Z'); d <= new Date('2026-12-09T12:00:00Z'); d = new Date(d.getTime() + 864e5)) if (![0, 6].includes(d.getUTCDay())) DAYS.push(d.toISOString().slice(0, 10));
const closeAt = i => +(40 + i * 0.15 + Math.sin(i / 2.3) * 3 + (i % 5 === 0 ? -2 : 0)).toFixed(2);
const daily = () => DAYS.map((d, i) => { const c = closeAt(i); return { trading_date: d, open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 100000 + i * 1000 }; });
const SLOTS = [[9, 30], [10, 30], [11, 30], [12, 30], [13, 30], [14, 30], [15, 30]];
const hourly = () => ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09'].flatMap((d, di) => SLOTS.map(([h, m], i) => { const c = +(50 + Math.sin((di * 7 + i) / 1.7) * 2 + (di * 7 + i) * 0.05).toFixed(2);
  return { t: Date.parse(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`) / 1000 + 5 * 3600, o: c, h: c * 1.005, l: c * 0.995, c, v: 1000 + i * 10 }; }));
// the independent reference: Wilder RSI of a list of closes
const refRsi = (cl, n) => { const out = Array(cl.length).fill(null); let ag = 0, al = 0; for (let i = 1; i < cl.length; i++) { const g = Math.max(cl[i] - cl[i - 1], 0), l = Math.max(cl[i - 1] - cl[i], 0);
  if (i <= n) { ag += g / n; al += l / n; } else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; } if (i >= n) out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al); } return out; };

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`; RSI_ROWS = RSI_START;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [], calls = [];
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method(), q = u.searchParams;
    if (u.hostname.startsWith('localhost') || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.endsWith('/functions/v1/chart-data')) return route.fulfill({ json: { candles: hourly().map(r => ({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })) } });
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (m === 'POST' && p.includes('/rpc/')) {
      const name = p.split('/').pop(), body = JSON.parse(route.request().postData() || '{}'); calls.push({ name, body });
      if (name === 'mag_rsi_today') return route.fulfill({ json: RSI_ROWS });
      if (name === 'jr_big_live_scan') return route.fulfill({ json: body.p_list === 'mag' ? MAG_ROWS : [] });
      return route.fulfill({ json: [] });
    }
    if (m !== 'GET') return route.fulfill({ status: 201, json: [] });
    if (p.endsWith('/price_history')) return route.fulfill({ json: /eq\.(TSLA|CHRT)$/.test(q.get('symbol') || '') ? daily() : [] });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function' && typeof jcOpenFull === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.documentElement.style.setProperty('--hdr-h', '0px'); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); WM.at = Date.now() + 1e9; CF.at = Date.now() + 1e9; CF.rows = []; });
  const settle = () => page.waitForTimeout(700);

  // ── 1. the MAG 7+ tab ──
  await page.evaluate(async () => { await jrEodScan('mag', 'live'); }); await settle();
  const heads = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr:first-child th')].map(t => t.innerText.trim().toLowerCase()));
  const at = heads.indexOf('rsi 4d');
  ok(at > 0 && heads[at - 1] === 'meter' && heads[at + 1] === 'vol. pace', `${tag}: column "RSI 4D" sits right after Meter (${heads.join(' | ')})`);
  const cells = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#jr-eod-tbl td.mr-cell')].map(td => [td.dataset.mr, { text: td.innerText.replace(/\s+/g, ' ').trim(), title: td.title, valColor: td.querySelector('.mr-val') ? getComputedStyle(td.querySelector('.mr-val')).color : null, low: !!td.querySelector('.mr-low'), badge: td.querySelector('.mr-badge') ? { text: td.querySelector('.mr-badge').innerText, cls: td.querySelector('.mr-badge').className, color: getComputedStyle(td.querySelector('.mr-badge')).color } : null }])));
  ok(cells.TSLA.text === '12.3 Dip 61%' && cells.TSLA.low && cells.TSLA.badge.cls.includes('mr-dip'), `${tag}: TSLA shows 12.3 and the badge "Dip 61%" (${cells.TSLA.text})`);
  ok(cells.MU.text === '41 Bounce 84%' && cells.MU.badge.cls.includes('mr-bounce') && !cells.MU.low, `${tag}: MU shows 41 and the badge "Bounce 84%"`);
  ok(cells.NVDA.text === '55.2' && cells.NVDA.badge === null && !cells.NVDA.low, `${tag}: NVDA shows 55.2 and no badge`);
  ok(cells.AMD.low && cells.AMD.text === '15', `${tag}: 15 counts as green (15 or lower)`);
  ok(cells.TSLA.valColor !== cells.NVDA.valColor && cells.AMD.valColor === cells.TSLA.valColor, `${tag}: the value is green at 15 or lower and grey above (${cells.TSLA.valColor} vs ${cells.NVDA.valColor})`);
  ok(cells.TSLA.badge.color !== cells.MU.badge.color, `${tag}: the Dip badge is green and the Bounce badge is blue (different colors)`);
  ok(/3rd down day/.test(cells.TSLA.title) && /next day closes higher 61%/.test(cells.TSLA.title) && /RSI 14 38\.1/.test(cells.TSLA.title) && /live price/.test(cells.TSLA.title), `${tag}: tooltip has the status, the stats line and RSI 14`);
  ok(/1st up day after 3 down days/.test(cells.MU.title) && /trades above that close 84%/.test(cells.MU.title), `${tag}: Bounce tooltip has the status and its stats`);
  ok(cells.AAPL && cells.AAPL.text === '—' || !cells.AAPL, `${tag}: a stock with no RSI row shows —`);
  ok(calls.filter(c => c.name === 'mag_rsi_today').length >= 1 && calls.filter(c => c.name === 'mag_rsi_today').every(c => JSON.stringify(c.body) === '{}'), `${tag}: the page calls mag_rsi_today with no arguments`);
  const noneRow = await page.evaluate(() => { const r = [...document.querySelectorAll('#jr-eod-tbl tr')].find(tr => /No live quote/.test(tr.innerText)); const th = document.querySelectorAll('#jr-eod-tbl tr:first-child th').length; if (!r) return null; return { span: [...r.children].reduce((a, c) => a + (c.colSpan || 1), 0), th }; });
  ok(noneRow && noneRow.span === noneRow.th, `${tag}: a "no live quote" row still lines up with the header (${noneRow && noneRow.span} of ${noneRow && noneRow.th} columns)`);
  // the 60-second refresh brings the new numbers
  RSI_ROWS = RSI_ROWS.map(r => r.symbol === 'NVDA' ? { ...r, rsi4: 14, signal: 'dip', score_pct: 61, status: '3rd down day', down_streak: 3 } : r);
  await page.clock.fastForward(61000); await page.waitForTimeout(1500);
  const nv = await page.evaluate(() => { const td = document.querySelector('#jr-eod-tbl td.mr-cell[data-mr="NVDA"]'); return td && td.innerText.replace(/\s+/g, ' ').trim(); });
  ok(nv === '14 Dip 61%', `${tag}: after the 60-second refresh NVDA reads "${nv}"`);
  // other tabs have no such column
  await page.evaluate(async () => { await jrEodScan('large', 'live'); }); await settle();
  ok(await page.evaluate(() => !/RSI 4D/i.test(document.getElementById('jr-eod-tbl').innerText)), `${tag}: Large caps has no RSI 4D column`);

  // ── 2. the pop-up (the blue candle icon) ──
  await page.evaluate(async () => { jrEodClose && jrEodClose(); });
  const popup = async sym => { await page.evaluate(s => { hideHoverPopup(); document.getElementById('tst-ico')?.remove(); const b = document.createElement('div'); b.id = 'tst-ico'; b.style.cssText = 'position:fixed;left:8px;top:90px;width:20px;height:20px;z-index:99999'; document.body.appendChild(b); spPopup(s, b); }, sym);
    await page.waitForSelector('#sp-pop-rsi', { state: 'attached' }); await page.waitForTimeout(900);
    return page.evaluate(() => { const p = document.getElementById('hover-popup'); return { text: p.innerText.replace(/\s+/g, ' '), mr: document.querySelector('[data-mr-sym]') ? document.querySelector('[data-mr-sym]').innerText.replace(/\s+/g, ' ') : null }; }); };
  let pp = await popup('TSLA');
  ok(/RSI 14 · LAST 10 DAYS/i.test(pp.text) && !/RSI · LAST 10 DAYS/i.test(pp.text), `${tag}: the old list is now labelled "RSI 14 · last 10 days"`);
  ok(pp.mr && /RSI 4D/.test(pp.text) && /12\.3/.test(pp.mr) && /3rd down day/.test(pp.mr) && /DIP/.test(pp.mr) && /61%/.test(pp.mr) && /next day closes higher 61%/.test(pp.mr), `${tag}: pop-up shows RSI 4D 12.3, the status, the signal and the score (${pp.mr})`);
  ok(pp.text.indexOf('RSI 4D') < pp.text.indexOf('RSI 14 · LAST 10 DAYS'), `${tag}: RSI 4D comes before the RSI 14 list`);
  pp = await popup('MU');
  ok(pp.mr && /1st up day after 3 down days/.test(pp.mr) && /BOUNCE/.test(pp.mr) && /84%/.test(pp.mr), `${tag}: MU pop-up shows the bounce status and 84%`);
  pp = await popup('ZZZZ');
  ok(pp.mr === null && /RSI 14 · LAST 10 DAYS/i.test(pp.text) && !/RSI 4D/.test(pp.text), `${tag}: a stock outside MAG 7+ has no RSI 4D block (only the relabelled list)`);
  await page.evaluate(() => { hideHoverPopup(); document.getElementById('tst-ico')?.remove(); });

  // ── 3. the chart ──
  const open = async (sym, tf = 'D') => {
    await page.evaluate(([s, t]) => { _jcPopTf = t; jcOpenFull(s); }, [sym, tf]);
    await page.waitForFunction(([s, t]) => JC.full && JC.full.sym === s && JC.full.tf === t && JC.full.cs, [sym, tf], { timeout: 25000 });
    await page.waitForTimeout(700);
  };
  await page.evaluate(() => { localStorage.removeItem('jc_rsi'); localStorage.removeItem('jc_rsin'); JC.rsi = true; JC.rsiN = 4; });
  await open('TSLA');
  const st = await page.evaluate(() => { const H = JC.full, r = document.querySelector('#jc-full-box .jc-rsi'), v = document.querySelector('#jc-full-box .jc-vol'); return { has: !!r && !!H.rs && !!H.rc, below: r && v && r.getBoundingClientRect().top >= v.getBoundingClientRect().bottom - 1, h: r ? r.getBoundingClientRect().height : 0,
    n: JC.rsiN, active: [...document.querySelectorAll('.jc-rsi-n.active')].map(b => b.innerText), closes: H.all.map(c => c.close), keys: H.all.map(c => typeof c.time === 'object' ? JSON.stringify(c.time) : c.time), map: [...H.rsiMap.entries()], lines: (H.rsiLines || []).length,
    btn: document.getElementById('jc-rsi-btn') && document.getElementById('jc-rsi-btn').innerText }; });
  ok(st.has && st.below && st.h >= 60, `${tag}: an RSI panel sits under the volume panel (height ${Math.round(st.h)})`);
  ok(st.n === 4 && st.active.join() === 'RSI 4D', `${tag}: RSI 4D is the default (${st.active})`);
  const ref4 = refRsi(st.closes, 4), got4 = new Map(st.map);
  ok(st.closes.length > 60 && st.keys.every((k, i) => ref4[i] == null ? got4.get(k) == null : Math.abs(got4.get(k) - ref4[i]) < 1e-9), `${tag}: the panel's RSI 4D equals the independent Wilder calculation on every candle (${st.closes.length} candles)`);
  ok(st.lines === 2, `${tag}: two guide lines`);
  const lines4 = await page.evaluate(() => JC.full.rsiLines.map(l => l.options().price));
  ok(lines4.join() === '15,85', `${tag}: guide lines at 15 and 85 (${lines4})`);
  ok(st.btn === '◉ RSI', `${tag}: the toolbar RSI button shows it is on`);
  // switch to RSI 14
  await page.locator('.jc-rsi-n[data-n="14"]').click(); await page.waitForTimeout(300);
  const s14 = await page.evaluate(() => ({ n: JC.rsiN, lines: JC.full.rsiLines.map(l => l.options().price), active: [...document.querySelectorAll('.jc-rsi-n.active')].map(b => b.innerText), map: [...JC.full.rsiMap.entries()], keys: JC.full.all.map(c => typeof c.time === 'object' ? JSON.stringify(c.time) : c.time), pref: localStorage.getItem('jc_rsin'), val: document.querySelector('.jc-rsi-val').innerText }));
  const ref14 = refRsi(st.closes, 14), got14 = new Map(s14.map);
  ok(s14.n === 14 && s14.lines.join() === '30,70' && s14.active.join() === 'RSI 14' && s14.pref === '14', `${tag}: switch to RSI 14: lines 30 and 70, remembered (${s14.lines})`);
  ok(s14.keys.every((k, i) => ref14[i] == null ? got14.get(k) == null : Math.abs(got14.get(k) - ref14[i]) < 1e-9), `${tag}: RSI 14 equals the independent calculation too`);
  ok(Math.abs(Number(s14.val) - ref14[ref14.length - 1]) < 0.06, `${tag}: the panel shows the last value (${s14.val})`);
  await page.locator('.jc-rsi-n[data-n="4"]').click(); await page.waitForTimeout(200);
  // the choice survives a redraw (timeframe change) and is also read at start
  await page.evaluate(() => jcRsiSet(14)); await page.evaluate(() => jcSet('W')); await page.waitForFunction(() => JC.full && JC.full.tf === 'W' && JC.full.cs, null, { timeout: 20000 }); await page.waitForTimeout(500);
  ok(await page.evaluate(() => JC.rsiN === 14 && !!document.querySelector('.jc-rsi') && document.querySelector('.jc-rsi-n.active').innerText === 'RSI 14'), `${tag}: after a time-frame change the panel is still there, still RSI 14`);
  await page.evaluate(() => jcRsiSet(4));
  // intraday: same panel on the same candles
  await page.evaluate(() => jcSet('1h')); await page.waitForFunction(() => JC.full && JC.full.tf === '1h' && JC.full.cs, null, { timeout: 20000 }); await page.waitForTimeout(600);
  const ih = await page.evaluate(() => ({ has: !!document.querySelector('.jc-rsi'), closes: JC.full.all.map(c => c.close), keys: JC.full.all.map(c => typeof c.time === 'object' ? JSON.stringify(c.time) : c.time), map: [...JC.full.rsiMap.entries()] }));
  const refI = refRsi(ih.closes, 4), gotI = new Map(ih.map);
  ok(ih.has && ih.closes.length >= 20 && ih.keys.every((k, i) => refI[i] == null ? gotI.get(k) == null : Math.abs(gotI.get(k) - refI[i]) < 1e-9), `${tag}: on the 1-hour chart the panel uses the same candles (${ih.closes.length}) and matches the calculation`);
  await page.evaluate(() => jcSet('D')); await page.waitForFunction(() => JC.full && JC.full.tf === 'D' && JC.full.cs, null, { timeout: 20000 }); await page.waitForTimeout(500);
  // hide / show, remembered
  await page.evaluate(() => jcRsiToggle()); await page.waitForFunction(() => JC.full && JC.full.cs && !JC.full.rc, null, { timeout: 20000 }); await page.waitForTimeout(400);
  ok(await page.evaluate(() => !document.querySelector('.jc-rsi') && localStorage.getItem('jc_rsi') === 'false' && document.getElementById('jc-rsi-btn').innerText === '○ RSI'), `${tag}: the RSI button hides the panel and the choice is saved`);
  ok(await page.evaluate(() => { const v = document.querySelector('#jc-full-box .jc-vol'); return !!v && v.getBoundingClientRect().height > 30; }), `${tag}: with the panel hidden the chart is as before (volume still shown)`);
  await page.evaluate(() => jcCloseFull()); await page.evaluate(() => { JC.rsi = jcPref('rsi', true); });
  await open('CHRT');
  ok(await page.evaluate(() => !document.querySelector('.jc-rsi')), `${tag}: the hidden choice is remembered when another chart opens`);
  await page.evaluate(() => jcRsiToggle()); await page.waitForFunction(() => JC.full && JC.full.cs && JC.full.rc, null, { timeout: 20000 }); await page.waitForTimeout(400);
  ok(await page.evaluate(() => !!document.querySelector('.jc-rsi') && localStorage.getItem('jc_rsi') === 'true'), `${tag}: the button shows it again`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 160) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
