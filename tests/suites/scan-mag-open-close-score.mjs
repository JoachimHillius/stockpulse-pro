// MAG 7+ tab of the Scan window: the "Open / Close score" column (STEP 317 / 319): two short badges (OPEN, CLOSE) and an ⓘ button with the details.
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
// made-up score rows. The page asks twice: with a time inside the open window (10:00 ET = 15:00Z in December) and one inside the close window (15:40 ET).
const row = (symbol, o) => ({ symbol, window: 'open', up_pct: 50, n_days: 30, level_used: 'stock', best_slot: '9:45-10:00', avg_up_usd: 3.8, avg_dn_usd: -2.1, state_words: 'gap up +1.4% · prev day ↑ · group strong', sector: 'Technology', sector_pct: 0.8, stats_at: '2026-12-09T01:30:00Z', ...o });
const OPEN_ROWS = [row('NVDA', { up_pct: 62, n_days: 21 }), row('TSLA', { up_pct: 35, n_days: 28 }), row('META', { up_pct: 50 }), row('MSFT', { up_pct: 80, n_days: 9, level_used: 'stock-coarse' }),
  row('AAPL', { up_pct: 60, n_days: 15, level_used: 'all MAG 7+' }), row('GOOGL', { up_pct: 40, n_days: 15 })];   // AMD has none
