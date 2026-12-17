import { chromium, webkit, APP_FILE, OUT } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const S = OUT;
const NEW = fs.readFileSync(APP_FILE);
let cur = NEW;
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(cur); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const NOW = '2026-12-01T16:00:00Z';   // Tuesday 11:00 ET
const IGNORE = /Failed to load resource|finance\.yahoo\.com|access control|Access-Control-Allow-Origin|net::ERR/;

// ---- the exact kinds of stored texts (HTML), as the database holds them
const T = {
  runnerA: sym => `🟩🟩\n🔥🔥 RUNNER 🚀 ${sym} +8% in 5 min · $4.98 (from $4.61) · +4% vs close after-hours\n📊 Volume today 820K (pre-market 1K) (after-hours 12K) = 397% of yesterday's 207K\nSTOP ${sym} to mute`,
  runnerB: sym => `🟨\n<b>🔥🔥 RUNNER ${sym} · $0.2750 · +42% today</b>\n<blockquote>📊 2.7M shares in the last 15 min · 5.6M today (10-day avg 16.6M)\n⬆️ $0.2582 15 min ago ·  — 30 min ago</blockquote>🟨 Ran like this 4× before\n⭐ On your Watchlist · STOP ${sym} to mute`,
  runnerOne: sym => `🟩\n<b>🔥 RUNNER ${sym} · $1.2000 · +25% today</b>\n<blockquote>📊 1.1M shares in the last 15 min · 3.0M today</blockquote>\nSTOP ${sym} to mute`,
  mag: (sq, sym, pct, px, pace, extra = '') => `${sq} <b>${sym} ${pct}</b> · $${px}${extra}\nMAG 7+ · 1 square = 1.23% · volume pace ${pace}× → <b>32%</b> go one square further\nSTOP ${sym} to mute`,
  magStar: sym => `🟪🟪🟪🟪🟪 <b>${sym} +9.0%</b> · $140.00\nMAG 7+ · 1 square = 1.2% · volume pace 1.2× · beyond its top-5% day\nSTOP ${sym} to mute`,
  magFlat: sym => `⬜ <b>${sym}</b> back near the previous close · +0.3% · $400.00`,
  ladder: (sq, sym, px, pace) => `${sq} <b>${sym}</b> $${px} · +10% from the 4:08 PM runner alert ($1.71)\nVolume ${pace}× its 20-day average → <b>86%</b> reach the next square (+10%)\nSTOP ${sym} to mute`,
  fifty: sym => `🟠 <b>${sym}</b> — 50-50 candle on Day 2 after the run. If it is not up in pre-market, watch the regular open. Entry: break above the 50-50 high $11.68 with volume · stop below its low $9.22 · history: 44% traded above the high next day, 44% closed higher.\nSTOP ${sym} to mute`,
  chase: sym => `🔺 <b>${sym}</b> — already above the 50-50 high $11.68 in pre-market ($12.10 · +4.1% · pre-market volume 1.2M at 8:15 AM) — don't chase.\nSTOP ${sym} to mute`,
  abc: sym => `📐 <b>${sym}</b> — A-B-C-D setup forming (5 min, regular).\nA: $3.45 → $6.74 (+95% at 10:10) · B: pullback to $5.27 (−22%) · C: base $5.36–$6.35 for 30 min.\nWatch for D: break above $6.35 with volume · stop below $5.36.\nhistory: 40% reached D\nSTOP ${sym} to mute`,
  dbreak: sym => `🚀 <b>${sym}</b> — D breakout above the C base $6.35 ($7.09 at 11:10, volume 1.7× the base). Don't chase more than +5% above $6.35 ($6.67).\nSTOP ${sym} to mute`,
  spike: (sym, px) => `🚀 ${sym} +4% in 1 min · $${px} (from $2.95) · +12% today\n📊 Volume today 12.1M (pre-market 3.4M) (after-hours 812K) = 1150% of yesterday's 1.4M\nSTOP ${sym} to mute`,
  high: (sym, px) => `📈 ${sym} new intraday high $${px} · +9% today\n📊 Volume today 3.0M = 210% of yesterday's 1.4M`,
};
// expected parse of each sample: [text, sym, type]
const SAMPLES = [
  [T.runnerA('ARAY'), 'ARAY', '🔥🔥 Runner'], [T.runnerB('GIPR'), 'GIPR', '🔥🔥 Runner'], [T.runnerOne('ONEX'), 'ONEX', '🔥 Runner'],
  [T.mag('🟨🟨🟨🟨', 'AVGO', '+5.8%', '343.01', '0.5', ' ⬇️'), 'AVGO', '🟩 Meter'], [T.mag('🟥🟥', 'TSLA', '-3.1%', '250.10', '1.4'), 'TSLA', '🟩 Meter'], [T.magStar('NVDA'), 'NVDA', '🟪 Meter'], [T.magFlat('MSFT'), 'MSFT', '🟩 Meter'],
  [T.ladder('🟩🟩', 'TWG', '1.88', '46'), 'TWG', '🟩 Meter'], [T.ladder('🟨', 'ZNB', '0.2490', '1'), 'ZNB', '🟩 Meter'],
  [T.fifty('BNAI'), 'BNAI', '🟠 50-50'], [T.chase('BNAI'), 'BNAI', "🔺 Don't chase"], [T.abc('GLAS'), 'GLAS', '📐 A-B-C setup'], [T.dbreak('GLAS'), 'GLAS', '🚀 D breakout'],
  [T.spike('PLAIN', '3.10'), 'PLAIN', 'Spike up'], [T.high('PLAIN', '3.30'), 'PLAIN', 'New high'],
  ['🟠 SINGLE PATTERN PENNY · ⏳ FORMING 3:55 PM\n$AZZ · AZZ Inc.\n✅ ok', 'AZZ', 'SP Penny'],
];
// the feed: ET clock → UTC (EST = +5h). Days: 11/24, 11/25, 11/27, 11/30, 12/1
const at = (day, hhmm) => { const [h, m] = hhmm.split(':').map(Number), [y, mo, d] = day.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, d, h + 5, m)).toISOString(); };   // ET (EST) → UTC
let id = 100; const row = (day, t, text) => ({ id: id++, at: at(day, t), text });
function feed() {
  const r = [];
  r.push(row('2026-12-01', '09:35', T.runnerA('ARAY')), row('2026-12-01', '09:50', T.spike('ARAY', '4.98')), row('2026-12-01', '10:10', T.high('ARAY', '5.20')));
  r.push(row('2026-12-01', '09:40', T.runnerB('GIPR')), row('2026-12-01', '10:20', T.ladder('🟩🟩', 'GIPR', '0.3100', '12')));
  r.push(row('2026-12-01', '10:05', T.ladder('🟩🟩', 'TWG', '1.88', '46')), row('2026-12-01', '10:30', T.ladder('🟨', 'ZNB', '0.2490', '1')));
  r.push(row('2026-12-01', '10:15', T.runnerOne('ONEX')));
  r.push(row('2026-11-30', '20:10', T.fifty('BNAI')), row('2026-12-01', '08:15', T.chase('BNAI')), row('2026-12-01', '09:40', T.spike('BNAI', '9.10')));
  r.push(row('2026-12-01', '10:40', T.abc('GLAS')), row('2026-12-01', '11:10', T.dbreak('GLAS')), row('2026-12-01', '11:12', T.runnerB('GLAS')));
  r.push(row('2026-12-01', '10:00', T.spike('PLAIN', '3.10')), row('2026-12-01', '10:50', T.high('PLAIN', '3.30')));
  r.push(row('2026-12-01', '10:20', T.spike('WLST', '2.20')), row('2026-12-01', '10:25', T.spike('SCNSTAR', '1.40')));
  // large caps (MAG 7+ meters)
  r.push(row('2026-12-01', '10:00', T.mag('🟨🟨', 'AVGO', '+2.5%', '343.01', '0.5')), row('2026-12-01', '10:45', T.mag('🟨🟨🟨🟨', 'AVGO', '+5.8%', '343.01', '0.5', ' ⬇️')));
  r.push(row('2026-12-01', '10:30', T.mag('🟥🟥', 'TSLA', '-3.1%', '250.10', '1.4')), row('2026-12-01', '10:35', T.magStar('NVDA')), row('2026-12-01', '10:36', T.magFlat('MSFT')));
  r.push(row('2026-12-01', '10:37', T.spike('AAPL', '230.00')));
  // earlier days, plus filler tickers so the table has a realistic size
  ['11/24', '11/25', '11/27', '11/30'].forEach((d, i) => { const day = `2026-${d.replace('/', '-')}`; ['ARAY', 'GIPR', 'PLAIN', 'TWG'].forEach((s, k) => r.push(row(day, `1${k}:05`, T.spike(s, '2.10')), row(day, `1${k}:25`, T.high(s, '2.40')))); });
  for (let k = 0; k < 14; k++) { const s = 'FIL' + String.fromCharCode(65 + k); r.push(row('2026-12-01', `0${(k % 6) + 4}:30`, T.spike(s, (1 + k / 10).toFixed(2))), row('2026-11-30', '11:30', T.high(s, (1 + k / 10).toFixed(2)))); }
  return r;
}
// ======================= STEP 301 =======================
const TODAY = '2026-12-01';
// what sp_watch_marks would return (stub). GIPR has meter_strong null on purpose.
const blank = { fifty_d: null, fifty_day_n: null, fifty_hi: null, fifty_lo: null, abcd_tf: null, abcd_stage: null, abcd_c_low: null, abcd_c_high: null, abcd_at: null, meter_level: null, meter_strong: null, meter_kind: null, meter_at: null, runner_tier: null };
const mk = (symbol, o) => ({ ...blank, symbol, ...o });
const WMROWS = [
  mk('BNAI', { fifty_d: TODAY, fifty_day_n: 2, fifty_hi: 11.68, fifty_lo: 10.2 }),
  mk('SCNSTAR', { fifty_d: TODAY, fifty_day_n: 3, fifty_hi: 1.4, fifty_lo: 1.1 }),
  mk('GLAS', { abcd_tf: 5, abcd_stage: 'D', abcd_c_low: 6.35, abcd_c_high: 6.7, abcd_at: '2026-12-01T16:10:00Z', runner_tier: '15' }),
  mk('FILA', { abcd_tf: 1, abcd_stage: 'C', abcd_c_low: 1.0, abcd_c_high: 1.2, abcd_at: '2026-12-01T15:00:00Z' }),
  mk('ARAY', { meter_level: 2, meter_strong: true, meter_kind: 'run', meter_at: '2026-12-01T15:00:00Z', runner_tier: '15' }),
  mk('ONEX', { runner_tier: '30' }),
  mk('GIPR', { meter_level: 2, meter_strong: null, meter_kind: 'run', meter_at: '2026-12-01T15:20:00Z' }),   // null colour
  mk('TWG', { meter_level: 2, meter_strong: true, meter_kind: 'run', meter_at: '2026-12-01T15:05:00Z' }),
  mk('ZNB', { meter_level: 1, meter_strong: false, meter_kind: 'run', meter_at: '2026-12-01T15:30:00Z' }),
  mk('AVGO', { meter_level: 4, meter_strong: false, meter_kind: 'mag', meter_at: '2026-12-01T15:45:00Z' }),
  mk('TSLA', { meter_level: -2, meter_strong: true, meter_kind: 'mag', meter_at: '2026-12-01T15:30:00Z' }),
  mk('NVDA', { meter_level: 6, meter_strong: true, meter_kind: 'mag', meter_at: '2026-12-01T15:35:00Z', abcd_tf: 1, abcd_stage: 'C', abcd_c_low: 140, abcd_c_high: 141.5, abcd_at: '2026-12-01T15:00:00Z' }),
];
const spRow = (symbol, tier) => ({ symbol, name: symbol + ' Inc.', tier, sector: 'Tech', signal_date: '2026-11-28', prior3d_pct: -5, dip_pct: -2, day_chg_pct: 3.1, vol_x: 1.8, close: 3.1, stop: 2.9, target: 3.6, status: 'open', updown: 'DDDUU', down5: 4, rsi_signal: 38, rsi10: [], computed_at: '2026-12-01T20:00:00Z' });
const SPROWS = [...['ARAY', 'GIPR', 'TWG', 'ZNB', 'BNAI', 'GLAS', 'PLAIN', 'ONEX'].map(s => spRow(s, 'penny')), ...['AVGO', 'TSLA', 'NVDA', 'AAPL'].map(s => spRow(s, 'large'))];
const CMP = ['AVGO', 'TSLA', 'NVDA', 'MSFT'].map(s => ({ symbol: s, name: s + ' Corp', list: 'mag7', sector: 'Tech', close: 100, last_date: '2026-12-01', day_chg_pct: 1, prior3d_pct: 0, dip_pct: 0, vol_x: 1, close_pos: 50, signal_date: null }));
const scanRow = (symbol, o = {}) => ({ symbol, close: 3.1, chg: 12, rv: 2.5, dollars: 2e6, vol: 1.2e6, score: 55, sess: 'regular', d: TODAY, ...o });
const SCAN = {
  jr_live_scan: ['ARAY', 'BNAI', 'PLAIN', 'GIPR'].map(s => scanRow(s)),
  llive: ['AVGO', 'TSLA'].map(s => scanRow(s, { close: 200 })),
  mlive: [scanRow('AVGO', { close: 343, chg: 5.8, level: 4, rv: 0.5, step: 1.23, odds: 32 }), scanRow('TSLA', { close: 250, chg: -3.1, level: -2, rv: 1.4, step: 1.5, odds: 40 }), scanRow('NVDA', { close: 140, chg: 9, level: 6, rv: 1.2, step: 1.2, odds: 5 })],
  eodPenny: ['GLAS', 'TWG'].map(s => scanRow(s)), eodLarge: ['AVGO', 'NVDA'].map(s => scanRow(s, { close: 200 })),
};
async function open301(bt, opts, o = {}) {
  const browser = await bt.launch(); const ctx = await browser.newContext(opts); const page = await ctx.newPage(); const errs = [], calls = { marks: 0 }; const rows = feed();
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), m = route.request().method(), p = u.pathname, body = JSON.parse(route.request().postData() || '{}');
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_watch_marks')) { calls.marks++; if (o.marksFail) return route.fulfill({ status: 500, json: { message: 'boom' } }); return route.fulfill({ json: o.marks || WMROWS }); }
    if (p.endsWith('/rpc/tg_feed')) return route.fulfill({ json: rows });
    if (p.endsWith('/rpc/sp_compare_rows')) return route.fulfill({ json: CMP });
    if (p.endsWith('/rpc/jr_live_scan')) return route.fulfill({ json: SCAN.jr_live_scan });
    if (p.endsWith('/rpc/jr_big_live_scan')) return route.fulfill({ json: body.p_list === 'mag' ? SCAN.mlive : SCAN.llive });
    if (p.endsWith('/rpc/jr_eod_scan')) return route.fulfill({ json: body.p_kind === 'penny' ? SCAN.eodPenny : SCAN.eodLarge });
    if (p.includes('/rpc/')) return route.fulfill({ json: [] });
    if (m !== 'GET') return route.fulfill({ status: 201, json: [] });
    if (p.endsWith('/single_pattern')) return route.fulfill({ json: SPROWS });
    if (p.endsWith('/jr_watch')) return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof tgParse === 'function' && typeof wmMarks === 'function');
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', username: 'tester', first_name: 'Test', features: { all: true } }; spaApply(); });
  return { browser, page, calls, errs: () => errs.filter(x => !IGNORE.test(x)) };
}
const settle = async (page, n = 3) => { for (let i = 0; i < n; i++) { await page.clock.runFor(300); await page.waitForTimeout(350); } };
const tgSyms = page => page.evaluate(() => [...document.querySelectorAll('#page-telegram tbody > tr')].filter(r => r.getAttribute('onclick')).map(r => r.querySelector('td b').textContent));
const spSyms = page => page.evaluate(() => [...document.querySelectorAll('#page-singlepattern tbody tr')].map(r => (r.getAttribute('onclick') || '').match(/spPopup\('([^']+)'/)?.[1]).filter(Boolean));
const scanSyms = page => page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].map(r => r.querySelector('td:nth-child(3) b')?.textContent).filter(Boolean));
const scanCell = (page, sym) => page.evaluate(s => { const tr = [...document.querySelectorAll('#jr-eod-tbl tr')].find(r => r.querySelector('td:nth-child(3) b')?.textContent === s); return tr ? tr.children[2].textContent.replace(/\s+/g, ' ').trim() : null; }, sym);
const spCell = (page, sym) => page.evaluate(s => { const tr = [...document.querySelectorAll('#page-singlepattern tbody tr')].find(r => (r.getAttribute('onclick') || '').includes(`'${s}'`)); return tr ? { text: tr.children[0].innerText.replace(/\s+/g, ' ').trim(), tips: [...tr.children[0].querySelectorAll('[title]')].map(x => x.title) } : null; }, sym);
const tgCell = (page, sym) => page.evaluate(s => { const tr = [...document.querySelectorAll('#page-telegram tbody > tr')].find(r => r.querySelector('td b')?.textContent === s); return tr ? { text: tr.children[0].innerText.replace(/\s+/g, ' ').trim(), tips: [...tr.children[0].querySelectorAll('[title]')].map(x => x.title) } : null; }, sym);
const widths = page => page.evaluate(() => { const t = document.querySelector('#page-telegram table'), c = t.parentElement; const w0 = t.style.width; t.style.width = 'max-content'; const natural = Math.round(t.getBoundingClientRect().width); t.style.width = 'min-content'; const minw = Math.round(t.getBoundingClientRect().width); t.style.width = w0; return { table: Math.round(t.getBoundingClientRect().width), natural, minw, box: c.clientWidth, scroll: c.scrollWidth, doc: document.documentElement.scrollWidth, vw: innerWidth }; });
const eq = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const scrollW = page => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: window.innerWidth }));

