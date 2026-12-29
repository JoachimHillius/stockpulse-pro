// "High call flow" (rule, tabs, 10:00 clearing), the conviction gauge, freehand drawing, and the stock pop-up opening at once.
// Made-up stocks and trades, fixed clock (Wed 2026-12-09 12:00 New York), no real database or login.
// The in-memory Postgres (PGlite) is not a project dependency: it is used from tests/node_modules or the npm cache when present.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ════ the rule, in a real (in-memory) Postgres ════
const weekdays = (last, count) => {   // `count` weekdays before `last`, oldest first
  const out = [], d = new Date(last + 'T12:00:00Z');
  while (out.length < count) { d.setUTCDate(d.getUTCDate() - 1); if (d.getUTCDay() % 6) out.unshift(d.toISOString().slice(0, 10)); }
  return out;
};
const mdy = (iso, plus = 0) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + plus); const [y, m, day] = d.toISOString().slice(0, 10).split('-'); return `${m}/${day}/${y}`; };
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find((f) => fs.existsSync(f));
if (!found) console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)');
else {
  const { PGlite } = await import(pathToFileURL(found).href);
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema cron; create table cron.jobs (name text, schedule text, command text);
    create function cron.schedule(a text, b text, c text) returns bigint language sql as $f$ insert into cron.jobs values (a, b, c); select 1::bigint $f$;
    create table omen_flow (id bigserial primary key, upload_date timestamptz default now(), trading_date date, symbol text, expiry text, strike text,
      cp text, "time" text, time_sort_key int, premium text, size text, stocklast text, source text);
    create table price_history (symbol text, trading_date date, open numeric, high numeric, low numeric, close numeric, volume bigint);
    create table sp_compare (symbol text, list text);
    insert into sp_compare values ('MAGX', 'mag7');
    create function sp_is_admin() returns boolean language sql stable as $f$ select coalesce(current_setting('test.admin', true), '') = 'yes' $f$;
    create function sp_is_trading_day(p_d date) returns boolean language sql stable as $f$ select extract(isodow from p_d) < 6 and p_d <> date '2026-12-25' $f$;
  `);
  const D = '2026-12-08';
  let n = 0;
  const trade = (symbol, day, cp, premium, { at = 54000, days = 3, source = 'omen' } = {}) =>
    db.query('insert into omen_flow (trading_date, symbol, expiry, strike, cp, "time", time_sort_key, premium, size, stocklast, source) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [day, symbol, mdy(day, days), '100', cp, 't' + (source === 'omen' ? ++n : n), at, premium, '10', '100', source]);
  // history: `count` earlier days with a small call trade; `big` of them are larger than today's $1M
  const history = async (symbol, count = 25, big = 0, price = 100) => {
    const days = weekdays(D, count);
    for (const [i, day] of days.entries()) await trade(symbol, day, 'Call', i < big ? '$2M' : '$100k');
    for (const day of [...days, D]) await db.query('insert into price_history values ($1,$2,$3,$4,$5,$6,$7)', [symbol, day, price, price * 1.01, price * 0.99, price, 1000]);
  };
  const SYMBOLS = ['YES', 'PUTS', 'LONG', 'EARLY', 'EDGE5', 'EDGE6', 'TWICE', 'MAGX', 'CHEAP', 'NONE'];
  for (const s of SYMBOLS) await history(s, 25, s === 'EDGE5' ? 5 : s === 'EDGE6' ? 6 : 0, s === 'CHEAP' ? 5 : 100);
  await history('H19', 19); await history('H20', 20);
  // an earlier YES day for the hit rate: its next day reaches +3% above the open
  const days = weekdays(D, 25);
  await trade('YES', days[22], 'Call', '$900k');
  await db.query('update price_history set high = open * 1.03 where symbol = $1 and trading_date = $2', ['YES', days[23]]);
  // today's trades
  for (const s of ['YES', 'EDGE5', 'EDGE6', 'MAGX', 'CHEAP', 'H19', 'H20']) { await trade(s, D, 'Call', '$1M'); await trade(s, D, 'Put', '$500k'); }
  await trade('PUTS', D, 'Call', '$1M'); await trade('PUTS', D, 'Put', '$600k');
  await trade('LONG', D, 'Call', '$1M', { days: 30 });
  await trade('EARLY', D, 'Call', '$1M', { at: 46800 });   // 1:00 PM
  await trade('TWICE', D, 'Call', '$1M'); await trade('TWICE', D, 'Put', '$400k'); await trade('TWICE', D, 'Put', '$400k', { source: 'smartmoney' });

  await db.exec(fs.readFileSync(new URL('../../supabase/migrations/20261222_high_call_flow.sql', import.meta.url), 'utf8'));
  const as = async (role, sql, admin = 'yes') => {
    await db.exec(`set test.admin = '${admin}'; set role ${role}`);
    try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); }
  };
  const flags = async (at, admin) => (await as('authenticated', `select * from jr_call_flow('${at}')`, admin)).rows;
  const evening = await flags('2026-12-08 17:00-05'), got = evening.map((r) => r.symbol).sort().join();
  ok(got === 'EDGE5,H20,MAGX,TWICE,YES', `YES = top 20% of its own days and calls ≥ 2× puts (${got})`);
  ok(!/PUTS|LONG|EARLY/.test(got), 'blank when puts are heavy, when only long-dated calls were bought, or before 2:30 PM');
  ok(!got.includes('H19') && got.includes('H20') && !got.includes('EDGE6'), 'blank under 20 days of history, or when more than 20% of its days were bigger');
  ok(got.includes('TWICE'), 'a trade that is in both upload files is counted once');
  const yes = evening.find((r) => r.symbol === 'YES'), mag = evening.find((r) => r.symbol === 'MAGX');
  ok(mag.grp === 'mag' && yes.grp === 'large' && !got.includes('CHEAP'), 'MAG 7+ and $10+ are separate groups; under $10 is neither');
  ok(Number(yes.calls) === 1e6 && Number(yes.puts) === 5e5 && yes.days === 1 && yes.hits === 1 && mag.days === 0, `call $, put $ and the past hit rate (${yes.hits} of ${yes.days})`);
  ok((await flags('2026-12-09 09:59-05')).length === 5 && (await flags('2026-12-09 10:00-05')).length === 0, 'valid the next trading day until 10:00 AM, then cleared');
  ok((await flags('2026-12-09 17:00-05')).length === 0, 'no upload today → blank');
  await db.exec("update call_flow_state set flow_date = '2026-12-11'; insert into call_flow_yes (d, symbol, calls, puts, px) values ('2026-12-11', 'FRI', 1, 0, 50)");
  ok((await flags('2026-12-13 12:00-05')).length === 1 && (await flags('2026-12-14 10:00-05')).length === 0, "a Friday upload holds over the weekend, until Monday 10:00");
  ok((await db.query('select call_flow_refresh() r')).rows[0].r === null, 'no new upload → nothing is rebuilt');
  await trade('YES', D, 'Put', '$3M');
  ok((await db.query('select call_flow_refresh() r')).rows[0].r > 0 && !(await flags('2026-12-08 17:00-05')).some((r) => r.symbol === 'YES'), 'a new upload rebuilds the list');
  ok((await flags('2026-12-08 17:00-05', 'no')).length === 0 && (await as('anon', 'select * from jr_call_flow()')).error, 'only the admin sees it');
  ok((await as('authenticated', 'select * from call_flow_yes')).error && (await as('authenticated', 'select call_flow_refresh()')).error, 'the stored list and the rebuild are closed to the page');
  ok((await db.query('select schedule from cron.jobs')).rows[0]?.schedule === '*/2 * * * *', 'a background job looks for a new upload every 2 minutes');
}

// ════ the page ════
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const flag = (symbol, grp, extra = {}) => ({ symbol, grp, calls: 2200000, puts: 400000, close: 50, chg: 1.5, dollars: 9e7, d: '2026-12-08', valid_until: '2026-12-10T15:00:00+00:00', hits: 3, days: 8, ...extra });
const FLAGS = [flag('MU', 'mag'), flag('META', 'mag', { puts: 0 }), flag('COIN', 'large'), flag('NOTSCANNED', 'large')];
const scanRow = (symbol, i) => ({ symbol, close: 100 + i, chg: 3, level: 1, rv: 1.2, step: 1, score: 20 - i, dollars: 1e8, d: '2026-12-09' });
const history = weekdays('2026-12-09', 300).map((d, i) => { const c = 100 + Math.sin(i / 9) * 8; return { trading_date: d, open: c - 1, high: c + 2, low: c - 2, close: c, volume: 1e6 }; });
const slow = {};   // table or rpc name → delay in ms
let trend = -18;
const answers = (name, body) => {
  if (name === 'jr_call_flow') return FLAGS;
  if (name === 'jr_big_live_scan') return body.p_list === 'mag' ? ['TSLA', 'NVDA', 'MU', 'META'].map(scanRow) : ['AAA', 'BBB', 'COIN'].map(scanRow);
  if (name === 'get_symbol_trend') return [{ down_days: 4, up_days: 1, net_pct: trend, trend: 'x' }];
  if (name === 'single_pattern') return [{ symbol: 'ABC', signal_date: '2026-12-08', close: 12.5, stop: 11, target: 15, status: 'open', rsi10: [{ d: '2026-12-08', v: 41 }] }];
  if (name === 'sp_opt_spread') return [{ symbol: 'ABC', status: 'ok', pct: 8, bid: 1, ask: 1.08, spread: 0.08, expiry: '2026-12-18', strike: 12.5, vol: 10, oi: 20, checked_at: '2026-12-09T15:00:00Z' }];
  if (name === 'price_history') return history;
  return [];
};
async function open(type, viewport) {
  const browser = await type.launch(), context = await browser.newContext({ viewport }), errors = [];
  await context.addInitScript((s) => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await context.route('**/*', async (route) => {
    const u = new URL(route.request().url()), name = u.pathname.split('/').pop();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (u.pathname.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (name === 'sp_me') return route.fulfill({ json: ME });
    if (slow[name]) await new Promise((r) => setTimeout(r, slow[name]));
    let body = {}; try { body = route.request().postDataJSON() || {}; } catch (_) {}
    return route.fulfill({ status: route.request().method() === 'POST' && !u.pathname.includes('/rpc/') ? 201 : 200, json: answers(name, body) }).catch(() => {});
  });
  const page = await context.newPage(); page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(APP);
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  return { browser, page, errors };
}

for (const [type, name] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [width, height, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${name} ${label}`;
  const { browser, page, errors } = await open(type, { width, height });

  // ---- High call flow ----
  const view = () => page.evaluate(() => {
    const tabs = Object.fromEntries([...document.querySelectorAll('#jr-eod [data-eod-drag] > button')].map((b) => [b.textContent.trim().split(/ \$| under | \d+ stocks| 2x \/ 3x/)[0], !!b.querySelector('.cf-flash')]));
    const table = document.getElementById('jr-eod-tbl'), heads = [...table.querySelectorAll('th')].map((t) => t.textContent), at = heads.indexOf('High call flow');
    const rows = [...table.querySelectorAll('tr')].slice(1).map((r) => {
      let column = 0, cell = null;
      for (const c of r.cells) { if (column === at) cell = c; column += c.colSpan; }
      return { sym: r.cells[2]?.querySelector('b')?.textContent, flag: cell ? cell.textContent : null, width: column, cell };
    });
    const traded = heads.indexOf('$ traded'), first = rows[0]?.cell;
    return { tabs: Object.keys(tabs), flashing: Object.keys(tabs).filter((t) => tabs[t]), heads, at, syms: rows.map((r) => r.sym), flags: rows.map((r) => r.flag),
      lined: rows.every((r) => r.width === heads.length), title: first?.title || '',
      look: first && traded >= 0 ? [getComputedStyle(first).fontSize, getComputedStyle(table.rows[1].cells[traded]).fontSize, getComputedStyle(first).color] : [] };
  });
  await page.evaluate(() => jrEodScan('small', 'live'));
  await page.waitForFunction(() => document.querySelector('#jr-eod .cf-flash'), null, { timeout: 15000 });
  let v = await view();
  ok(v.tabs.join('|') === 'Small stocks|Large caps · 2 YES|MAG 7+|ETFs' && v.flashing.length === 1 && v.at < 0, `${tag} only Large caps flashes with the count (STEP 317: MAG 7+ has no call-flow YES any more); Small stocks has no column (${v.tabs.join(' / ')})`);
  await page.evaluate(() => jrEodScan('mag', 'live'));
  await page.waitForFunction(() => [...document.querySelectorAll('#jr-eod-tbl th')].some((t) => t.textContent === 'Today / Open / Close'));
  v = await view();
  ok(v.at < 0 && !v.heads.includes('High call flow') && !(await page.evaluate(() => !!document.querySelector('#jr-eod .cf-yes'))) && v.heads[v.heads.indexOf('Today / Open / Close') - 1] === 'Best time', `${tag} MAG 7+: the Today / Open / Close column replaced High call flow, next to Best time`);
  ok(v.flashing.join() === 'Large caps · 2 YES', `${tag} Large caps keeps flashing while MAG 7+ is open`);
  await page.evaluate(() => jrEodScan('large', 'live'));
  await page.waitForFunction(() => /NOTSCANNED/.test(document.getElementById('jr-eod-tbl')?.textContent || ''));
  v = await view();
  ok(v.look[0] === v.look[1] && v.look[2] !== 'rgb(255, 255, 255)', `${tag} YES is green, same size as $ traded (${v.look.join(' ')})`);
  ok(/calls \(expiry within 7 days\), 2:30–4 PM on 12\/8: \$2\.2M vs puts/.test(v.title) && /Calls ÷ puts: (5\.5×|no puts at all)/.test(v.title) && /\+2% above the open on \d+% of \d+ earlier large-cap YES days|no earlier YES days yet/.test(v.title), `${tag} Large caps tooltip: call $, put $, ratio, past hit rate`);
  ok(v.syms.join() === 'COIN,NOTSCANNED,AAA,BBB' && v.flags.join() === 'YES,YES,,' && v.lined && !v.flashing.length, `${tag} Large caps: YES on top, a YES stock the scan missed is added (${v.syms.join()})`);
  await page.evaluate(() => jrEodScan('small', 'live'));
  ok((await view()).flashing.length === 0, `${tag} opened tabs stay quiet`);
  await page.evaluate(() => jrEodScan('large', 'live'));
  await page.evaluate(() => { const real = Date.now; window.__real = real; Date.now = () => Date.parse('2026-12-10T15:00:30Z'); cfTick(); });
  v = await view();
  ok(v.tabs.join('|') === 'Small stocks|Large caps|MAG 7+|ETFs' && v.flags.every((f) => !f), `${tag} 10:00 AM the next day: flags and counts are cleared`);
  await page.evaluate(() => { Date.now = window.__real; jrEodClose(); });

  // ---- conviction gauge ----
  const gauge = async (rows, move) => {
    trend = move;
    await page.evaluate((r) => { flowData = r; hideHoverPopup(); showHoverPopup('TSLA'); }, rows);
    await page.waitForFunction(() => document.getElementById('spd-TSLA')?.dataset.trend !== undefined && document.getElementById('spd-TSLA')?.dataset.label);
    return page.evaluate(() => ({ pct: document.getElementById('spd-TSLA').dataset.pct, label: document.getElementById('spd-TSLA').dataset.label, inputs: document.getElementById('spd-inputs-TSLA').textContent.replace(/\s+/g, ' ') }));
  };
  const t = (cp, premium, day = '2026-12-08', i = 0) => ({ symbol: 'TSLA', cp, premium, trading_date: day, time: 't' + i, strike: '1', expiry: '12/11/2026', size: '1', flag: 'S', spread: 'At Ask' });
  let g = await gauge([t('Call', '$40M'), t('Call', '$10M', '2026-12-07', 1)], -18);
  ok(g.pct === '95' && g.label === 'MIXED', `${tag} gauge: calls only is capped at 95%, and MIXED when the price fell (${g.pct}% ${g.label})`);
  ok(/Calls \$50\.0M · Puts \$0 · 5-day price -18\.0%/.test(g.inputs), `${tag} gauge shows its inputs (${g.inputs})`);
  g = await gauge([t('Call', '$40M')], 6);
  ok(g.pct === '95' && g.label === 'BULLISH', `${tag} gauge: flow and price agree → BULLISH`);
  g = await gauge([t('Call', '$1M', '2026-12-08', 1), t('Call', '$1M', '2026-12-08', 2), t('Call', '$1M', '2026-12-08', 3), t('Put', '$7M', '2026-12-08', 4)], -3);
  ok(g.pct === '30' && g.label === 'BEARISH', `${tag} gauge weighs dollars, not trades: 3 calls of $1M vs 1 put of $7M → ${g.pct}% ${g.label}`);
  g = await gauge([t('Put', '$9M')], 4);
  ok(g.pct === '5' && g.label === 'MIXED', `${tag} gauge: puts only stops at 5%, MIXED when the price rose`);
  g = await gauge([...['02', '03', '04', '07', '08'].map((d, i) => t('Put', '$1M', `2026-12-${d}`, i)), t('Call', '$90M', '2026-11-20', 9)], -2);
  ok(g.pct === '5', `${tag} gauge uses the last 5 flow days only`);
  await page.evaluate(() => hideHoverPopup());

  // ---- the pop-up opens at once ----
  Object.assign(slow, { single_pattern: 3000, sp_opt_spread: 1500, sp_news: 3000, sp_compare_rows: 6000 });
  await page.evaluate(() => { flowData = []; _spRows = null; _spSpr = {};   /* the Scan window box may already have loaded the Single Pattern rows; this test is about the slow first load */ const box = document.createElement('div'); box.id = 'tst-ico'; box.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99999;'; box.innerHTML = _wlSymBtns('ABC'); document.body.appendChild(box); });
  const started = Date.now();
  await page.click('#tst-ico [title="Single Pattern"]');
  await page.waitForSelector('#sp-pop-trade', { state: 'visible', timeout: 2000 });
  const took = Date.now() - started;
  const early = await page.evaluate(() => ({ trade: document.getElementById('sp-pop-trade').textContent, spread: document.getElementById('sp-pop-spread').textContent, shown: getComputedStyle(document.getElementById('hover-popup')).display }));
  ok(took < 1000 && early.shown === 'block' && early.trade === 'loading…' && early.spread === 'loading…', `${tag} pop-up open in ${took} ms with slow data, each part says loading…`);
  await page.waitForFunction(() => /SPREAD/.test(document.getElementById('sp-pop-spread').textContent), null, { timeout: 5000 });
  ok(await page.evaluate(() => document.getElementById('sp-pop-trade').textContent === 'loading…'), `${tag} the spread fills in on its own while the trade is still loading`);
  await page.waitForFunction(() => /ENTRY/.test(document.getElementById('sp-pop-trade').textContent), null, { timeout: 5000 });
  ok(await page.evaluate(() => /41/.test(document.getElementById('sp-pop-rsi').textContent) && getComputedStyle(document.getElementById('hover-popup')).display === 'block'), `${tag} trade and RSI fill in when they arrive; the pop-up stays open`);
  for (const key of Object.keys(slow)) delete slow[key];

  // ---- freehand ----
  if (label === 'desktop') {
    await page.evaluate(() => { hideHoverPopup(); document.getElementById('tst-ico').remove(); jcOpenFull('ZZZ'); });
    await page.waitForFunction(() => JC.full && JC.full.cs && JC.full.canvas, null, { timeout: 30000 });
    await page.waitForTimeout(600);
    const box = await page.evaluate(() => {
      const H = JC.full, n = H.times.length;
      H.ch.timeScale().setVisibleLogicalRange({ from: n - 12, to: n + 12 });   // wide candles, half of the view right of the last one
      if (JC.tool !== 'pen') jcTool('pen');
      const r = H.canvas.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    await page.waitForTimeout(300);
    const draw = async (from, to, shift, via) => {
      await page.mouse.move(box.x + from[0], box.y + from[1]);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.down();
      if (via) await page.mouse.move(box.x + via[0], box.y + via[1], { steps: 15 });
      await page.mouse.move(box.x + to[0], box.y + to[1], { steps: 60 });
      await page.mouse.up();
      if (shift) await page.keyboard.up('Shift');
      return page.evaluate(({ a, b }) => {
        const H = JC.full, d = JC.draw[H.sym].at(-1), pts = d.pts.map((q) => jcXY(H, q)), dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
        const off = Math.max(...pts.map((p) => Math.abs(dy * (p.x - a[0]) - dx * (p.y - a[1])) / len));
        return { type: d.type, n: pts.length, off, first: [pts[0].x, pts[0].y], last: [pts.at(-1).x, pts.at(-1).y], slot: jcAxis(H).w };
      }, { a: from, b: to });
    };
    const from = [Math.round(box.w * 0.2), Math.round(box.h * 0.65)], to = [Math.round(box.w * 0.8), Math.round(box.h * 0.2)];
    const free = await draw(from, to);
    ok(free.type === 'pen' && free.slot > 15 && free.n > 40 && free.off < 1.5, `${tag} freehand diagonal has no steps, also right of the last candle (${free.n} points, at most ${free.off.toFixed(2)} px off, candle ${Math.round(free.slot)} px wide)`);
    const straight = await draw(from, to, true, [Math.round(box.w * 0.7), Math.round(box.h * 0.7)]);
    const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.5;
    ok(straight.n === 2 && near(straight.first, from) && near(straight.last, to), `${tag} Shift = one straight line from start to end, whatever the mouse did (${straight.n} points)`);
  }
  ok(!errors.length, `${tag} no page errors ${errors.join('; ')}`);
  await browser.close();
}
srv.close();
process.exit(fails ? 1 : 0);
