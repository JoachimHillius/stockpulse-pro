// MAG 7+ tab of the Scan window: the "Open / Close score" column (STEP 317 / 319 / 320): three badges (TODAY, OPEN spike, CLOSE spike) and an ⓘ button with the details and yesterday's numbers.
// Mocked data only (made-up numbers); the clock is fixed; every outside request is answered locally.
import { chromium, webkit, devices, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE, 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const results = []; let fails = 0; const ok = (c, m) => { results.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.error('FAIL ' + m); } };
const NOW = '2026-12-09T17:00:00Z';   // Wed 12:00 ET
const mk = (symbol, chg, score) => ({ symbol, close: 100, chg, rv: 1.1, level: 1, step: 1.5, score, vol: 1e6, dollars: 1e8, odds: 40, d: '2026-12-08' });
const MAG_SERVER = [mk('NVDA', 0.4, 9), mk('TSLA', 3.5, 7), mk('META', -0.3, 6), mk('MSFT', 1.2, 5), mk('AAPL', 1.0, 4), mk('GOOGL', 0.2, 3), mk('AMD', -1, 2)];
// made-up rows from mag_scores_v2 (ONE call per refresh): TODAY, OPEN spike, CLOSE spike and yesterday's real numbers
const full = (symbol, o) => ({ symbol, today_pct: 50, today_n: 30, today_level: 'stock', today_words: 'yesterday ↑ · closed in the top third · after-hours up · gap up +1.4% · group strong', today_avg_up_usd: 3.1, today_avg_dn_usd: -2.2,
  open_pct: 64, open_n: 21, open_level: 'stock', open_words: 'gap up +1.4% · prev day ↑ · group strong', open_avg_peak_usd: 2.4, open_avg_dip_usd: 1.1, open_slot: '9:45-10:00', open_minute: '9:47',
  close_pct: 72, close_n: 28, close_level: 'stock-coarse', close_words: 'middle of range · day ↑ · group flat', close_avg_peak_usd: 3.1, close_avg_dip_usd: 1.4, close_minute: '15:56',
  stats_at: '2026-12-09T01:30:00Z', sector: 'Technology', sector_pct: 0.8,
  yday_date: '2026-12-08', yday_chg_usd: -4.5, yday_chg_pct: -1.2, yday_open_peak_usd: 2.1, yday_open_peak_time: '9:47', yday_open_close_usd: 0.9, yday_close_peak_usd: 7.9, yday_close_peak_time: '15:56', yday_close_close_usd: 2.27, ...o });