const close = (symbol, o) => row(symbol, { window: 'close', best_slot: null, state_words: 'middle of range · day ↑ · last hr ↑ · group flat', ...o });
const CLOSE_ROWS = [close('NVDA', { up_pct: 41, n_days: 28 }), close('TSLA', { up_pct: 70, n_days: 30 }), close('AAPL', { up_pct: 25, n_days: 20 }), close('MSFT', { up_pct: 55, n_days: 18 })];   // META, GOOGL, AMD: none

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
      if (name === 'mag_open_close_score') { scoreCalls++; asked.push(body.p_now); return route.fulfill({ json: new Date(body.p_now).getUTCHours() < 18 ? OPEN_ROWS : CLOSE_ROWS }); }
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
  ok(nv.heads.includes('Open / Close score') && !nv.heads.includes('High call flow') && nv.heads[nv.heads.indexOf('Open / Close score') - 1] === 'Best time', `${tag}: the column is named Open / Close score, next to Best time`);
  ok(/^OPEN 62% ↑ 9:45–10:00 CLOSE 41% ↓ ⓘ$/.test(nv.text) && nv.tones.join() === 'green,neutral' && nv.slot === '9:45–10:00' && nv.btn, `${tag}: one line, two badges and the best window only for OPEN (${nv.text} / ${nv.tones})`);
  const ts = await cell('TSLA'), mt = await cell('META'), ms = await cell('MSFT'), aa = await cell('AAPL'), gg = await cell('GOOGL'), amd = await cell('AMD');
  ok(ts.tones.join() === 'red,green' && /OPEN 35% ↓ 9:45–10:00 CLOSE 70% ↑/.test(ts.text), `${tag}: TSLA red open (35% ↓) and green close (${ts.text})`);
  ok(mt.tones.join() === 'neutral' && mt.na === 1 && /CLOSE —/.test(mt.text), `${tag}: 50% is neutral (no edge); a missing close shows — (${mt.text})`);
  ok(ms.tones.join() === 'neutral,neutral', `${tag}: 80% on only 9 days stays neutral`);
  ok(aa.tones.join() === 'green,red' && gg.tones.join() === 'red', `${tag}: exactly 60% / 15 days is green, 40% / 15 days is red, 25% / 20 days is red`);
  ok(amd.na === 2 && amd.tones.length === 0 && /OPEN — CLOSE —/.test(amd.text) && amd.btn, `${tag}: a stock without scores shows — twice and still has the ⓘ`);
  ok(asked.length >= 2 && new Set(asked.map(t => new Date(t).getUTCHours())).size === 2, `${tag}: the score is asked twice, once inside each window (${asked.slice(0, 2)})`);
  // font size not below the PRICE cell
  const sizes = await page.evaluate(() => { const tr = document.querySelector('#jr-eod-tbl td[data-os="NVDA"]').parentElement; const pr = tr.cells[3], sc = tr.querySelector('td[data-os]'); return [parseFloat(getComputedStyle(pr).fontSize), parseFloat(getComputedStyle(sc).fontSize), [...sc.querySelectorAll('*')].map(e => parseFloat(getComputedStyle(e).fontSize))]; });
  ok(sizes[1] >= sizes[0] && sizes[2].every(x => x >= sizes[0]), `${tag}: the cell font (${sizes[1]}px, parts ${[...new Set(sizes[2])]}) is not smaller than the price cell (${sizes[0]}px)`);
  // contrast in the cell
  const cellC = await page.evaluate(`(${CONTRAST})(document.querySelector('#jr-eod-tbl td[data-os="NVDA"]'))`);
  const minCell = Math.min(...cellC.map(x => x.ratio));
  ok(cellC.length >= 6 && minCell >= 7 && cellC.every(x => x.opacity === 1), `${tag}: cell text contrast ≥ 7:1, opacity 1 (lowest ${minCell.toFixed(2)}:1, ${cellC.length} texts)`);
  const badgeC = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl td[data-os] .os-badge')].map(b => b.dataset.tone));
  ok(new Set(badgeC).size === 3, `${tag}: all three badge tones are on screen (${[...new Set(badgeC)]})`);
  // hover box
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="NVDA"] .os-i').dispatchEvent(new MouseEvent('mouseenter')));
  const hov = await page.evaluate(() => document.getElementById('os-hov')?.innerText || null);
  ok(hov && /OPEN 62% ↑ · 9:45–10:00 · 21 days/.test(hov) && /CLOSE 41% ↓ · 28 days/.test(hov) && /gap up/.test(hov), `${tag}: hover box shows the short details`);
  const hovC = await page.evaluate(`(${CONTRAST})(document.getElementById('os-hov'))`);
  const minHov = Math.min(...hovC.map(x => x.ratio));
  ok(hovC.length >= 3 && minHov >= 7 && hovC.every(x => x.opacity === 1 && x.size >= 12), `${tag}: hover box contrast ≥ 7:1, opacity 1, text ≥ 12px (lowest ${minHov.toFixed(2)}:1)`);
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="NVDA"] .os-i').dispatchEvent(new MouseEvent('mouseleave')));
  ok(await page.evaluate(() => !document.getElementById('os-hov')), `${tag}: the hover box goes away`);
  // click → details window
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="NVDA"] .os-i').click());
  await page.waitForSelector('#os-pop');
  const pop = await page.evaluate(() => ({ text: document.getElementById('os-pop').innerText, wins: [...document.querySelectorAll('#os-pop .os-block')].map(b => b.dataset.win) }));
  ok(pop.wins.join() === 'open,close' && /OPEN \(9:30–10:30\)/.test(pop.text) && /CLOSE \(3:45–4:00\)/.test(pop.text), `${tag}: the window has both OPEN and CLOSE`);
  ok(/62% of past days went up/.test(pop.text) && /Days\s*21/.test(pop.text) && /Level used\s*this stock\b/.test(pop.text) && /Situation\s*gap up \+1\.4% · prev day ↑ · group strong/.test(pop.text) && /up \+\$3\.80 \/ down −\$2\.10/.test(pop.text) && /Best window\s*9:45–10:00/.test(pop.text) && /Stats built\s*12\/8, 8:30 PM ET/.test(pop.text), `${tag}: OPEN details: score, days, level, situation, averages, best window, stats built`);
  ok(/41% of past days went up — no edge/.test(pop.text) && /Days\s*28/.test(pop.text) && /middle of range · day ↑ · last hr ↑ · group flat/.test(pop.text) && /Window\s*3:45–4:00/.test(pop.text) && /so far/.test(pop.text), `${tag}: CLOSE details, marked "so far" before 3:45`);
  ok(/Past behaviour, not advice\. Green 60%\+ \/ red 40%− with 15\+ days, else no edge\./.test(pop.text) && /Technology sector right now: \+0\.8%/.test(pop.text), `${tag}: the one-line rule and the sector line are in the window`);
  const popC = await page.evaluate(`(${CONTRAST})(document.getElementById('os-pop').firstElementChild)`);
  const minPop = Math.min(...popC.map(x => x.ratio));
  ok(popC.length >= 20 && minPop >= 7 && popC.every(x => x.opacity === 1 && x.size >= 12), `${tag}: window contrast ≥ 7:1, opacity 1, text ≥ 12px (lowest ${minPop.toFixed(2)}:1, ${popC.length} texts)`);
  console.log(`CONTRAST ${tag}: cell ${minCell.toFixed(2)}:1, hover ${minHov.toFixed(2)}:1, window ${minPop.toFixed(2)}:1`);
  await page.locator('#os-pop .os-x').click();
  ok(await page.evaluate(() => !document.getElementById('os-pop')), `${tag}: ✕ closes the window`);
  await page.evaluate(() => document.querySelector('#jr-eod-tbl td[data-os="AMD"] .os-i').click());
  ok(await page.evaluate(() => /No score yet/.test(document.getElementById('os-pop')?.innerText || '')), `${tag}: a stock without scores opens a window that says so`);
  await page.keyboard.press('Escape');
  ok(await page.evaluate(() => !document.getElementById('os-pop')), `${tag}: Esc closes it too`);
  const rows = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].slice(1).map(r => [...r.cells].reduce((n, c) => n + c.colSpan, 0)));
  ok(rows.length >= 7 && new Set(rows).size === 1, `${tag}: every row has the same number of cells (${[...new Set(rows)]})`);
  const before = scoreCalls;
  await page.locator('button', { hasText: '↻ Rescan' }).click(); await page.waitForTimeout(800);
  ok(scoreCalls >= before + 2, `${tag}: Rescan reloads both scores (${before} → ${scoreCalls})`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
