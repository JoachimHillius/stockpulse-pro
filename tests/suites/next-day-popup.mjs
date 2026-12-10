// STEP 168/169: the "Next day" section in the Single Pattern pop-up — meter, squares, streak, unusual chips, ETF names, thinkorswim upload. Made-up outlook rows, mocked Supabase, fixed clock.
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

// STEP 179: no server function keeps a typed copy of the 14 stocks — they all read sp_compare "mag7"
const jrMag = html.toString().match(/const JR_MAG = \[([^\]]*)\]/)[1].match(/'([A-Z]+)'/g).map(x => x.replace(/'/g, ''));
const fnDir = new URL('../../supabase/functions/', import.meta.url);
const copies = fs.readdirSync(fnDir, { recursive: true }).filter(f => /\.(ts|js)$/.test(f)).filter(f => /'SNDK',\s*'(TSM|SPCX)'|'SPCX',\s*'(TSLA|ANT)'/.test(fs.readFileSync(new URL(f, fnDir), 'utf8')));
ok(jrMag.length === 14 && !copies.length, `no typed copy of the MAG 7+ list in the server functions (${copies.join(', ') || 'none'})`);
ok(/supa\.functions\.invoke\('next-day',\{body:\{mode:'refresh'\}\}\)/.test(html.toString()), 'an OMEN upload asks for a refreshed outlook');

const days = ['11/25', '11/26', '11/28', '12/1', '12/2', '12/3', '12/4', '12/7', '12/8', '12/9'], ups = [1, 1, 0, 1, 1, 0, 0, 0, 0, 0];
const last10 = days.map((d, i) => ({ d: `2026-${d.split('/')[0].padStart(2, '0')}-${d.split('/')[1].padStart(2, '0')}`, up: !!ups[i], pct: ups[i] ? 1.25 : -2.5 }));
const outlook = (symbol, o) => ({ symbol, d: '2026-12-09', p_open: 0.66, p_close: 0.58, light_open: 'green', light_close: 'orange', reason: 'down 4.3% today, after-hours +1.1%', event_note: null, streak_dir: 'down', streak_n: 4, move_pct: -4.3, omen_chg: 49.5,
  last10, after_streak: { samples: 23, upPct: 61, years: 2 }, flags: {}, ...o });
const OUTLOOKS = { TSLA: outlook('TSLA', { event_note: '⚠ CPI tomorrow 8:30 AM — wait for the reaction' }),
  MU: outlook('MU', { p_open: 0.3, p_close: 0.35, light_open: 'red', light_close: 'red', streak_dir: 'up', streak_n: 3, move_pct: 2, omen_chg: -35, reason: 'up 2.0% today' }),
  AAPL: outlook('AAPL', { p_open: 0.5, p_close: 0.5, light_open: 'orange', light_close: 'orange', streak_n: 0, streak_dir: null, move_pct: 0.2, omen_chg: null, after_streak: { samples: 0, upPct: null, years: 2 } }),
  AVGO: outlook('AVGO', { streak_n: 1, after_streak: { samples: 4, upPct: 75, years: 2 }, move_pct: -1, omen_chg: 0 }) };
const FACTS = { rsi: 25, sector: 'XLY', sector1: -1.2, sector5: -3.4, spy1: -0.5, spy5: -2.5, qqq1: -0.8, qqq5: -3, vix: 27.3, vix5: 30, oil5: -6.1, d50: -5, d100: -8, d200: -12, candle: 'hammer' };
const M35 = (symbol, o) => ({ symbol, d: '2026-12-09', slot: '9:45 AM', light: 'green', price: 350, n: 73, up5: 64.4, avg5: 2.3, up3: 60, avg3: 1.1, reach3: 70, reach5: 58, reach_usd: 22, exp_usd: 8.05, used: ['B_drop15', 'A_other_below200'], why: '', checks: [],
  conviction: 'HIGH', conv_dir: 'up', conv_k: 4, conv_families: ['setup', 'oil', 'candle', 'sequence'], conv_n: 52, conv_up5: 70, line: { pattern: { text: 'Single Pattern (large)', tone: 'green' }, candle: { text: 'doji at the 60-day low', tone: 'green' }, last3: { text: 'shrinking red bodies after a drop (selling fading)', tone: 'grey' } },
  facts: FACTS, active: [{ name: 'B_drop15', label: 'Sharp drop over 15% in 6 days', counted: true }, { name: 'A_other_below200', label: 'Pullback (others, below 200-day)', counted: true }, { name: 'G_hammer', label: 'Hammer candle', counted: false }],
  info: { news_count: 5, news_top: [{ headline: 'Tesla headline one', url: 'https://example.com/a' }, { headline: '<img src=x onerror=window.__xss=1>', url: 'javascript:window.__xss=1' }], sp_verdict: 'check', n_good: 1, n_bad: 3 }, ...o });
const M35S = { TSLA: M35('TSLA', {}),
  AVGO: M35('AVGO', { light: 'yellow', slot: '4:05 AM', conviction: 'HIGH', conv_dir: 'up', conv_k: 3, conv_families: ['setup', 'oil', 'candle'], n: 0, up5: null, avg5: null, exp_usd: null, facts: { ...FACTS, asof: { SPY: '2026-12-04', QQQ: '2026-12-04' } } }),
  MU: M35('MU', { light: 'red', conviction: 'MEDIUM', conv_dir: 'down', conv_k: 2, conv_families: ['oil', 'sector'], line: { pattern: { text: 'none', tone: '' }, candle: { text: 'full red SPY and QQQ down in 5 days', tone: 'red' }, last3: { text: 'nothing special', tone: '' } }, n: 60, up5: 40, avg5: -2, exp_usd: -9.4, reach5: 20, reach_usd: 6, checks: ['Oil +6% this week', 'SMH \u22123.1% in 5 days', 'below the 200-day', '3 negative headlines'], facts: { ...FACTS, oil5: 6.2, sector: 'SMH', sector5: -3.1, rsi: 55, candle: '' } }),
  AAPL: M35('AAPL', { light: 'orange', conviction: 'LOW', conv_dir: null, conv_k: 0, line: { pattern: { text: 'none', tone: '' }, candle: { text: 'doji', tone: 'grey' }, last3: { text: 'nothing special', tone: '' } }, n: 0, up5: null, avg5: null, exp_usd: null, reach_usd: null, reach5: null, used: [], why: 'no tested signal is active', checks: ['below the 100-day'], active: [], facts: { ...FACTS, rsi: 50, candle: '' } }) };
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
    if (name === 'outlook35') return route.fulfill({ json: M35S[sym] ? [M35S[sym]] : [] });
    if (name === 'nextday_outlook') return route.fulfill({ json: OUTLOOKS[sym] ? [OUTLOOKS[sym]] : [] });
    if (name === 'price_live' && /symbol=in/.test(route.request().url())) return route.fulfill({ json: [{ symbol: 'TSLL', price: 10, ext_price: 10.25, ext_change_pct: 2.5, market_state: 'PRE' }, { symbol: 'TSLZ', price: 12, ext_price: 11.7, ext_change_pct: -2.5, market_state: 'PRE' }] });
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
  ok(await page.evaluate(() => document.getElementById('nd-needle').dataset.pos === '64' && getComputedStyle(document.getElementById('nd-needle')).left !== '' && document.getElementById('nd-meter').style.background.includes('var(--red)') && /↓/.test(document.getElementById('hp-nextday').innerText) && /flat/.test(document.getElementById('hp-nextday').innerText) && /↑/.test(document.getElementById('hp-nextday').innerText)), `${tag}: meter with ↓ / flat / ↑ and the needle at the 3–5 day odds (64%)`);
  ok(/64% up in 3–5 days \(n=73\)/.test(t) && /expected 5-day move: \+\$8\.05 \(\+2\.3%\)/.test(t) && /bounce reach: \+\$22 \(58% of cases reach \+5%\)/.test(t) && /NEXT 3–5 DAYS/.test(t) && /Based on: Sharp drop over 15% in 6 days \+ Pullback/.test(t), `${tag}: 🟢 3–5 day text: odds, n, expected move in $, bounce reach in $ (${t.slice(0, 200)})`);
  ok(await page.locator('#nd35-check').count() === 0 && /Overnight \(not part of the meter\)/.test(t) && await page.evaluate(() => document.getElementById('nd-overnight').style.color === 'rgb(128, 144, 160)' && parseFloat(document.getElementById('nd-overnight').style.fontSize) <= 10.5), `${tag}: green → no Check list; the overnight odds are one small grey line`);
  const facts = await page.evaluate(() => ({ text: document.getElementById('nd35-facts').innerText.replace(/\s+/g, ' '), colors: [...document.querySelectorAll('#nd35-facts .nd-fact')].map(x => x.dataset.c || '') }));
  ok(/RSI 25 \| XLY -1\.2% today \/ -3\.4% in 5d \| SPY -0\.5% \/ -2\.5% · QQQ -0\.8% \/ -3\.0% \| VIX 27\.3 \(\+30% in 5d\) \| oil -6\.1% in 5d \| 50d below -5\.0% · 100d below -8\.0% · 200d below -12\.0% \| candle: hammer/.test(facts.text.replace(/−/g, '-')), `${tag}: one facts line (${facts.text.slice(0, 160)})`);
  ok(JSON.stringify(facts.colors) === JSON.stringify(['green', 'red', 'red', 'red', 'green', 'red', 'green']), `${tag}: unusual values coloured (green bullish, red bearish): ${facts.colors.join(',')}`);
  ok(/Also active, not counted \(not enough data\): Hammer candle/.test(t) && /Information only — not tested yet: 5 headlines/.test(t) && /news verdict: check \(1 good \/ 3 bad\)/.test(t), `${tag}: signals without enough data are listed apart; news is information only`);
  const links = await page.evaluate(() => ({ hrefs: [...document.querySelectorAll('#nd35-info a')].map(a => a.getAttribute('href')), imgs: document.querySelectorAll('#nd35-info img').length, xss: window.__xss || 0, text: document.getElementById('nd35-info').innerText }));
  ok(JSON.stringify(links.hrefs) === JSON.stringify(['https://example.com/a']) && links.imgs === 0 && !links.xss && /<img src=x/.test(links.text), `${tag}: only https links are clickable, headlines are shown as plain text`);
  ok(await page.textContent('#nd35-etfs') === 'Bull: TSLL 2x $10.25 (+2.5% pre) · Bear: TSLZ $11.70 (−2.5% pre)', `${tag}: Bull / Bear line on the card (${await page.textContent('#nd35-etfs')})`);
  const bar = await page.evaluate(() => document.getElementById('nd-meter').style.background);
  const order = ['var(--red)', 'var(--amber)', '#facc15', '#3b82f6', 'var(--green)'].map(c => bar.indexOf(c));
  ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), `${tag}: meter scale has the five colours, red → orange → yellow → blue → green from left to right`);
  const conv = await page.evaluate(() => ({ t: document.getElementById('nd35-conviction').innerText.replace(/\s+/g, ' '), c: document.querySelector('#nd35-conviction b').dataset.c }));
  const pl = await page.evaluate(() => ({ t: document.getElementById('nd35-line').innerText.replace(/\s+/g, ' '), c: [...document.querySelectorAll('#nd35-line .nd-lp')].map(x => x.dataset.c || '') }));
  ok(conv.t === 'Conviction: HIGH ↑ (4 agree: setup, oil, candle, sequence)' && conv.c === 'green', `${tag}: "${conv.t}" in green`);
  ok(pl.t === 'Pattern: Single Pattern (large) | Candle: doji at the 60-day low | Last 3 days: shrinking red bodies after a drop (selling fading)' && pl.c.join() === 'green,green,grey', `${tag}: Pattern | Candle | Last 3 days line, coloured only when the test was conclusive (${pl.c.join()})`);
  const sq = await page.evaluate(() => [...document.querySelectorAll('#nd-squares .nd-sq')].map(x => x.classList.contains('up') ? 'U' : 'D').join(''));
  ok(sq === 'UUDUUDDDDD' && await page.textContent('#nd-streak') === '4↓', `${tag}: last 10 days as squares (${sq}) and the streak 4↓`);
  ok(/after a streak like this: next open up 61% of the time \(2 years, 23 cases\)/.test(await page.textContent('#nd-after')), `${tag}: after a streak like this …`);
  ok(/down 4\.3% today, after-hours \+1\.1%/.test(await page.textContent('#nd-reason')) && /⚠ CPI tomorrow 8:30 AM — wait for the reaction/.test(await page.textContent('#nd-event')), `${tag}: one reason line and the event note`);
  const chips = await page.evaluate(() => [...document.querySelectorAll('#nd-unusual .nd-flag')].map(x => x.dataset.c + ':' + x.textContent));
  ok(JSON.stringify(chips) === JSON.stringify(['green:RSI 25 (under 30)', 'green:4↓ day down streak', 'green:flow +50', 'green:down 4.3% today (bounce setup)', 'green:good news']), `${tag}: unusual (green): ${chips.join(' | ')}`);
  ok(/SINGLE PATTERN · TRADE/.test(await page.evaluate(() => document.getElementById('hover-popup').innerText)) && await page.evaluate(() => document.getElementById('hp-nextday').nextElementSibling.innerText.includes('SINGLE PATTERN')), `${tag}: the Single Pattern box is still there, right under Next day`);
  // red stock: MU 30% → ↓ MUD; RSI 75, flow −35, bad news
  await open('MU', rsiRows(75), 'bad'); t = await text();
  ok(/30% up by tomorrow's open · 35% by the close/.test(t) && /↓ MUD/.test(t) && await page.evaluate(() => document.getElementById('nd-needle').dataset.pos) === '40' && await page.textContent('#nd-streak') === '3↑', `${tag}: 🔴 stock: needle at 40%, ↓ MUD, streak 3↑`);
  ok(/^Conviction: MEDIUM ↓ \(2 agree: oil, sector\)$/.test((await page.textContent('#nd35-conviction')).replace(/\s+/g, ' ').trim()) && await page.locator('#nd35-conviction b[data-c]').count() === 0 && /Candle: full red SPY and QQQ down in 5 days/.test(await page.textContent('#nd35-line')), `${tag}: 🔴 MEDIUM ↓ is not coloured (only HIGH is); the candle text is shown`);
  const checkText = await page.textContent('#nd35-check');
  ok(/^Check: Oil \+6% this week · SMH .3\.1% in 5 days · below the 200-day · 3 negative headlines$/.test(checkText.replace(/\s+/g, ' ').trim()) && await page.evaluate(() => [...document.querySelectorAll('#nd35-check span')].length === 4 && [...document.querySelectorAll('#nd35-check span')].every(x => x.style.color === 'var(--red)')), `${tag}: 🔴 shows the Check list (${checkText.replace(/\s+/g, ' ').trim().slice(0, 120)})`);
  ok(/40% up in 3–5 days \(n=60\)/.test(t) && /expected 5-day move: −\$9\.40/.test(t), `${tag}: 🔴 odds 40% and the expected move in $`);
  const red = await page.evaluate(() => [...document.querySelectorAll('#nd-unusual .nd-flag')].map(x => x.dataset.c + ':' + x.textContent));
  ok(JSON.stringify(red) === JSON.stringify(['red:RSI 75 (over 70)', 'red:flow −35', 'red:bad news']), `${tag}: unusual (red): ${red.join(' | ')}`);
  ok(await page.locator('#nd-file').count() === 0, `${tag}: no thinkorswim upload control on other stocks`);
  // orange stock: no ETF name; no unusual line
  await open('AAPL'); t = await text();
  ok(/50% up by tomorrow's open/.test(t) && !/[↑↓] AAP/.test(t) && await page.locator('#nd-unusual').count() === 0 && await page.locator('#nd-after').count() === 0, `${tag}: 🟠 stock (an old row): no arrow to an ETF, nothing unusual, no streak line (${t.slice(0, 80)})`);
  ok(/Conviction: LOW \(no tested signals agree\)/.test((await page.textContent('#nd35-conviction')).replace(/\s+/g, ' ')) && await page.locator('#nd35-line .nd-lp[data-c="grey"]').count() === 1, `${tag}: 🟠 LOW with nothing agreeing; the doji is grey (not conclusive)`);
  ok(/No tested signal is active right now/.test(t) && await page.locator('#nd35-check').count() === 1 && /Check: below the 100-day/.test(await page.textContent('#nd35-check')) && !/% up in 3–5 days/.test(t), `${tag}: 🟠 with no tested signal: no odds, but the Check list is there`);
  // covered stock without an outlook row yet / thin sample
  await open('NVDA'); t = await text(); ok(/No 3–5 day meter yet/.test(t), `${tag}: a covered stock with no meter row yet says so`);
  await open('AVGO'); t = await text();
  ok(await page.textContent('#nd35-pre') === 'premarket estimate' && /🟡 3–5 day meter/.test(t), `${tag}: a 4:05 AM row is labelled "premarket estimate"; yellow icon`);
  ok(await page.textContent('#nd35-note') === 'Meter: not enough data for this exact mix · Conviction HIGH from 3 families' && await page.locator('#nd35-conviction b[data-c="green"]').count() === 1, `${tag}: 🟠 meter + HIGH conviction → one line "Meter: not enough data for this exact mix · Conviction HIGH from 3 families"`);
  ok(/SPY -0\.5% \/ -2\.5% \(as of 12\/4\) · QQQ -0\.8% \/ -3\.0% \(as of 12\/4\)/.test((await page.textContent('#nd35-facts')).replace(/−/g, '-').replace(/\s+/g, ' ')) && !/XLY[^|]*as of/.test(await page.textContent('#nd35-facts')), `${tag}: values older than 1 trading day say "(as of 12/4)", fresh ones say nothing`);
  await open('TSLA', { signal_date: '2026-12-09', ...rsiRows(25) }, 'good');
  ok(await page.locator('#nd35-note').count() === 0 && !/as of 12\/4/.test(await page.textContent('#nd35-facts')), `${tag}: 🟢 + HIGH → no extra line, no "as of" on fresh values`);
  await open("AVGO"); ok(/not enough past cases \(4\)/.test(await page.textContent('#nd-after')), `${tag}: fewer than 10 past cases → "not enough past cases"`);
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
