import { chromium, webkit, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
import { xspStrikes, spxStrikes, alertText, spreadQuote, riskInputs, riskParts, riskResult, riskLight } from '../../supabase/functions/xsp-spx/rules.js';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };

// STEP 136: strike rules (made-up prices)
const pair = s => `${s.long}/${s.short}`;
ok(pair(xspStrikes(750.60)) === '745/746', 'XSP 750.60 → 745/746');
ok(pair(xspStrikes(751)) === '746/747', 'XSP exactly on a strike');
ok(pair(spxStrikes(7500)) === '7470/7475', 'SPX 7500 → 7470/7475');
ok(pair(spxStrikes(7800)) === '7770/7775', 'SPX 7800 → 7770/7775');
ok(pair(spxStrikes(7797)) === '7765/7770', 'SPX 7797 → 7765/7770');
ok(alertText({ xsp: 750.6, spx: 7500, spy: 748.9 }) === 'XSP/SPX 2:00 PM — XSP 750.60 → 745 / 746 · SPX 7,500.00 → 7470 / 7475 · SPY 748.90', 'Telegram text');

// STEP 141: spread quote math (made-up quotes): long 30.10 / 30.60, short 25.40 / 25.90
const q = spreadQuote({ bid: 30.10, ask: 30.60 }, { bid: 25.40, ask: 25.90 });
ok(q && q.bid === 4.20 && q.ask === 5.20 && q.mark === 4.70, `spread bid 4.20 / ask 5.20 / mark 4.70 → ${JSON.stringify(q)}`);
ok(spreadQuote({ bid: 30.10, ask: 30.60 }, null) === null && spreadQuote({ bid: 0, ask: 0 }, { bid: 1, ask: 2 }) === null && spreadQuote({ bid: NaN, ask: 1 }, { bid: 1, ask: 2 }) === null, 'a missing or dead leg gives no quote');

// STEP 142: 2 PM risk score — made-up bars. A day is 48 five-minute bars 10:00–13:55; `make` builds one from a price path.
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const makeBars = (path, range = 2) => path.map((c, i) => { const o = i ? path[i - 1] : path[0]; return { o, h: Math.max(o, c) + range / 2, l: Math.min(o, c) - range / 2, c }; });
const line = (from, to, n = 48) => Array.from({ length: n }, (_, i) => from + (to - from) * (i + 1) / n);
const day = (path, vix10, vix14, over = {}) => ({ bars: makeBars(path), price14: path.at(-1), vix10, vix14, spxShort: path.at(-1) - 20, xspShort: path.at(-1) / 10 - 2, xspPrice14: path.at(-1) / 10, ...over });
const risePath = line(7500, 7548);   // the first bar's open is 7501 (path[0]), so the window runs 7501 → 7548
const rise = riskInputs(day(risePath, 16, 15.2));
ok(rise && near(rise.trend_pct, (7548 / 7501 - 1) * 100, 1e-9) && rise.up_share > 0.97 && rise.r2 > 0.99, `risk: steady rise → trend ${rise?.trend_pct?.toFixed(2)}%, nearly all bars up, R² ${rise?.r2?.toFixed(3)}`);
const fall = riskInputs(day(line(7500, 7400), 16, 19.2));
ok(fall && fall.trend_pct < -1.2 && fall.up_share === 0 && fall.r2 < -0.99 && near(fall.vix_chg_pct, 20, 1e-9) && fall.drop_pts > 99 && fall.range_pos < 0.05, `risk: steady fall → trend ${fall?.trend_pct?.toFixed(2)}%, R² ${fall?.r2?.toFixed(3)}, VIX +20%, drop ${fall?.drop_pts?.toFixed(0)} pts, at the low ${fall?.range_pos?.toFixed(2)}`);
const flat = riskInputs(day(Array.from({ length: 48 }, () => 7500), 16, 16));
ok(flat && flat.chop_ratio === 0 && flat.wick_pct > 0 && flat.expected_move === 0 && flat.cushion_spx_em === null, 'risk: a dead-flat day has no swings, no expected move and no cushion ratio (no division by zero)');
// the zig-zag: ±1 point every bar. 5-minute sd = 1/7500; VIX-implied sd = vix / 100 / √(252 × 78)
const zig = riskInputs(day(Array.from({ length: 48 }, (_, i) => 7500 + (i % 2 ? 1 : 0)), 16, 16, { spxShort: 7481 }));
const implied = 0.16 / Math.sqrt(252 * 78), sdZig = zig.chop_ratio * implied;
ok(near(sdZig, 1 / 7500, 1e-5) && near(zig.expected_move, sdZig * Math.sqrt(24) * zig.price14, 1e-9) && near(zig.cushion_spx_em, 20 / zig.expected_move, 1e-9), `risk: choppiness vs VIX, expected move = sd × √24 × price, cushion = (price − short) ÷ expected move (${zig.chop_ratio.toFixed(2)}×, ${zig.expected_move.toFixed(1)} pts)`);
ok(near(zig.cushion_xsp_em, (zig.price14 / 10 - (zig.price14 / 10 - 2)) / (zig.expected_move / 10), 1e-9), 'risk: XSP cushion uses its own short strike');
const wickPct = riskInputs(day(Array.from({ length: 48 }, () => 7500), 16, 16)).wick_pct;
ok(near(wickPct, 2 / 7500 * 100, 1e-9), `risk: wicks = average (high − low) per bar in % (${wickPct.toFixed(4)})`);
ok(riskInputs({ ...day(line(7500, 7510), 16, 16), bars: makeBars(line(7500, 7510)).slice(1) }) === null && riskInputs({ ...day(line(7500, 7510), 16, 16), price14: NaN }) === null, 'risk: a missing bar or price gives no score');
ok(riskInputs(day(line(7500, 7510), null, null)).vix_chg_pct === null && riskResult(day(line(7500, 7510), null, null)).score >= 0, 'risk: no VIX bars still scores (VIX part neutral)');

