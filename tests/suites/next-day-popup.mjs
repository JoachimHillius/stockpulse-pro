// STEP 168: the "Next day" section in the Single Pattern pop-up — meter, squares, streak, unusual chips, ETF names, thinkorswim upload. Made-up outlook rows, mocked Supabase, fixed clock.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import { parseThinkorswim, summarize } from '../../supabase/functions/next-day/rules.js';
import { UNUSUAL_CASES } from '../lib/unusual-cases.mjs';
import http from 'node:http'; import fs from 'node:fs';
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const BASE = `http://localhost:${srv.address().port}`;
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };

// the two lists of the 14 stocks (the Scan window's and the function's) must be the same
const jrMag = html.toString().match(/const JR_MAG = \[([^\]]*)\]/)[1].match(/'([A-Z]+)'/g).map(x => x.replace(/'/g, ''));
const fnMag = fs.readFileSync(new URL('../../supabase/functions/next-day/index.ts', import.meta.url), 'utf8').match(/const SYMBOLS = \[([^\]]*)\]/)[1].match(/'([A-Z]+)'/g).map(x => x.replace(/'/g, ''));
ok(jrMag.length === 14 && JSON.stringify(jrMag) === JSON.stringify(fnMag), 'the function covers the same 14 stocks as the Scan window (JR_MAG)');
ok(/supa\.functions\.invoke\('next-day',\{body:\{mode:'refresh'\}\}\)/.test(html.toString()), 'an OMEN upload asks for a refreshed outlook');

const days = ['11/25', '11/26', '11/28', '12/1', '12/2', '12/3', '12/4', '12/7', '12/8', '12/9'], ups = [1, 1, 0, 1, 1, 0, 0, 0, 0, 0];
const last10 = days.map((d, i) => ({ d: `2026-${d.split('/')[0].padStart(2, '0')}-${d.split('/')[1].padStart(2, '0')}`, up: !!ups[i], pct: ups[i] ? 1.25 : -2.5 }));
const outlook = (symbol, o) => ({ symbol, d: '2026-12-09', p_open: 0.66, p_close: 0.58, light_open: 'green', light_close: 'orange', reason: 'down 4.3% today, after-hours +1.1%', event_note: null, streak_dir: 'down', streak_n: 4, move_pct: -4.3, omen_chg: 49.5,
  last10, after_streak: { samples: 23, upPct: 61, years: 2 }, flags: {}, ...o });
const OUTLOOKS = { TSLA: outlook('TSLA', { event_note: '⚠ CPI tomorrow 8:30 AM — wait for the reaction' }),
  MU: outlook('MU', { p_open: 0.3, p_close: 0.35, light_open: 'red', light_close: 'red', streak_dir: 'up', streak_n: 3, move_pct: 2, omen_chg: -35, reason: 'up 2.0% today' }),
  AAPL: outlook('AAPL', { p_open: 0.5, p_close: 0.5, light_open: 'orange', light_close: 'orange', streak_n: 0, streak_dir: null, move_pct: 0.2, omen_chg: null, after_streak: { samples: 0, upPct: null, years: 2 } }),
  AVGO: outlook('AVGO', { streak_n: 1, after_streak: { samples: 4, upPct: 75, years: 2 }, move_pct: -1, omen_chg: 0 }) };
const ETFS = { TSLA: { long_etf: 'TSLL', inverse_etf: 'TSLZ' }, MU: { long_etf: 'MUU', inverse_etf: 'MUD' }, AAPL: { long_etf: 'AAPU', inverse_etf: 'AAPD' } };
const row = (exp, strike, cVol, cOi, pVol, pOi) => `,,50%,.01,.50,-.1,${cVol},${cOi},1,1,1,S,1.1,S,${exp},${strike},1,D,1.1,D,50%,.01,-.50,-.1,${pVol},${pOi},0,0,,`;
const HEAD = ',,Impl Vol,Gamma,Delta,Theta,Volume,Open.Int,High,Low,BID,BX,ASK,AX,Exp,Strike,BID,BX,ASK,AX,Impl Vol,Gamma,Delta,Theta,Volume,Open.Int,High,Low,,';
const CSV = `Stock quote and option quote for TSLA on 12/9/26 14:30:00\n\nUNDERLYING\nLAST,LX,Net Chng,BID,BX,ASK,AX,Size,Volume,Open,High,Low\n353.01,D,-11.69,353.00,P,353.01,K,120 x 480,"38,969,988",359.575,361.20,348.17\n\n9 DEC 26  (0)  100 (Weeklys)\n${HEAD}\n${row('9 DEC 26', 350, 3000, 1000, 800, 2000)}\n\n11 DEC 26  (2)  100 (Weeklys)\n${HEAD}\n${row('11 DEC 26', 350, 50, 400, 70, 300)}\n${row('11 DEC 26', 355, 900, 200, 20, 600)}\n${row('11 DEC 26', 360, 400, 100, 1500, 900)}\n`;
const UPLOAD = { id: 1, d: '2026-12-09', slot: 'afternoon', uploaded_at: '2026-12-09T19:45:00Z', file_time: '12/9/26 14:30:00', last: 353.01, summary: summarize(parseThinkorswim(CSV)) };

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [w, h, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${bn} ${label}`;
  const browser = await bt.launch(), ctx = await browser.newContext({ viewport: { width: w, height: h } }), errs = [], posts = [], saves = []; let uploadReply = null;
  await ctx.addInitScript(s => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', async route => {
    const u = new URL(route.request().url()), p = u.pathname, m = route.request().method();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (p.endsWith('/functions/v1/next-day')) { posts.push(JSON.parse(route.request().postData() || '{}')); return route.fulfill(uploadReply); }
    if (p.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (p.endsWith('/rpc/sp_me')) return route.fulfill({ json: ME });
    const name = p.split('/').pop(), sym = (u.searchParams.get('symbol') || '').replace('eq.', ''), single = (route.request().headers().accept || '').includes('pgrst.object');
    if (name === 'nextday_outlook') return route.fulfill({ json: OUTLOOKS[sym] ? [OUTLOOKS[sym]] : [] });
    if (name === 'nextday_etf') { if (m !== 'GET') { saves.push(JSON.parse(route.request().postData() || '[]')); return route.fulfill({ status: 201, json: [] }); } return route.fulfill(ETFS[sym] ? { json: single ? ETFS[sym] : [ETFS[sym]] } : single ? { status: 406, json: { code: 'PGRST116' } } : { json: [] }); }
    if (name === 'nextday_model') return route.fulfill({ json: single ? { tos_note: 'thinkorswim put/call: weight 0 (3/20 trading days of uploads)' } : [{ tos_note: 'thinkorswim put/call: weight 0 (3/20 trading days of uploads)' }] });
    if (name === 'nextday_uploads') return route.fulfill({ json: sym === 'TSLA' && uploadReply && uploadReply.json && uploadReply.json.status === 'ok' && false ? [UPLOAD] : [] });
    return route.fulfill({ json: [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE); await page.waitForFunction(() => typeof spPopup === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  const open = async (sym, r = {}, news = null) => { await page.evaluate(([s, r0, n]) => { if (n) _spNews[s] = { verdict: n }; else delete _spNews[s]; _spPopRows[s] = { symbol: s, close: 10, ...r0 }; spPopup(s); }, [sym, r, news]); await page.waitForSelector('#hp-nextday', { timeout: 10000 }); await page.waitForTimeout(700);
    await page.evaluate(([s, n]) => { if (n) _spNews[s] = { verdict: n }; if (JR_MAG.includes(s)) _ndRender(s); }, [sym, news]); };   // (the page may reload its own news while the pop-up is open)
  const text = () => page.evaluate(() => document.getElementById('hp-nextday').innerText.replace(/\s+/g, ' '));
  const rsiRows = v => ({ rsi10: [{ d: '2026-12-08', v: 50 }, { d: '2026-12-09', v }] });

  // TSLA: green, four down days, flow +49.5, down 4.3%, RSI 25, good news
  await open('TSLA', { signal_date: '2026-12-09', ...rsiRows(25) }, 'good');
  let t = await text();
  ok(/66% up by tomorrow's open · 58% by the close/.test(t) && /↑ TSLL/.test(t), `${tag}: text "66% up by tomorrow's open · 58% by the close", ETF name TSLL (${t.slice(0, 120)})`);
  ok(await page.evaluate(() => document.getElementById('nd-needle').dataset.pos === '66' && getComputedStyle(document.getElementById('nd-needle')).left !== '' && document.getElementById('nd-meter').style.background.includes('var(--red)') && /↓/.test(document.getElementById('hp-nextday').innerText) && /undecided/.test(document.getElementById('hp-nextday').innerText) && /↑/.test(document.getElementById('hp-nextday').innerText)), `${tag}: meter with ↓ / undecided / ↑ and the needle at 66%`);
  const sq = await page.evaluate(() => [...document.querySelectorAll('#nd-squares .nd-sq')].map(x => x.classList.contains('up') ? 'U' : 'D').join(''));
  ok(sq === 'UUDUUDDDDD' && await page.textContent('#nd-streak') === '4↓', `${tag}: last 10 days as squares (${sq}) and the streak 4↓`);
  ok(/after a streak like this: next open up 61% of the time \(2 years, 23 cases\)/.test(await page.textContent('#nd-after')), `${tag}: after a streak like this …`);
  ok(/down 4\.3% today, after-hours \+1\.1%/.test(await page.textContent('#nd-reason')) && /⚠ CPI tomorrow 8:30 AM — wait for the reaction/.test(await page.textContent('#nd-event')), `${tag}: one reason line and the event note`);
  const chips = await page.evaluate(() => [...document.querySelectorAll('#nd-unusual .nd-flag')].map(x => x.dataset.c + ':' + x.textContent));
  ok(JSON.stringify(chips) === JSON.stringify(['green:RSI 25 (under 30)', 'green:4↓ day down streak', 'green:flow +50', 'green:down 4.3% today (bounce setup)', 'green:good news']), `${tag}: unusual (green): ${chips.join(' | ')}`);
  ok(/SINGLE PATTERN · TRADE/.test(await page.evaluate(() => document.getElementById('hover-popup').innerText)) && await page.evaluate(() => document.getElementById('hp-nextday').nextElementSibling.innerText.includes('SINGLE PATTERN')), `${tag}: the Single Pattern box is still there, right under Next day`);
  // red stock: MU 30% → ↓ MUD; RSI 75, flow −35, bad news
  await open('MU', rsiRows(75), 'bad'); t = await text();
  ok(/30% up by tomorrow's open · 35% by the close/.test(t) && /↓ MUD/.test(t) && await page.evaluate(() => document.getElementById('nd-needle').dataset.pos) === '30' && await page.textContent('#nd-streak') === '3↑', `${tag}: 🔴 stock: needle at 30%, ↓ MUD, streak 3↑`);
  const red = await page.evaluate(() => [...document.querySelectorAll('#nd-unusual .nd-flag')].map(x => x.dataset.c + ':' + x.textContent));
  ok(JSON.stringify(red) === JSON.stringify(['red:RSI 75 (over 70)', 'red:flow −35', 'red:bad news']), `${tag}: unusual (red): ${red.join(' | ')}`);
  ok(await page.locator('#nd-file').count() === 0, `${tag}: no thinkorswim upload control on other stocks`);
  // orange stock: no ETF name; no unusual line
  await open('AAPL'); t = await text();
  ok(/50% up by tomorrow's open/.test(t) && !/AAPU|AAPD/.test(t) && await page.locator('#nd-unusual').count() === 0 && await page.locator('#nd-after').count() === 0, `${tag}: 🟠 stock: no ETF name, nothing unusual, no streak line (${t.slice(0, 80)})`);
  // covered stock without an outlook row yet / thin sample
  await open('NVDA'); t = await text(); ok(/No outlook yet/.test(t), `${tag}: a covered stock with no outlook row yet says so`);
  await open('AVGO'); ok(/not enough past cases \(4\)/.test(await page.textContent('#nd-after')), `${tag}: fewer than 10 past cases → "not enough past cases"`);
  // other tickers
  await open('XYZ', rsiRows(20), 'good'); t = await text();
  ok(/Next day: not covered yet/.test(t) && await page.locator('#nd-meter').count() === 0 && await page.locator('#nd-unusual .nd-flag[data-c="green"]').count() === 2, `${tag}: other tickers: "Next day: not covered yet" (RSI and news still flagged)`);
  // the unusual rules: the page's copy gives the same answers as the function's
  const wrong = await page.evaluate(cases => cases.filter(([input, green, red]) => { const f = _ndUnusual(input); return JSON.stringify(f.green) !== JSON.stringify(green) || JSON.stringify(f.red) !== JSON.stringify(red); }).map(c => JSON.stringify(c[0])), UNUSUAL_CASES);
  ok(!wrong.length, `${tag}: the pop-up's unusual rules match the function's on ${UNUSUAL_CASES.length} cases ${wrong.join(' ')}`);
  // ETF names are editable (names only)
  await open('TSLA', rsiRows(50));
  page.once('dialog', d => d.accept('tslx / tsly'));
  await page.click('#hp-nextday button[aria-label="Edit ETF names"]'); await page.waitForTimeout(500);
  ok(saves.length === 1 && saves[0][0].symbol === 'TSLA' && saves[0][0].long_etf === 'TSLX' && saves[0][0].inverse_etf === 'TSLY' && /↑ TSLX/.test(await text()), `${tag}: ETF names edited and saved (${JSON.stringify(saves[0]?.[0])})`);
  // thinkorswim upload (TSLA)
  uploadReply = { json: { status: 'ok', upload: UPLOAD } };
  await open('TSLA', rsiRows(50));
  await page.setInputFiles('#nd-file', { name: '2026-12-09-StockAndOptionQuoteForTSLA.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await page.waitForFunction(() => /Saved \(afternoon\)/.test(document.getElementById('nd-status')?.textContent || ''), null, { timeout: 10000 });
  const line = await page.evaluate(() => document.getElementById('nd-tos-line').innerText.replace(/\s+/g, ' '));
  ok(posts.length === 1 && posts[0].mode === 'upload' && posts[0].symbol === 'TSLA' && posts[0].csv === CSV, `${tag}: the CSV goes to the function for TSLA`);
  ok(/12\/9 afternoon: put\/call volume 1\.18 \(without options expiring that day\) · max pain 360 \(12\/11\) · biggest call strike 355 \(900\) · biggest put strike 360 \(1,500\)/.test(line) && /3\/20 trading days/.test(await page.evaluate(() => document.getElementById('hp-nextday').innerText)), `${tag}: one line — put/call without today's expiry, max pain, biggest call / put strikes; weight 0 note (${line.slice(0, 160)})`);
  uploadReply = { status: 400, json: { status: 'error', error: 'This is not a thinkorswim "StockAndOptionQuote" export.' } };
  await page.setInputFiles('#nd-file', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('hello') });
  await page.waitForFunction(() => /Upload failed/.test(document.getElementById('nd-status')?.textContent || ''), null, { timeout: 10000 });
  ok(/Upload failed: This is not a thinkorswim/.test(await page.textContent('#nd-status')), `${tag}: a refused file shows the reason`);
  ok(!errs.length, `${tag}: no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
