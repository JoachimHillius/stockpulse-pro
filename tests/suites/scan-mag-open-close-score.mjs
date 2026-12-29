// MAG 7+ tab of the Scan window: the "Open / Close score" column (STEP 317) in its green / red / grey states, in place of High call flow.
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
// made-up score rows: green (62%, 21 days), red (35%, 28 days), grey by value (50%), grey because too few days (80%, 9 days), the close window, no score
const row = (symbol, o) => ({ symbol, window: 'open', up_pct: 50, n_days: 30, level_used: 'stock', best_slot: '9:45-10:00', avg_up_usd: 3.8, avg_dn_usd: -2.1, state_words: 'gap up +1.4% · prev day ↑ · group strong', sector: 'Technology', sector_pct: 0.8, ...o });
const SCORES = [row('NVDA', { up_pct: 62, n_days: 21 }), row('TSLA', { up_pct: 35, n_days: 28, window: 'close', best_slot: null, state_words: 'near high · up on day' }), row('META', { up_pct: 50 }),
  row('MSFT', { up_pct: 80, n_days: 9, level_used: 'stock-coarse' }), row('AAPL', { up_pct: 60, n_days: 15, level_used: 'all MAG 7+' }), row('GOOGL', { up_pct: 40, n_days: 15 })];   // AMD has none

async function run(bt, bname, ctxOpts, lab) {
  const tag = `${bname}/${lab}`;
  const browser = await bt.launch(), ctx = await browser.newContext(ctxOpts), page = await ctx.newPage(), errs = [];
  await page.addInitScript(() => { try { localStorage.setItem('jr_eod_info', '1'); } catch (_) { /* phone: show the info */ } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errs.push(e.message));
  let scoreCalls = 0;
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.startsWith('localhost')) return route.continue();
    if (u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdnjs.cloudflare.com' || u.hostname === 'unpkg.com') return route.continue();
    if (!u.hostname.endsWith('supabase.co')) return route.fulfill({ json: [] });
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (m === 'POST' && p.includes('/rpc/')) {
      const name = p.split('/').pop();
      if (name === 'mag_open_close_score') { scoreCalls++; return route.fulfill({ json: SCORES }); }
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
  await page.waitForSelector('#jr-eod-tbl td[data-os="NVDA"][data-tone]');
  const cell = s => page.evaluate(sym => { const td = document.querySelector(`#jr-eod-tbl td[data-os="${sym}"]`); if (!td) return null; const th = [...document.querySelectorAll('#jr-eod-tbl th')]; return { tone: td.dataset.tone, text: td.innerText.replace(/\s+/g, ' ').trim(), title: td.title, color: getComputedStyle(td).color, heads: th.map(t => t.textContent.trim()) }; }, s);
  const nv = await cell('NVDA');
  ok(nv.heads.includes('Open / Close score') && !nv.heads.includes('High call flow') && nv.heads[nv.heads.indexOf('Open / Close score') - 1] === 'Best time', `${tag}: the column is named Open / Close score, next to Best time; High call flow is gone`);
  ok(nv.tone === 'green' && /^62% ↑ · 9:45–10:00 · 21 days/.test(nv.text) && /gap up \+1\.4%/.test(nv.text) && /avg \+\$3\.80 \/ −\$2\.10/.test(nv.text), `${tag}: green morning cell with the second line (${nv.text})`);
  const ts = await cell('TSLA');
  ok(ts.tone === 'red' && /^35% ↓ · close · 28 days/.test(ts.text), `${tag}: red closing cell (${ts.text})`);
  const mt = await cell('META'), ms = await cell('MSFT'), aa = await cell('AAPL'), gg = await cell('GOOGL');
  ok(mt.tone === 'grey' && /no edge/.test(mt.text), `${tag}: 50% is grey, says no edge (${mt.text})`);
  ok(ms.tone === 'grey' && /^80% ↑ .* 9 days/.test(ms.text), `${tag}: 80% on only 9 days stays grey (${ms.text})`);
  ok(aa.tone === 'green' && gg.tone === 'red', `${tag}: exactly 60% / 15 days is green, exactly 40% / 15 days is red`);
  ok(nv.color !== ts.color && nv.color !== mt.color && ts.color !== mt.color, `${tag}: three different colours (${nv.color} / ${ts.color} / ${mt.color})`);
  const none = await cell('AMD');
  ok(none && none.tone === 'none' && /—/.test(none.text), `${tag}: a stock without a score shows a dash`);
  ok(/past behaviour, not advice/i.test(nv.title) && /Based on 21 days/.test(nv.title) && /Technology/.test(nv.title) && /60% or more/.test(nv.title), `${tag}: tooltip explains it (past behaviour, days, sector, thresholds)`);
  ok(/this stock's sessions with a looser setup/.test(ms.title) && /all MAG 7\+ stocks/.test(aa.title), `${tag}: tooltip says which level was used`);
  const rows = await page.evaluate(() => [...document.querySelectorAll('#jr-eod-tbl tr')].slice(1).map(r => [...r.cells].reduce((n, c) => n + c.colSpan, 0)));   // rows with a merged cell (no live quote) count by span
  ok(rows.length >= 7 && new Set(rows).size === 1, `${tag}: every row has the same number of cells (${[...new Set(rows)]})`);
  ok(!(await page.evaluate(() => /YES/.test(document.getElementById('jr-eod-tbl').innerText))), `${tag}: no call-flow YES on the MAG 7+ tab`);
  const before = scoreCalls;
  await page.locator('button', { hasText: '↻ Rescan' }).click(); await page.waitForTimeout(800);
  ok(scoreCalls > before, `${tag}: Rescan reloads the score (${before} → ${scoreCalls})`);
  ok(errs.length === 0, `${tag}: no page errors${errs.length ? ' → ' + errs[0].slice(0, 120) : ''}`);
  await browser.close();
}
const iphone = devices['iPhone 13'];
await run(chromium, 'chromium', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(chromium, 'chromium', { ...iphone, defaultBrowserType: undefined }, 'iphone');
await run(webkit, 'webkit', { viewport: { width: 1280, height: 800 } }, 'desktop');
await run(webkit, 'webkit', iphone, 'iphone');
console.log(results.join('\n')); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); srv.close(); process.exit(fails ? 1 : 0);