// score range and one example day per light
const scores = [rise, fall, flat, zig].filter(Boolean).map(i => Math.round(Object.values(riskParts(i)).reduce((a, b) => a + b, 0)));
ok(scores.every(v => v >= 0 && v <= 100), `risk: score stays 0–100 (${scores})`);
// zig-zag days: the price alternates between the line and the line + amp, short strike `gap` points under the last price
const zigDay = (to, amp, vix14, gap) => { const path = line(7500, to).map((v, i) => v + (i % 2 ? amp : 0)); return riskResult(day(path, 16, vix14, { spxShort: path.at(-1) - gap })); };
const green = riskResult(day(risePath, 16, 15.2, { spxShort: 7400 })), yellow = zigDay(7490, 8, 17, 30), orange = zigDay(7485, 10, 17.6, 25), red = zigDay(7400, 12, 20, 25);
const seen = [green, yellow, orange, red].map(r => `${r.light}:${r.score}`).join(' ');
ok(green.light === 'green' && yellow.light === 'yellow' && orange.light === 'orange' && red.light === 'red', `risk: one example day per light → ${seen}`);
ok(red.reason.includes('falling') && red.reason.includes('VIX +'), `risk: reason names what is wrong → "${red.reason}"`);
ok(/choppy/.test(orange.reason) || /VIX|cushion|dropped/.test(orange.reason), `risk: orange reason → "${orange.reason}"`);
ok([0, 24, 25, 59, 60, 74, 75, 100].map(riskLight).join() === 'red,red,orange,orange,yellow,yellow,green,green', 'risk: cut-offs 25 / 60 / 75');

