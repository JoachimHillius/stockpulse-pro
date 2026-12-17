// "MC $730M · Float 215M" beside the News / Single Pattern icons: the number formats, nothing shown when data is missing,
// one request per list, and rows exactly as tall (and as wide as the screen) as without it. Made-up stocks and numbers only.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const row = (symbol, close) => ({ symbol, close, chg: 8, vol: 1e6, rv: 2, dollars: 5e6, cl: 0.9, runner: 0, spikes: 0, score: 30, d: '2026-12-09', sess: 'regular', level: 1, step: 1 });
const DATA = { LAES: { symbol: 'LAES', mcap: 729782652, float_shares: 215000000 }, YSXT: { symbol: 'YSXT', mcap: 354000000, float_shares: 9400000 },
  NOFLOAT: { symbol: 'NOFLOAT', mcap: 45000000, float_shares: null }, NOCAP: { symbol: 'NOCAP', mcap: null, float_shares: 2800000000 } };
let mode = 'full';
const shots = path.join(process.env.TMPDIR || '/tmp', 'sp-mcf');
fs.mkdirSync(shots, { recursive: true });

for (const [type, name] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [width, height, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${name} ${label}`, browser = await type.launch(), context = await browser.newContext({ viewport: { width, height } }), errors = [], calls = [];
  await context.addInitScript((s) => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await context.route('**/*', async (route) => {
    const u = new URL(route.request().url()), n = u.pathname.split('/').pop();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (u.pathname.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (n === 'sp_me') return route.fulfill({ json: ME });
    let body = {}; try { body = route.request().postDataJSON() || {}; } catch (_) {}
    if (u.pathname.includes('/rpc/')) calls.push({ n, body });
    if (n === 'sp_mcap_float') return route.fulfill({ json: mode === 'full' ? (body.p_syms || []).map((s) => DATA[s]).filter(Boolean) : [] });
    if (n === 'sp_size_tiers') return route.fulfill({ json: [] });
    if (n === 'jr_live_scan') return route.fulfill({ json: [row('LAES', 3.3), row('YSXT', 13.26), row('NOFLOAT', 5), row('NOCAP', 7), row('PLAIN', 2)] });
    if (n === 'jr_big_live_scan') return route.fulfill({ json: [row(body.p_list === 'mag' ? 'LAES' : 'YSXT', 13.26), row('NOCAP', 90)] });
    return route.fulfill({ status: route.request().method() === 'POST' && !u.pathname.includes('/rpc/') ? 201 : 200, json: [] });
  });
  const page = await context.newPage(); page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(APP);
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });

  // ---- the formats ----
  const f = (v, d) => page.evaluate(([x, y]) => mcfFmt(x, y), [v, d]);
  const cases = [[999e6, true, '$999M'], [1000e6, true, '$1.0B'], [999.6e6, true, '$1.0B'], [730e6, true, '$730M'], [45e6, true, '$45M'], [9.96e6, true, '$10M'], [1.2e9, true, '$1.2B'],
    [12.34e9, true, '$12B'], [2.99e12, true, '$2990B'], [450e3, true, '$450K'], [9.4e6, false, '9.4M'], [215e6, false, '215M'], [2.8e9, false, '2.8B'], [999.4e6, false, '999M'], [1e9, false, '1.0B'], [0, true, ''], [null, true, ''], [-5, true, ''], ['x', false, '']];
  const got = []; for (const [v, d] of cases) got.push(await f(v, d));
  const bad = cases.map((c, i) => [c, got[i]]).filter(([c, g]) => g !== c[2]);
  ok(!bad.length, `${tag} formats: ${cases.slice(0, 4).map((c, i) => got[i]).join(' ')} … ${bad.map(([c, g]) => `${c[0]}→"${g}" want "${c[2]}"`).join('; ')}`);

  // ---- a list: one request, right text, nothing for missing data ----
  const measure = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('#jr-eod-tbl tr')].slice(1);
    return { heights: rows.map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10), texts: Object.fromEntries(rows.map((r) => [r.cells[2]?.querySelector('b')?.textContent, r.querySelector('.wl-mcf')?.textContent || ''])),
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  const open = async (tab) => { await page.evaluate(([t]) => { MCF.map.clear(); jrEodScan(t, 'live'); }, [tab]); await page.waitForSelector('#jr-eod-tbl .wl-mcf', { state: 'attached' }); await page.waitForTimeout(700); };
  mode = 'empty'; calls.length = 0; await open('small');
  const bare = await measure();
  ok(Object.values(bare.texts).every((t) => !t), `${tag} no data back → nothing shown beside any ticker`);
  mode = 'full'; calls.length = 0; await open('small');
  const full = await measure(), asks = calls.filter((c) => c.n === 'sp_mcap_float');
  ok(asks.length === 1 && ['LAES', 'YSXT', 'NOFLOAT', 'NOCAP', 'PLAIN'].every((x) => asks[0].body.p_syms.includes(x)) && new Set(asks[0].body.p_syms).size === asks[0].body.p_syms.length, `${tag} one request covers the whole list, each ticker once (${asks.length} request, ${asks[0]?.body.p_syms.length} tickers)`);
  ok(full.texts.LAES === 'MC $730M · Float 215M' && full.texts.YSXT === 'MC $354M · Float 9.4M', `${tag} "${full.texts.LAES}" / "${full.texts.YSXT}"`);
  ok(full.texts.NOFLOAT === 'MC $45M' && full.texts.NOCAP === 'Float 2.8B' && full.texts.PLAIN === '', `${tag} a missing half shows only the other half ("${full.texts.NOFLOAT}", "${full.texts.NOCAP}"); a stock with no data shows nothing`);
  ok(JSON.stringify(bare.heights) === JSON.stringify(full.heights), `${tag} every row exactly as tall as before (${full.heights.join(', ')} vs ${bare.heights.join(', ')})`);
  ok(full.wide <= bare.wide, `${tag} the page is no wider than the screen because of it (${full.wide}px over, was ${bare.wide}px)`);
  calls.length = 0; await page.evaluate(() => jrEodScan('small', 'live')); await page.waitForTimeout(800);
  ok(calls.filter((c) => c.n === 'sp_mcap_float').length === 0, `${tag} redrawing the same list asks for nothing again`);
  for (const tab of ['large', 'mag']) {
    calls.length = 0; await open(tab);
    const m = await measure(), n = calls.filter((c) => c.n === 'sp_mcap_float').length;
    ok(n === 1 && Object.values(m.texts).some((t) => t.startsWith('MC ')), `${tag} ${tab === 'mag' ? 'MAG 7+' : 'Large caps'}: one request, numbers shown (${JSON.stringify(m.texts)})`);
  }
  // ---- other lists (the Watchlist row and any table cell) use the same helper ----
  const probe = await page.evaluate(async () => {
    const host = document.createElement('div'); host.id = 'probe'; host.style.cssText = 'position:fixed;left:0;top:0;width:100%;background:#000;z-index:99999';
    host.innerHTML = `<table style="width:100%"><tr><td id="pc">LAES${_wlSymBtns('LAES')}</td><td>x</td></tr></table><div class="wl-dense-row" style="display:flex"><span class="wl-sym-cell" id="pd">LAES${_wlSymBtns('LAES')}</span></div>`;
    document.body.appendChild(host);
    const h = () => [document.getElementById('pc').getBoundingClientRect().height, document.getElementById('pd').getBoundingClientRect().height];
    const before = h(); await new Promise((r) => setTimeout(r, 900));
    return { before, after: h(), text: document.querySelector('#pc .wl-mcf').textContent, over: host.scrollWidth - host.clientWidth };
  });
  ok(probe.text === 'MC $730M · Float 215M' && JSON.stringify(probe.before) === JSON.stringify(probe.after) && probe.over <= 0, `${tag} table cell and Watchlist-style row: filled, same height (${probe.before} → ${probe.after}), no sideways overflow`);
  if (name === 'chromium') {
    mode = 'full'; await open('small');
    const el = await page.locator('#jr-eod-tbl tr', { hasText: 'LAES' }).first();
    await el.screenshot({ path: path.join(shots, `laes-${label}.png`) });
  }
  ok(!errors.length, `${tag} no page errors ${errors.join('; ')}`);
  await browser.close();
}
srv.close();
console.log('screenshots in ' + shots);
process.exit(fails ? 1 : 0);