// ======================= STEP 303 part B: the floating Scan window =======================
SCAN.jr_live_scan = Array.from({ length: 30 }, (_, i) => scanRow('TK' + String.fromCharCode(65 + (i % 26)) + (i > 25 ? '2' : ''), { chg: 30 - i }));
const rect = (page, sel = '#jr-eod') => page.evaluate(s => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight }; }, sel);
const hdrBottom = page => page.evaluate(() => Math.round(document.querySelector('.header').getBoundingClientRect().bottom));
const near = (a, b, e = 3) => Math.abs(a - b) <= e;
async function run(bt, bname, opts, label) {
  const tag = `${bname} ${label}`, phone = opts.viewport.width < 600;
  const t = await open301(bt, opts); const { page } = t;
  const open = async (tab = 'small', mode = 'live') => { await page.evaluate(([a, b]) => jrEodScan(a, b), [tab, mode]); await settle(page, 3); };
  await page.evaluate(() => goPage('journal', null)).catch(() => {}); await page.waitForTimeout(200);
  await open();
  const m0 = await page.evaluate(() => { const el = document.getElementById('jr-eod'), cs = getComputedStyle(el), r = el.getBoundingClientRect(); return { bg: cs.backgroundColor, pos: cs.position, z: cs.zIndex, full: r.width >= innerWidth - 2 && r.height >= innerHeight - 2 }; });
  const hb = await hdrBottom(page); let R = await rect(page);
  if (!phone) {
    ok(m0.bg === 'rgba(0, 0, 0, 0)' && !m0.full && m0.pos === 'fixed', `${tag}: opens as a floating window — no dark backdrop (${m0.bg}), ${R.w}×${R.h} of ${R.vw}×${R.vh}`);
    ok(R.t >= hb && R.l >= 0 && R.r <= R.vw && R.b <= R.vh, `${tag}: it sits below the top menu (top ${R.t} ≥ menu bottom ${hb}) and on screen`);
    const outside = await page.evaluate(() => { const el = document.elementFromPoint(4, innerHeight - 4); return !!el && !el.closest('#jr-eod'); });
    await page.mouse.click(4, R.vh - 40); await page.waitForTimeout(150);
    ok(outside && await page.evaluate(() => !!document.getElementById('jr-eod')), `${tag}: the app is under the pointer outside the window, and a click there does NOT close it`);
    // ---- drag
    const bar = await rect(page, '#jr-eod [data-eod-drag]'); const gap = await page.evaluate(() => { const b = document.querySelector('#jr-eod [data-eod-drag]'), last = [...b.querySelectorAll(':scope > button:not(.pop-btn):not(.ex-open-btn):not(.ac-all-btn)')].pop(), pop = b.querySelector('.ac-all-btn') || b.querySelector('.ex-open-btn') || b.querySelector('.pop-btn'); return Math.round((last.getBoundingClientRect().right + pop.getBoundingClientRect().left) / 2); });   // the empty stretch between the last tab and Pop out (a tab button does not drag)
    const gx = gap, gy = bar.t + Math.round(bar.h / 2);
    await page.mouse.move(gx, gy); await page.mouse.down(); const dx = Math.min(100, R.l); await page.mouse.move(gx - dx, gy + 30, { steps: 6 }); await page.mouse.up();   // the window is wider now, so it may start less than 100 px from the left edge
    const R1 = await rect(page); ok(near(R1.l, R.l - dx) && near(R1.t, R.t + 30) && R1.w === R.w, `${tag}: dragging the top bar moves the window (${R.l},${R.t} → ${R1.l},${R1.t})`);
    let g = await rect(page, '#jr-eod [data-eod-drag]'); await page.mouse.move(g.l + g.w * 0.62, g.t + g.h / 2); await page.mouse.down(); await page.mouse.move(R.vw + 2000, R.vh + 2000, { steps: 4 }); await page.mouse.up();
    const R2 = await rect(page); ok(R2.r <= R2.vw && R2.b <= R2.vh && R2.l >= 0, `${tag}: dragged far past the bottom-right it stays on screen (${R2.l},${R2.t}–${R2.r},${R2.b} of ${R2.vw}×${R2.vh})`);
    g = await rect(page, '#jr-eod [data-eod-drag]'); await page.mouse.move(g.l + g.w * 0.62, g.t + g.h / 2); await page.mouse.down(); await page.mouse.move(-3000, -3000, { steps: 4 }); await page.mouse.up();
    const R3 = await rect(page); ok(R3.l >= 0 && R3.t >= hb && R3.r <= R3.vw, `${tag}: dragged far past the top-left it stays on screen and under the menu (${R3.l},${R3.t}; menu ${hb})`);
    // ---- resize
    const rs = await rect(page, '#jr-eod .eod-rs'); await page.mouse.move(rs.l + 9, rs.t + 9); await page.mouse.down(); await page.mouse.move(rs.l + 9 - 3000, rs.t + 9 - 3000, { steps: 4 }); await page.mouse.up();
    const Rm = await rect(page); ok(Rm.w >= 400 && Rm.w <= 470 && Rm.h >= 270 && Rm.h <= 320, `${tag}: resizing down stops at a minimum (${Rm.w}×${Rm.h})`);
    const rs2 = await rect(page, '#jr-eod .eod-rs'); await page.mouse.move(rs2.l + 9, rs2.t + 9); await page.mouse.down(); await page.mouse.move(rs2.l + 9 + 300, rs2.t + 9 + 200, { steps: 6 }); await page.mouse.up();
    const Rg = await rect(page); ok(near(Rg.w, Rm.w + 300, 4) && near(Rg.h, Rm.h + 200, 4) && Rg.l === Rm.l && Rg.t === Rm.t, `${tag}: dragging the bottom-right corner resizes (${Rm.w}×${Rm.h} → ${Rg.w}×${Rg.h})`);
    const sc = await page.evaluate(() => { const s = document.querySelector('#jr-eod .eod-scroll'); return { sh: s.scrollHeight, ch: s.clientHeight, ov: getComputedStyle(s).overflowY }; });
    ok(sc.sh > sc.ch && sc.ov === 'auto', `${tag}: the table scrolls inside the window (${sc.sh} in ${sc.ch})`);
  } else {
    ok(R.l === 0 && R.r === R.vw && R.t >= hb && R.b === R.vh && R.w === R.vw, `${tag}: phone: the window is a full-width panel under the menu (${R.l}–${R.r}, top ${R.t})`);
    ok(await page.evaluate(() => !document.querySelector('#jr-eod .eod-rs') && getComputedStyle(document.querySelector('#jr-eod [data-eod-drag]')).cursor !== 'move'), `${tag}: phone: no drag handle, no resize corner`);
  }
  // ---- scroll then shrink and restore
  await page.evaluate(() => { document.querySelector('#jr-eod .eod-scroll').scrollTop = 140; }); await page.waitForTimeout(100);
  await page.evaluate(() => jrEodScan('large', null)); await settle(page, 2); await page.evaluate(() => jrEodScan('small', null)); await settle(page, 2);
  await page.evaluate(() => { document.querySelector('#jr-eod .eod-scroll').scrollTop = 140; });
  const before = { r: await rect(page), tab: await page.evaluate(() => JR.eod.tab), rows: await page.evaluate(() => document.querySelectorAll('#jr-eod-tbl tr').length), sc: await page.evaluate(() => document.querySelector('#jr-eod .eod-scroll').scrollTop) };
  await page.evaluate(() => document.querySelector('#jr-eod button[onclick="jrEodMin(true)"]').click()); await page.waitForTimeout(250);
  if (process.env.DBG) console.log('DBG after min', await page.evaluate(() => JR.eod.scrollTop));
  const mn = await rect(page), mtxt = await page.evaluate(() => document.getElementById('jr-eod').textContent.trim());
  ok(/^🔎 Scan · Small stocks · 30$/.test(mtxt) && mn.h < 70 && near(mn.b, mn.vh - 10, 3) && (phone ? (mn.l <= 10 && mn.r >= mn.vw - 10) : (near(mn.r, mn.vw - 12, 3) && mn.w < 400)), `${tag}: "–" shrinks it to a bar at the bottom ${phone ? '(full width)' : 'right'}: "${mtxt}" ${mn.w}×${mn.h}`);
  await page.evaluate(() => goPage('watchlist', null)); await page.waitForTimeout(200);
  ok(await page.evaluate(() => document.getElementById('page-watchlist').classList.contains('active') && !!document.getElementById('jr-eod')), `${tag}: switching to the Watchlist works and the bar stays`);
  await page.evaluate(() => goPage('journal', null)); await page.waitForTimeout(200);
  await page.click('#jr-eod button'); await page.waitForTimeout(300);
  if (process.env.DBG) console.log('DBG after restore', await page.evaluate(() => ({ e: JR.eod.scrollTop, st: document.querySelector('#jr-eod .eod-scroll').scrollTop, sh: document.querySelector('#jr-eod .eod-scroll').scrollHeight, ch: document.querySelector('#jr-eod .eod-scroll').clientHeight })));
  const after = { r: await rect(page), tab: await page.evaluate(() => JR.eod.tab), rows: await page.evaluate(() => document.querySelectorAll('#jr-eod-tbl tr').length), sc: await page.evaluate(() => document.querySelector('#jr-eod .eod-scroll').scrollTop) };
  ok(after.tab === before.tab && after.rows === before.rows && JSON.stringify(after.r) === JSON.stringify(before.r) && near(after.sc, before.sc, 2) && before.sc > 50, `${tag}: a click on the bar restores the same window (tab ${after.tab}, ${after.rows} rows, scroll ${before.sc} → ${after.sc}, same size and place)`);
  // ---- switching pages with it open
  await page.evaluate(() => { delete document.getElementById('jr-eod').dataset.auto; });   // as if opened with the 🔎 Scan button (one that opened by itself closes on a phone, see journal-auto-scan)
  await page.evaluate(() => goPage('telegram', null)); await settle(page, 1);
  ok(await page.evaluate(() => document.getElementById('page-telegram').classList.contains('active') && !!document.getElementById('jr-eod') && document.getElementById('jr-eod').getBoundingClientRect().width > 100), `${tag}: with the window open, switching to Telegram News works and the window stays`);
  await page.evaluate(() => goPage('journal', null)); await page.waitForTimeout(200);
  // ---- chart on top
  await page.evaluate(() => { document.querySelector('#jr-eod-tbl button[onclick^="jcOpenFull"]').click(); }); await settle(page, 3);
  const ch = await page.evaluate(() => { const c = document.getElementById('jc-full'), w = document.getElementById('jr-eod'); if (!c || !w) return null; const r = w.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { cz: +getComputedStyle(c).zIndex, wz: +getComputedStyle(w).zIndex, onTop: !!top && !!top.closest('#jc-full') }; });
  ok(ch && ch.cz > ch.wz && ch.onTop, `${tag}: 📈 Chart opens above the window (chart z ${ch && ch.cz} > window z ${ch && ch.wz}; the chart is what is under the window's centre)`);
  await page.evaluate(() => jcCloseFull()); await page.waitForTimeout(300);
  const back = await rect(page); ok(back && JSON.stringify(back) === JSON.stringify(after.r) && near(await page.evaluate(() => document.querySelector('#jr-eod .eod-scroll').scrollTop), before.sc, 2), `${tag}: closing the chart returns to the same window`);
  // ---- front
  await page.evaluate(() => { document.getElementById('jr-eod').style.zIndex = 9260; }); const bx = await rect(page); await page.mouse.click(bx.l + 40, bx.t + 14); await page.waitForTimeout(100);
  ok(await page.evaluate(() => +getComputedStyle(document.getElementById('jr-eod')).zIndex) > 9260, `${tag}: a click on the window brings it to the front`);
  // ---- remembered across a reload
  if (!phone) { const bar = await rect(page, '#jr-eod [data-eod-drag]'); await page.mouse.move(bar.l + bar.w * 0.62, bar.t + bar.h / 2); await page.mouse.down(); await page.mouse.move(bar.l + bar.w * 0.62 - 60, bar.t + bar.h / 2 + 30, { steps: 4 }); await page.mouse.up(); }
  await page.evaluate(() => jrEodScan('large', null)); await settle(page, 2);
  const saved = await rect(page); await page.evaluate(() => document.querySelector('#jr-eod button[onclick="jrEodMin(true)"]').click()); await page.waitForTimeout(200);
  const ls = await page.evaluate(() => ({ ...JSON.parse(localStorage.getItem('jr_eod_win')), min: sessionStorage.getItem('jr_eod_min') === '1' })); ok(ls && ls.min === true && ls.tab === 'large' && (phone || (ls.w > 0 && ls.x >= 0)), `${tag}: position, size and tab are saved, the shrunk state for this session (${JSON.stringify(ls)})`);
  await page.reload(); await page.waitForFunction(() => typeof jrEodScan === 'function');
  await page.evaluate(() => { document.getElementById('spa-gate')?.remove(); SPA.me = { role: 'admin', username: 'tester', first_name: 'Test', features: { all: true } }; spaApply(); goPage('journal', null); }); await page.waitForTimeout(300);
  await settle(page, 3);   // Journal opens the window by itself
  const re = await page.evaluate(() => ({ txt: document.getElementById('jr-eod').textContent.trim(), tab: JR.eod.tab }));
  ok(/^🔎 Scan · Large caps/.test(re.txt) && re.tab === 'large', `${tag}: after a reload it opens shrunk, on the same tab ("${re.txt}")`);
  await page.click('#jr-eod button'); await page.waitForTimeout(300); const rr = await rect(page);
  ok(phone ? rr.w === rr.vw : (near(rr.l, saved.l, 2) && near(rr.t, saved.t, 2) && near(rr.w, saved.w, 2) && near(rr.h, saved.h, 2)), `${tag}: after a reload the window comes back at the same place and size (${rr.l},${rr.t} ${rr.w}×${rr.h} vs ${saved.l},${saved.t} ${saved.w}×${saved.h})`);
  // ---- ✕ and Esc
  const had = await page.evaluate(() => Object.keys(JR.eod.data).length);
  await page.evaluate(() => document.querySelector('#jr-eod button[onclick="jrEodClose()"]').click()); await page.waitForTimeout(150);
  ok(await page.evaluate(() => !document.getElementById('jr-eod')), `${tag}: ✕ closes it`);
  await page.evaluate(() => jrEodScan('small', 'live')); await settle(page, 2);
  ok(await page.evaluate(n => !!JR.eod.data.live && Object.keys(JR.eod.data).length >= 1, had), `${tag}: the scans are kept after closing`);
  await page.evaluate(() => { const i = document.createElement('input'); i.id = 'tst-out'; document.body.appendChild(i); i.focus(); }); await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  ok(await page.evaluate(() => !!document.getElementById('jr-eod')), `${tag}: Esc does nothing while the focus is outside the window`);
  await page.evaluate(() => { document.getElementById('tst-out').remove(); document.querySelector('#jr-eod button[onclick="jrEodMin(true)"]').focus(); }); await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  ok(await page.evaluate(() => !document.getElementById('jr-eod')), `${tag}: Esc closes it when the focus is inside the window`);
  // ---- page width
  await page.evaluate(() => jrEodScan('small', 'live')); await settle(page, 2); const w1 = await scrollW(page); await page.evaluate(() => jrEodMin(true)); const w2 = await scrollW(page);
  ok(w1.doc === w1.vw && w2.doc === w2.vw, `${tag}: the page width is unchanged with the window open (${w1.doc}) and shrunk (${w2.doc})`);
  const e = t.errs(); ok(e.length === 0, `${tag}: no console errors${e.length ? ' → ' + e[0].slice(0, 140) : ''}`);
  await t.browser.close();
}
for (const [bt, bname] of [[chromium, 'chromium'], [webkit, 'webkit']].filter(x => !process.env.ONLY || x[1] === process.env.ONLY)) {
  await run(bt, bname, { viewport: { width: 1400, height: 900 } }, '1400x900');
  await run(bt, bname, { viewport: { width: 375, height: 667 }, hasTouch: true, deviceScaleFactor: 2 }, 'iPhone 375x667');
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