const row = (d, x, s, extra = {}) => ({ d, spx_1400: 7500, spx_1555: s[0], spx_1600: s[1], xsp_1400: 750.6, xsp_1555: x[0], xsp_1600: x[1], spy_1400: 748.9, spy_1555: 749, spy_1600: 749.1, xsp_long: 745, xsp_short: 746, spx_long: 7470, spx_short: 7475, xsp_entry: null, spx_entry: null, xsp_sp_1400_bid: null, risk_score: null, risk_light: null, risk_reason: null, strikes_edited: false, note: null, source: 'backfill', ...extra });
const QUARTER = d => ['14:15', '14:30', '14:45', '15:00', '15:15', '15:30', '15:45'].map((t, i) => ({ d, t, spx: 7480 + i * 10, xsp: 748 + i, spy: 747.5, spx_dist: i * 5 - 5, xsp_dist: 2 - i, xsp_mark: i ? 1 : null, spx_mark: 4.85 }));
const FIX = () => [row('2026-12-08', [747, 745.4], [7485, 7472], { risk_score: 48, risk_light: 'orange', risk_reason: 'choppy 1.8× normal, VIX +6%', risk_light_1400: 'orange', light_1400_xsp: 'orange', cushion_1400_xsp_em: 1.9, reason_1400_xsp: 'choppy 1.8× normal, VIX +6%', light_1400_spx: 'red', cushion_1400_spx_em: 0.9, reason_1400_spx: 'skip: cushion only 0.9× expected move', light_1400_source: 'live', xsp_entry: 0.8, spx_entry: 4, xsp_sp_1400_bid: 4.2, xsp_sp_1400_ask: 5.2, xsp_sp_1400_mark: 4.7, spx_sp_1555_bid: 1, spx_sp_1555_ask: 1.5, spx_sp_1555_mark: 1.25 }), row('2026-12-07', [744, 746], [7465, 7475])];

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`, browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], writes = [];
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname;
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    if (p.endsWith('/xsp_spx_15min')) return route.fulfill({ json: QUARTER('2026-12-08') });
    if (!p.endsWith('/xsp_spx_days')) return route.fulfill({ json: [] });
    if (m === 'GET') return route.fulfill({ json: FIX() });
    writes.push({ m, d: u.searchParams.get('d'), body: JSON.parse(route.request().postData() || '{}') });
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/'); await page.waitForFunction(() => typeof xspInit === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  await page.evaluate(() => goPage('xsp', null)); await page.waitForSelector('#xsp-table tbody tr', { timeout: 20000 });
  const math = await page.evaluate(() => [xspResult(747, 745, 746, 0.8), xspResult(745.4, 745, 746, 0.8), xspResult(744, 745, 746, 0.8), xspResult(7485, 7470, 7475, 4), xspResult(746, 745, 746, null)].map(x => `${x.status} ${x.value} ${x.pnl}`));
  ok(JSON.stringify(math) === JSON.stringify(['FULL 1 20', 'PARTIAL 0.4 -40', 'WORTHLESS 0 -80', 'FULL 5 100', 'FULL 1 null']), `${tag}: status and P&L math ${JSON.stringify(math)}`);
  const text = sel => page.locator(sel).innerText().then(t => t.replace(/\s+/g, ' '));
  const heads = await page.locator('#xsp-table th').count(), first = await page.locator('#xsp-table tbody tr').first().getAttribute('data-d');
  ok(heads === 24 && first === '2026-12-08', `${tag}: 24 columns (the 2:00 PM light replaces Risk 2 PM), newest first (${heads}, ${first})`);
  ok(await text('#xsp-table tbody tr[data-d="2026-12-08"]').then(t => t.includes('4.20 / 5.20 / 4.70') && t.includes('1.00 / 1.50 / 1.25')) && (await page.locator('#xsp-table tbody tr[data-d="2026-12-07"] td[title^="Yahoo"]').first().innerText()) === '—', `${tag}: spread quotes shown, empty when none`);
  ok((await page.locator('#xsp-table th', { hasText: 'spread 3:55' }).count()) === 2 && (await page.locator('#xsp-table th', { hasText: 'Yahoo, may be ~15 min delayed' }).count()) === 4, `${tag}: quote columns say Yahoo may be delayed`);
  const colors = await page.evaluate(() => [[744.99, 745, 'xsp'], [745, 745, 'xsp'], [745.01, 745, 'xsp'], [746, 745, 'xsp'], [746.01, 745, 'xsp'], [7474, 7475, 'spx'], [7475, 7475, 'spx'], [7479.5, 7475, 'spx'], [7480, 7475, 'spx'], [7480.01, 7475, 'spx'], [null, 7475, 'spx']].map(a => xspColor(...a)));
  ok(JSON.stringify(colors) === JSON.stringify(['var(--red)', '', '#ff9f43', '#ff9f43', 'var(--green)', 'var(--red)', '', '#ff9f43', '#ff9f43', 'var(--green)', '']), `${tag}: colours red / none / orange (up to 1 strike) / green, XSP and SPX ${JSON.stringify(colors)}`);
  const priceColor = (d, n) => page.locator(`#xsp-table tbody tr[data-d="${d}"] td`).nth(n).evaluate(el => el.style.color);
  ok((await Promise.all([4, 5, 7, 8].map(n => priceColor('2026-12-08', n)))).join() === 'var(--green),var(--red),rgb(255, 159, 67),var(--red)' && (await Promise.all([3, 6, 9, 10, 11].map(n => priceColor('2026-12-08', n)))).join('') === '', `${tag}: SPX / XSP 3:55 and 4:00 coloured (green, red, orange, red), 2:00 and SPY not`);
  // STEP 155: 2→4 PM move in index points — sits right after the 2:00 PM light; up / down / zero / missing (made-up prices)
  const moveHeads = await page.locator('#xsp-table thead th').allTextContents();
  ok(moveHeads[1].startsWith('2:00 PM light') && moveHeads[2] === '2→4 PM' && !moveHeads.some(t => t.includes('Risk 2 PM')), `${tag}: "2:00 PM light" is the only light column, then "2→4 PM"`);
  const moveCell = d => page.locator(`#xsp-table tbody tr[data-d="${d}"] td.xsp-2to4`);
  const moveText = async d => (await moveCell(d).innerText()).replace(/\s+/g, ' ');
  ok(await page.locator('#xsp-table tbody tr[data-d="2026-12-08"] td').nth(2).getAttribute('class') === 'xsp-2to4', `${tag}: the move cell is the cell right after the 2:00 PM light cell`);
  ok(await moveText('2026-12-08') === 'SPX −28.00 XSP −5.20' && await moveText('2026-12-07') === 'SPX −25.00 XSP −4.60', `${tag}: down days show the minus sign and 2 decimals`);
  await page.evaluate(() => {
    window.__xspRows = XSP.rows;
    const base = XSP.rows[0], mk = (d, spx, xsp) => ({ ...base, d, spx_1400: 7500, spx_1600: spx, xsp_1400: 750.6, xsp_1600: xsp, risk_score: null, risk_light: null });
    XSP.rows = [mk('2026-11-30', 7512.4, 751.84), mk('2026-11-27', 7500, 750.6), mk('2026-11-26', null, null), mk('2026-11-25', 7500.004, 750.6)];
    xspRender();
  });
  ok(await moveText('2026-11-30') === 'SPX +12.40 XSP +1.24' && await moveText('2026-11-27') === 'SPX 0.00 XSP 0.00' && await moveText('2026-11-26') === 'SPX — XSP —', `${tag}: up shows +, zero shows no sign, missing price shows —`);
  const moveColors = d => moveCell(d).locator('div').evaluateAll(els => els.map(e => e.className));
  ok((await moveColors('2026-11-30')).join() === 'jr-pos,jr-pos' && (await moveColors('2026-11-27')).join() === ',' && (await moveColors('2026-11-26')).join() === ',', `${tag}: green when up, no colour when 0 or missing`);
  ok(await moveText('2026-11-25') === 'SPX 0.00 XSP 0.00', `${tag}: a move that rounds to 0.00 has no sign`);
  await page.evaluate(() => { XSP.rows = window.__xspRows; xspRender(); });
  ok((await moveColors('2026-12-08')).join() === 'jr-neg,jr-neg', `${tag}: red when down`);
  const lightCell = d => page.locator(`#xsp-table tbody tr[data-d="${d}"] td.xsp-light1400`);
  ok((await lightCell('2026-12-08').innerText()).replace(/\s+/g, ' ') === 'XSP 🟠 1.9× SPX 🔴 0.9×' && (await lightCell('2026-12-08').locator('div').first().getAttribute('title')).includes('choppy 1.8× normal, VIX +6%') && (await lightCell('2026-12-07').innerText()) === '—' && (await page.locator('#xsp-table td.xsp-risk').count()) === 0, `${tag}: 2:00 PM light shows XSP and SPX with cushion, hover gives the reason, empty when none; no old Risk column`);
  ok(!(await page.locator('#xsp-legend').isVisible()), `${tag}: legend hidden at first`);
  await page.locator('#xsp-legend-btn').click();
  const legend = await text('#xsp-legend');
  ok(await page.locator('#xsp-legend').isVisible() && ['🟢 steady or rising, spreads almost always finished full', '🟡 mostly calm, likely holds', '🟠 choppy or VIX rising — trade smaller or skip', '🔴 big drops, VIX jumping — too risky today', 'Do not pay more than $4.25 (SPX) or $0.86 (XSP).'].every(l => legend.includes(l)), `${tag}: ⓘ legend shows the four lights and the price limits`);
  await page.locator('#xsp-legend-btn').click();
  // STEP 151: banner on the event day itself (the test clock says Wed 2026-12-09, the Fed decision) and the note on an event row
  ok((await text('#xsp-event-banner')) === '⚠ Fed decision today 2:00 PM — light set to red', `${tag}: banner above the table on the day itself`);
  await page.evaluate(() => { const L = (d, light, reason) => ({ d, risk_light_1400: light, light_1400_xsp: light, light_1400_spx: light, reason_1400_xsp: reason, reason_1400_spx: reason, cushion_1400_xsp_em: 2, cushion_1400_spx_em: 2, light_1400_source: 'live' });
    XSP.rows.push(L('2026-09-16', 'red', 'Fed decision today 2:00 PM — 🔴 (score 82)'), L('2026-09-17', 'green', 'calm and steady'), L('2026-09-11', 'orange', 'CPI today 8:30 AM — 🟠 (score 81)'), L('2026-11-10', 'red', 'CPI today 8:30 AM — 🔴 (score 10)')); xspRender(); });
  const evCell = d => page.locator(`#xsp-table tbody tr[data-d="${d}"] td.xsp-light1400`);
  const evText = async d => (await evCell(d).innerText()).replace(/\s+/g, ' ');
  ok(await evText('2026-09-16') === 'XSP 🔴 2.0× SPX 🔴 2.0× ⚠ Fed decision' && (await evCell('2026-09-16').locator('.xsp-event-note').getAttribute('title')) === '⚠ Fed decision today 2:00 PM — light set to red' && await evText('2026-09-17') === 'XSP 🟢 2.0× SPX 🟢 2.0×' && (await evCell('2026-09-17').locator('.xsp-event-note').count()) === 0, `${tag}: event row shows the red lights and the note; a normal row is unchanged`);
  ok(await evText('2026-09-11') === 'XSP 🟠 2.0× SPX 🟠 2.0× ⚠ CPI' && (await evCell('2026-09-11').locator('.xsp-event-note').getAttribute('title')) === '⚠ CPI today 8:30 AM — light set to orange' && (await evCell('2026-11-10').locator('.xsp-event-note').getAttribute('title')) === '⚠ CPI today 8:30 AM — light set to red', `${tag}: CPI day shows orange with its note; a calculated red stays red`);
  await page.evaluate(() => { XSP.rows = XSP.rows.filter(r => r.d >= '2026-12-01'); xspRender(); });
  // STEP 145: "▸ 15 min" opens that day's 7 snapshots under its row
  const quarter = page.locator('tr.xsp-q[data-q="2026-12-08"]');
  ok((await quarter.count()) === 0 && (await page.locator('#xsp-table tbody tr[data-d="2026-12-08"] .xsp-qbtn').innerText()).includes('▸ 15 min'), `${tag}: 15 min list closed at first`);
  await page.locator('#xsp-table tbody tr[data-d="2026-12-08"] .xsp-qbtn').click();
  const qHeads = await quarter.locator("th").allTextContents();
  ok((await quarter.locator('tbody tr').count()) === 7 && qHeads.join('|') === 'Time|SPX|XSP|SPY|XSP spread mark|SPX spread mark' && (await quarter.locator('tbody tr').first().innerText()).replace(/\s+/g, ' ') === '14:15 7,480.00 748.00 747.50 — 4.85', `${tag}: toggle opens 7 rows (${qHeads.join('|')})`);
  const qColor = (row, cell) => quarter.locator('tbody tr').nth(row).locator('td').nth(cell).evaluate(el => el.style.color);
  ok((await qColor(0, 1)) === 'var(--red)' && (await qColor(1, 1)) === 'inherit' && (await qColor(2, 1)) === 'rgb(255, 159, 67)' && (await qColor(3, 1)) === 'var(--green)' && (await qColor(0, 2)) === 'var(--green)' && (await qColor(2, 2)) === 'inherit' && (await qColor(3, 2)) === 'var(--red)', `${tag}: SPX / XSP coloured from the saved distance (red / none / orange / green)`);
  await page.locator('#xsp-table tbody tr[data-d="2026-12-08"] .xsp-qbtn').click();
  ok((await page.locator('#xsp-table tbody tr[data-d="2026-12-07"] .xsp-qbtn').innerText()).includes('15 min') && (await quarter.count()) === 0, `${tag}: toggle closes again`);
  let totals = await text('#xsp-totals');
  ok(totals.includes('2 days') && totals.includes('XSP — 3:55: 1 FULL / 0 PARTIAL / 1 WORTHLESS · P&L +$20.00') && totals.includes('4:00: 1 FULL / 1 PARTIAL / 0 WORTHLESS · P&L −$40.00') && totals.includes('P&L +$100.00') && totals.includes('P&L −$200.00'), `${tag}: totals count every day, P&L only days with an entry: ${totals}`);

  const field = (d, f) => page.locator(`#xsp-table input[data-d="${d}"][data-f="${f}"]`);
  const edit = async (d, f, v) => { await field(d, f).fill(v); await field(d, f).dispatchEvent('change'); await page.waitForTimeout(300); };
  await edit('2026-12-08', 'xsp_long', '746');
  ok((await field('2026-12-08', 'xsp_short').inputValue()) === '747' && writes.at(-1)?.body.strikes_edited === true && writes.at(-1)?.d === 'eq.2026-12-08', `${tag}: editing a strike moves the other one and is saved`);
  ok((await priceColor('2026-12-08', 7)) === 'inherit' && (await priceColor('2026-12-08', 8)) === 'var(--red)', `${tag}: XSP 3:55 (747) turns from orange to no colour when the short strike becomes 747`);
  let line = await text('#xsp-table tbody tr[data-d="2026-12-08"]');
  ok(line.includes('FULL / WORTHLESS') && line.includes('+$20.00 / −$80.00'), `${tag}: strike edit recalculates status and P&L: ${line}`);
  await edit('2026-12-07', 'spx_entry', '3');
  totals = await text('#xsp-totals');
  ok(writes.at(-1)?.body.spx_entry === 3 && totals.includes('P&L −$200.00') && totals.includes('4:00: 1 FULL / 1 PARTIAL'), `${tag}: entry is saved and totals follow: ${totals}`);
  const count = writes.length;
  await edit('2026-12-07', 'spx_long', 'abc');
  ok(writes.length === count && (await field('2026-12-07', 'spx_long').inputValue()) === '7470', `${tag}: junk input is not saved`);
  if (label === 'iPhone') ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${tag}: table scrolls inside its box`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await page.screenshot({ path: OUT + `xsp-${bn}-${label}.png` });
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