const OM = { omen_note: 'ok', omen_date: '2026-12-08', omen_calls_usd: 3200000, omen_puts_usd: 850000, omen_label: 'calls' };
const SCORES = [full('NVDA', OM), full('TSLA', { omen_note: 'stale', omen_date: '2026-12-02', today_pct: 35, today_n: 28, open_pct: 35, open_n: 28, close_pct: 70, close_n: 30 }), full('META', { omen_note: 'none', today_pct: 50, open_pct: 50, close_pct: null, close_n: null, close_level: null, close_words: null, close_avg_peak_usd: null }),
  full('MSFT', { today_pct: 80, today_n: 9, open_pct: 80, open_n: 9 }), full('AAPL', { today_pct: 60, today_n: 15, open_pct: 40, open_n: 15, close_pct: 25, close_n: 20 }),
  full('GOOGL', { today_pct: null, today_n: null, today_level: null, today_words: null, open_pct: null, open_n: null, open_level: null, open_slot: null, open_words: null, open_avg_peak_usd: null, close_pct: null, close_n: null, close_level: null, close_words: null, close_avg_peak_usd: null })];   // AMD: no row at all

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [];
  await page.addInitScript(() => { try { localStorage.setItem('jr_eod_info', '1'); } catch (_) { /* phone: show the info */ } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  let scoreCalls = 0; const asked = [];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (m === 'POST' && p.includes('/rpc/')) {
      const name = p.split('/').pop(), body = JSON.parse(route.request().postData() || '{}');
      if (name === 'mag_scores_v2') { scoreCalls++; asked.push(JSON.stringify(body)); return route.fulfill({ json: SCORES }); }
      if (name === 'jr_big_live_scan' || name === 'jr_eod_scan') return route.fulfill({ json: MAG_SERVER });
      return route.fulfill({ json: [] });
    }
    if (m !== 'GET') return route.abort();
    return route.fulfill({ json: [] });
  });
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(APP); await page.waitForFunction(() => typeof jrInit === 'function' && typeof getSupabaseAsync === 'function' && typeof jrEodScan === 'function', null, { timeout: 30000 });
  await page.clock.resume();
  await page.evaluate(async () => { document.getElementById('spa-gate')?.remove(); document.querySelectorAll('.page').forEach(p => p.classList.remove('active')); const pg = document.getElementById('page-journal'); pg.classList.add('active'); pg.style.display = 'block'; JR.tab = 'today'; JR.d = '2026-12-09'; await jrInit(); });
  await page.evaluate(async () => { await jrEodScan('mag', 'live'); });
  await page.waitForSelector('#jr-eod-tbl td[data-os="NVDA"] .os-badge');
  // contrast helper (WCAG): text colour vs the colour really behind it, with every ancestor's opacity counted
  const CONTRAST = `(() => {
    const parse = c => { const m = c.match(/rgba?\\(([^)]+)\\)/); const v = m[1].split(',').map(Number); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
    const lin = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    const lum = c => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
    const bgOf = el => { const stack = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) stack.push(c); if (c.a >= 1) break; } let acc = stack.length && stack[stack.length - 1].a >= 1 ? stack.pop() : { r: 16, g: 65, b: 94, a: 1 }; while (stack.length) acc = over(stack.pop(), acc); return acc; };
    const opacityOf = el => { let o = 1; for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    return root => { const out = []; const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = walker.nextNode(); n; n = walker.nextNode()) { if (!n.textContent.trim()) continue; const el = n.parentElement, st = getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden') continue; out.push({ t: n.textContent.trim().slice(0, 24), ratio: ratio(over(parse(st.color), bgOf(el)), bgOf(el)), opacity: opacityOf(el), size: parseFloat(st.fontSize) }); } return out; };
  })()`;
  const cell = sym => page.evaluate(sym => { const td = document.querySelector(`#jr-eod-tbl td[data-os="${sym}"]`); if (!td) return null; const th = [...document.querySelectorAll('#jr-eod-tbl th')].map(t => t.textContent.trim());
    return { text: td.innerText.replace(/\s+/g, ' ').trim(), tones: [...td.querySelectorAll('.os-badge')].map(b => b.dataset.tone), slot: td.querySelector('.os-slot')?.textContent || '', na: td.querySelectorAll('.os-na').length, heads: th, btn: !!td.querySelector('button.os-i') }; }, sym);
  const nv = await cell('NVDA');
  ok(nv.heads.includes('Today / Open / Close') && !nv.heads.includes('High call flow') && nv.heads[nv.heads.indexOf('Today / Open / Close') - 1] === 'Best time', `${tag}: the column is named Today / Open / Close, next to Best time`);
  ok(/^TODAY 50% OPEN spike 64% \+\$2\.40 9:45–10:00 CLOSE spike 72% \+\$3\.10 ⓘ$/.test(nv.text) && nv.tones.join() === 'neutral,green,green' && nv.slot === '9:45–10:00' && nv.btn && !/[↑↓]/.test(nv.text), `${tag}: one line, three badges, no arrows (${nv.text} / ${nv.tones})`);
  const ts = await cell('TSLA'), mt = await cell('META'), ms = await cell('MSFT'), aa = await cell('AAPL'), gg = await cell('GOOGL'), amd = await cell('AMD');
  ok(ts.tones.join() === 'red,red,green', `${tag}: TODAY 35% / 28 days is red, OPEN 35% red, CLOSE 70% green (${ts.tones})`);
  ok(mt.tones.join() === 'neutral,neutral' && mt.na === 1 && /CLOSE spike —/.test(mt.text), `${tag}: 50% is neutral (no edge); a missing CLOSE shows — (${mt.text})`);
  ok(ms.tones.join() === 'neutral,neutral,green', `${tag}: 80% on only 9 days stays neutral`);
  ok(aa.tones.join() === 'green,red,red', `${tag}: exactly 60% / 15 days is green, 40% / 15 days is red, 25% / 20 days is red (${aa.tones})`);
  ok(gg.na === 3 && /TODAY — OPEN spike — CLOSE spike —/.test(gg.text) && gg.btn, `${tag}: a stock with no scores shows — three times and still has the ⓘ`);
  ok(amd.na === 3 && amd.tones.length === 0 && amd.btn, `${tag}: a stock the server did not return shows — and the ⓘ`);
  ok(asked.length >= 1 && asked.every(x => x === '{}'), `${tag}: ONE call per refresh, no time passed in (${asked.length} call(s))`);
  // font size not below the PRICE cell
  const sizes = await page.evaluate(() => { const tr = document.querySelector('#jr-eod-tbl td[data-os="NVDA"]').parentElement; const pr = tr.cells[3], sc = tr.querySelector('td[data-os]'); return [parseFloat(getComputedStyle(pr).fontSize), parseFloat(getComputedStyle(sc).fontSize), [...sc.querySelectorAll('*')].map(e => parseFloat(getComputedStyle(e).fontSize))]; });
  ok(sizes[1] >= sizes[0] && sizes[2].every(x => x >= sizes[0]), `${tag}: the cell font (${sizes[1]}px, parts ${[...new Set(sizes[2])]}) is not smaller than the price cell (${sizes[0]}px)`);
  const cellC = await page.evaluate(`(${CONTRAST})(document.querySelector('#jr-eod-tbl td[data-os="NVDA"]'))`);
  const minCell = Math.min(...cellC.map(x => x.ratio));
  ok(cellC.length >= 8 && minCell >= 7 && cellC.every(x => x.opacity === 1), `${tag}: cell text contrast ≥ 7:1, opacity 1 (lowest ${minCell.toFixed(2)}:1, ${cellC.length} texts)`);
  const badgeC = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl td[data-os] .os-badge')].map(b => b.dataset.tone));
  ok(new Set(badgeC).size === 3, `${tag}: all three badge tones are on screen (${[...new Set(badgeC)]})`);
  // hover box
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="NVDA"] .os-i').dispatchEvent(new MouseEvent('mouseenter')));
  const hov = await page.evaluate(() => document.getElementById('os-hov')?.innerText || null);
  ok(hov && /TODAY closes up 50% · 30 days · no edge/.test(hov) && /OPEN spike 64% · avg peak \+\$2\.40 · 9:45–10:00 · 21 days/.test(hov) && /CLOSE spike 72% · avg peak \+\$3\.10 · 28 days/.test(hov) && /gap up/.test(hov), `${tag}: hover box shows one short line per window`);
  const hovC = await page.evaluate(`(${CONTRAST})(document.getElementById('os-hov'))`);
  const minHov = Math.min(...hovC.map(x => x.ratio));
  ok(hovC.length >= 3 && minHov >= 7 && hovC.every(x => x.opacity === 1 && x.size >= 12), `${tag}: hover box contrast ≥ 7:1, opacity 1, text ≥ 12px (lowest ${minHov.toFixed(2)}:1)`);
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="NVDA"] .os-i').dispatchEvent(new MouseEvent('mouseleave')));
  ok(await page.evaluate(() => !document.getElementById('os-hov')), `${tag}: the hover box goes away`);
  // click → details window
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="NVDA"] .os-i').click());
  await page.waitForSelector('#os-pop');
  const pop = await page.evaluate(() => ({ text: document.getElementById('os-pop').innerText, wins: [...document.querySelectorAll('#os-pop .os-block')].map(b => b.dataset.win) }));
  ok(pop.wins.join() === 'today,open,close' && /TODAY — closes above yesterday's close/.test(pop.text) && /OPEN — spike up 9:30–10:30/.test(pop.text) && /CLOSE — spike up 3:45–4:00/.test(pop.text), `${tag}: the window has TODAY, OPEN and CLOSE`);
  ok(/Score\s*64%/.test(pop.text) && /Days\s*21/.test(pop.text) && /Level used\s*this stock\b/.test(pop.text) && /Situation\s*gap up \+1\.4% · prev day ↑ · group strong/.test(pop.text) && /Avg peak\s*\+\$2\.40 above the 9:30 price/.test(pop.text) && /Avg dip\s*\$1\.10 below it/.test(pop.text) && /Best slot\s*9:45–10:00/.test(pop.text) && /Peak minute\s*9:47/.test(pop.text) && /Stats built\s*12\/8, 8:30 PM ET/.test(pop.text), `${tag}: OPEN details: score, days, level, situation, avg peak, dip, best slot, peak minute, stats date`);
  ok(/Score\s*72%/.test(pop.text) && /Level used\s*this stock \(looser setup\)/.test(pop.text) && /Avg peak\s*\+\$3\.10 above the 3:45 price/.test(pop.text) && /Peak minute\s*15:56/.test(pop.text) && /so far/.test(pop.text), `${tag}: CLOSE details, marked "so far" before 3:45`);
  ok(/Score\s*50% — no edge/.test(pop.text) && /Average\s*up \+\$3\.10 \/ down −\$2\.20 vs yesterday's close/.test(pop.text) && /yesterday ↑ · closed in the top third · after-hours up/.test(pop.text), `${tag}: TODAY details: score, average up / down, the state words`);
  ok(/Yesterday \(12\/8\)/.test(pop.text) && /closed −\$4\.50 \(−1\.20%\) vs the day before/.test(pop.text) && /peak \+\$2\.10 at 9:47 · 10:30 close \+\$0\.90/.test(pop.text) && /peak \+\$7\.90 at 15:56 · 4:00 close \+\$2\.27/.test(pop.text), `${tag}: the Yesterday block shows the real numbers`);
  ok(/Past behaviour, not advice\./.test(pop.text) && /Green 60%\+ \/ red 40%− with 15\+ days, else no edge\./.test(pop.text) && /Technology sector right now: \+0\.8%/.test(pop.text), `${tag}: the rule line and the sector line are in the window`);
  const popC = await page.evaluate(`(${CONTRAST})(document.getElementById('os-pop').firstElementChild)`);
  const minPop = Math.min(...popC.map(x => x.ratio));
  ok(popC.length >= 40 && minPop >= 7 && popC.every(x => x.opacity === 1 && x.size >= 12), `${tag}: window contrast ≥ 7:1, opacity 1, text ≥ 12px (lowest ${minPop.toFixed(2)}:1, ${popC.length} texts)`);
  console.log(`CONTRAST ${tag}: cell ${minCell.toFixed(2)}:1, hover ${minHov.toFixed(2)}:1, window ${minPop.toFixed(2)}:1`);
  await page.locator('#os-pop .os-x').click();
  ok(await page.evaluate(() => !document.getElementById('os-pop')), `${tag}: ✕ closes the window`);
  ok(/Omen flow\s*\(upload 12\/8\): calls \$3\.2M · puts \$850K → calls-heavy/.test(pop.text), `${tag}: Omen line in the TODAY block (upload date, calls, puts, label)`);
  ok(/^TODAY 50% OPEN spike 64%/.test(nv.text) && !/Omen/i.test(nv.text), `${tag}: the cell itself has no Omen text`);
  const popOf = async sym => { await page.evaluate(x => document.querySelector(`#jr-eod-tbl td[data-os="${x}"] .os-i`).click(), sym); const t = await page.evaluate(() => document.getElementById('os-pop').innerText); await page.keyboard.press('Escape'); return t; };
  ok(/older than 3 trading days — not used/.test(await popOf('TSLA')), `${tag}: a stale upload is said to be ignored`);
  ok(/Omen flow\s*no Omen upload/.test(await popOf('META')), `${tag}: no upload says so`);
  ok(!/Omen/.test(await popOf('MSFT')), `${tag}: no Omen line when the server sends none (non-admin)`);
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="AMD"] .os-i').click());
  ok(await page.evaluate(() => /No score yet/.test(document.getElementById('os-pop')?.innerText || '') && /No full session found/.test(document.getElementById('os-pop')?.innerText || '')), `${tag}: a stock without scores opens a window that says so`);
  await page.keyboard.press('Escape');
  ok(await page.evaluate(() => !document.getElementById('os-pop')), `${tag}: Esc closes it too`);
  const rows = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].slice(1).map(r => [...r.cells].reduce((n, c) => n + c.colSpan, 0)));
  ok(rows.length >= 7 && new Set(rows).size === 1, `${tag}: every row has the same number of cells (${[...new Set(rows)]})`);
  const before = scoreCalls;
  await page.locator('button', { hasText: '↻ Rescan' }).click(); await page.waitForTimeout(800);
  ok(scoreCalls >= before + 1, `${tag}: Rescan reloads the scores (${before} → ${scoreCalls})`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
