// The Small / Large size rule: the real migration in an in-memory Postgres (made-up stocks, fixed clock), and the Scan window showing it.
// The in-memory Postgres (PGlite) is not a project dependency: it is used from tests/node_modules or the npm cache when present.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const migration = fs.readFileSync(new URL('../../supabase/migrations/20261223_size_tier.sql', import.meta.url), 'utf8');
const app = fs.readFileSync(APP_FILE, 'utf8');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(migration), 'no key or project address written in the migration');
ok(!/shares_out|symbol_float|100000000|1e8/.test(app.slice(app.indexOf('// "BOTH" chip'), app.indexOf('function jrEodRowHtml'))), 'the page holds no copy of the rule — it only shows what the database says');

const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find((f) => fs.existsSync(f));
if (!found) console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)');
else {
  const fixed = (sql) => sql.replaceAll('now()', 'test.now()');
  const { PGlite } = await import(pathToFileURL(found).href);
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema test;
    create function test.now() returns timestamptz language sql stable as $f$ select current_setting('test.now')::timestamptz $f$;
    create table price_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, market_state text, ext_price numeric, ext_change_pct numeric, updated_at timestamptz, quote_date date);
    create table market_live (symbol text primary key, price numeric, change_pct numeric, prev_close numeric, volume bigint, avg_vol10 bigint, market_state text, ext_price numeric, ext_change_pct numeric, updated_at timestamptz);
    create table price_history (symbol text, trading_date date, close numeric, volume bigint);
    create table vol_accum (symbol text, d date, today_vol bigint, pre_vol bigint, prev_vol bigint, updated_at timestamptz);
    create table fast_session (symbol text, d date, hi numeric, lo numeric);
    create table runner_alerts (symbol text, d date);
    create table fast_alerts (symbol text, at timestamptz, kind text);
    create table phase_runners (symbol text, ig_d date);
    create table symbol_float (symbol text, float_shares numeric, shares_out numeric);
    create table phase_cache (symbol text, line text);
    create table sp_compare (symbol text, list text);
    create table mag_steps (symbol text, step numeric);
    create table meter_state (symbol text, d date, kind text, level int);
    create function sp_vol_frac(timestamptz) returns numeric language sql as $f$ select 1::numeric $f$;
    create function sp_avgvol20(text) returns numeric language sql as $f$ select 1000000::numeric $f$;
    create function sp_meter_odds(text, int, numeric) returns int language sql as $f$ select 50 $f$;
    create function sp_quote_ok(text, text, numeric, numeric, date) returns boolean language sql as $f$ select true $f$;
    create function sp_is_trading_day(p_d date) returns boolean language sql stable as $f$ select extract(isodow from p_d) < 6 and p_d <> date '2026-12-25' $f$;
  `);
  await db.exec(fixed(migration));
  await db.exec(fixed(migration));
  ok(true, 'migration applies, and a second run is harmless');

  const at = (iso) => db.exec(`set test.now = '${iso}'`);
  await at('2026-12-09T17:00:00Z');   // Wednesday 12:00 New York
  const days = [];   // the 9 trading days before Wednesday 12/9, oldest first
  for (let d = new Date('2026-12-09T12:00:00Z'); days.length < 9;) { d.setUTCDate(d.getUTCDate() - 1); if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10)); }
  // a stock: today's price, shares, the 9 earlier closes (oldest first, or nothing)
  const stock = async (symbol, px, shares, closes = [], extra = {}) => {
    await db.query(`insert into price_live values ($1,$2,$3,$4,$5,'REGULAR',null,null, test.now() - interval '1 minute', '2026-12-09')`, [symbol, px, extra.chg ?? 6, px / 1.06, extra.volume ?? 5e7]);
    if (shares != null) await db.query('insert into symbol_float values ($1,null,$2)', [symbol, shares]);
    for (const [i, c] of closes.entries()) await db.query('insert into price_history values ($1,$2,$3,1000000)', [symbol, days[days.length - closes.length + i], c]);
  };
  const run = async (symbol) => (await db.query('select sp_size_tier($1) tier', [symbol])).rows[0].tier;
  const lows = Array(9).fill(2), highs = Array(9).fill(15);
  // closes with the 5-in-a-row window ending `ago` trading days before today (the other days are $5)
  const streakEndedAgo = (ago) => Array.from({ length: 9 }, (_, i) => (i + 1 >= 10 - ago - 4 && i + 1 <= 10 - ago ? 15 : 5));

  // ---- the four BOTH rules and the two "only" cases ----
  await stock('LAES', 3.25, 224560816, lows);
  ok(await run('LAES') === 'both', 'a) under $10 with a $730M market cap → both (LAES at $3.25)');
  await stock('CAP100', 5, 20e6, lows); await stock('CAP99', 5, 19999999.8, lows);
  ok(await run('CAP100') === 'both' && await run('CAP99') === 'small', 'a) edge: exactly $100M market cap → both, one dollar less → small only');
  await stock('SMALLY', 3, 10e6, lows);
  ok(await run('SMALLY') === 'small', 'small only: under $10 and under $100M');
  await stock('YSXT', 11.84, 26705175, [2.08, 1.9, 1.5, 1.4, 1.39, 1.39, 1.39, 1.24, 0.53]);
  ok(await run('YSXT') === 'both', 'b) over $10 today after $2.08 → both (YSXT at $11.84, $316M)');
  await stock('FIFTH', 10, 50e6, [15, 15, 15, 15, 15, 15, 15, 15, 15]);   // $10.00 exactly, all earlier closes $10+
  ok(await run('FIFTH') === 'large', 'b) edge: $10.00 today after 4 closes at $10+ is the 5th day → large only');
  await stock('FOURTH', 10, 50e6, [15, 15, 15, 15, 15, 15, 15, 9.99, 15]);   // one close of $9.99 within the last 4
  ok(await run('FOURTH') === 'both', 'b) edge: a $9.99 close among the last 4 → still both');
  await stock('NINEISH', 9.99, 50e6, highs);
  ok(await run('NINEISH') === 'both', 'c) $9.99 today after 5+ closes at $10+ → both, whatever the market cap');
  await stock('DRIP', 12, 5e6, highs);
  ok(await run('DRIP') === 'both', 'd) over $10 with a $60M market cap → both');
  await stock('D100', 10, 10e6, highs); await stock('D99', 10, 9999999, highs);
  ok(await run('D100') === 'large' && await run('D99') === 'both', 'd) edge: $100M market cap at $10 → large only, $99,999,990 → both');
  await stock('BIGONE', 50, 10e6, highs);
  ok(await run('BIGONE') === 'large', 'large only: $10+, 5 closes in a row, $500M market cap');
  for (const [ago, want] of [[1, 'both'], [5, 'both'], [0, 'small']]) {
    const closes = ago ? streakEndedAgo(ago) : [5, 5, 5, 5, 15, 15, 15, 15, 5];   // 0: only 4 in a row → never was large
    await stock('C' + ago, 9, 5e6, closes);
    ok(await run('C' + ago) === want, `c) ${ago ? `it had 5 closes at $10+ as of ${ago} trading day${ago > 1 ? 's' : ''} ago → ${want}` : 'only 4 closes at $10+ in a row → never was large → small only'}`);
  }
  // ---- no share count, and no history ----
  await stock('NOSH3', 9.99, null, highs); await stock('NOSH10', 10, null, lows);
  ok(await run('NOSH3') === 'small' && await run('NOSH10') === 'large', 'no shares_out → price only: $9.99 small, $10.00 large (history ignored)');
  await stock('NOHIST', 200, 1e9);
  ok(await run('NOHIST') === 'large', 'a big stock with no daily closes stored is large, not "both"');
  // ---- the weekend: Friday\'s close is the live price and must not count twice ----
  await at('2026-12-12T17:00:00Z');   // Saturday
  const fri = '2026-12-11';
  await db.query("insert into price_live values ('WKND', 12, 0, 12, 1e6, 'CLOSED', null, null, test.now() - interval '20 hours', '2026-12-11')");
  await db.query("insert into symbol_float values ('WKND', null, 50e6)");
  for (const [d, c] of [['2026-12-07', 5], ['2026-12-08', 12], ['2026-12-09', 12], ['2026-12-10', 12], [fri, 12]]) await db.query("insert into price_history values ('WKND', $1, $2, 1)", [d, c]);
  ok(await run('WKND') === 'both', 'weekend: Friday counts once (a $5 close on Monday is still among the last 5) → both');
  await at('2026-12-09T17:00:00Z');

  const as = async (role, sql) => { await db.exec('set role ' + role); try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec('reset role'); } };
  // ---- the text the chip shows ----
  const why = async (s) => (await db.query('select tier, why from sp_size_tiers($1)', [[s]])).rows[0];
  ok((await why('LAES')).why === '$730M market cap, under $10', `why a): "${(await why('LAES')).why}"`);
  ok((await why('YSXT')).why === 'over $10 for 1 of 5 days', `why b): "${(await why('YSXT')).why}"`);
  ok(/^was over \$10 for 5 days in a row, 1 trading day ago$/.test((await why('C1')).why) && /5 trading days ago/.test((await why('C5')).why), 'why c)');
  ok((await why('DRIP')).why === 'over $10, but only $60M market cap (under $100M)', 'why d)');
  ok((await db.query("select count(*)::int n from sp_size_tiers(array['LAES','YSXT','NOPE'])")).rows[0].n === 3, 'one call answers a whole list of symbols');
  // as of an earlier day: that day's close and the closes before it
  await db.query("insert into price_history values ('ASOF', $1, 14, 1)", [days[8]]);
  for (const d of days.slice(0, 8)) await db.query("insert into price_history values ('ASOF', $1, 3, 1)", [d]);
  await db.query("insert into symbol_float values ('ASOF', null, 20e6)");
  ok((await db.query("select tier from sp_size_tiers(array['ASOF'], $1::date)", [days[8]])).rows[0].tier === 'both', 'as of a past day: that day\'s close counts as the price');

  // ---- market cap and float beside the tickers: same price × shares as the size rule ----
  await db.query("insert into symbol_float values ('FLT', 215000000, 400000000)");
  await db.query("insert into price_live values ('FLT', 2, 0, 2, 1, 'REGULAR', null, null, test.now() - interval '1 minute', '2026-12-09')");
  await db.query("insert into price_history values ('OLDONLY', '2026-12-08', 4, 1)"); await db.query("insert into symbol_float values ('OLDONLY', null, 1000000)");
  const mf = Object.fromEntries((await db.query("select * from sp_mcap_float(array['FLT','LAES','OLDONLY','NOSUCH'])")).rows.map((r) => [r.symbol, r]));
  ok(+mf.FLT.mcap === 800000000 && +mf.FLT.float_shares === 215000000, 'market cap and float: price × shares_out, and float_shares');
  ok(+mf.LAES.mcap === +(await db.query("select mcap from sp_size_tiers(array['LAES'])")).rows[0].mcap && mf.LAES.float_shares === null, 'same market cap as the size rule uses; no float on file → null');
  ok(+mf.OLDONLY.mcap === 4000000 && mf.NOSUCH.mcap === null && mf.NOSUCH.float_shares === null, 'no live quote → last stored close; unknown stock → nulls (the page shows nothing)');
  ok((await as('anon', "select * from sp_mcap_float(array['FLT'])")).error && (await as('authenticated', "select * from sp_mcap_float(array['FLT'])")).rows?.length === 1, 'only signed-in users can ask for market cap and float');

  // ---- the two Live scans ----
  await db.exec('delete from price_live; delete from price_history; delete from symbol_float');
  await db.exec("insert into sp_compare values ('MAGX', 'mag7')");
  await stock('SMALLONLY', 3, 10e6, lows); await stock('BOTHAAA', 3.25, 224560816, lows); await stock('BOTHBBB', 11.84, 26705175, lows);
  await stock('LARGEONLY', 50, 10e6, highs); await stock('MAGX', 3, 1e6, lows, { chg: 0 });
  await stock('QUIETSMALL', 3, 10e6, lows, { chg: 1 }); await stock('THINSMALL', 3, 10e6, lows, { volume: 1000 });
  const small = async (args = 'p_n => 500, p_chg_mode => $$up$$, p_chg => 5, p_min_dollars => 1000000') => (await db.query(`select symbol from jr_live_scan(${args}) order by symbol`)).rows.map((r) => r.symbol).join();
  const large = async (list = 'large') => (await db.query(`select symbol from jr_big_live_scan('${list}', 500, 0.10, null, 'both', 2, 5000000) order by symbol`)).rows.map((r) => r.symbol).join();
  ok(await small() === 'BOTHAAA,BOTHBBB,SMALLONLY', `Small stocks (Live): small + both, no large (${await small()})`);
  ok(await large() === 'BOTHAAA,BOTHBBB,LARGEONLY', `Large caps (Live): large + both, no small (${await large()})`);
  ok(!(await small()).includes('QUIETSMALL') && !(await small()).includes('THINSMALL'), 'the % change and $ traded filters still apply');
  ok((await large('mag')).includes('MAGX'), 'MAG 7+ is not touched: it lists its stocks whatever their size');
  ok((await small('p_n => 500, p_syms => array[$$LARGEONLY$$], p_chg_mode => $$any$$')) === 'LARGEONLY', 'Scan tickers (a list of symbols) is not filtered by size');
  ok(await small('p_n => 500, p_min_px => 0.10, p_max_px => 20, p_chg_mode => $$up$$, p_chg => 5, p_min_dollars => 1000000') === 'BOTHAAA,BOTHBBB,SMALLONLY', 'an older page that still sends a price band keeps working (the band is ignored)');
  ok((await db.query("select count(*)::int n from sp_size_tiers()")).rows[0].n === 7, 'no list given = every stock with a quote');

  // ---- who may call what ----
  ok((await as('authenticated', "select * from sp_size_tiers(array['LAES'])")).rows?.length === 1 && (await as('authenticated', "select sp_size_tier('LAES')")).rows?.length === 1, 'signed-in users can ask for the tier');
  ok((await as('anon', "select * from sp_size_tiers(array['LAES'])")).error && (await as('anon', "select sp_size_tier('LAES')")).error, 'a visitor who is not signed in cannot');
  ok((await as('authenticated', "select * from sp_size_tier_calc(5, 1, null)")).error && (await as('authenticated', "select sp_live_px('LAES')")).error, 'the inner helpers are not open to the page');
  ok((await db.query("select * from sp_size_tier_calc(null, 1, null)")).rows[0].tier === null, 'no price → no tier');
}

// ════ the Scan window ════
const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const APP = `http://localhost:${srv.address().port}/`;
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
const row = (symbol, close, extra = {}) => ({ symbol, close, chg: 8, vol: 1e6, rv: 2, dollars: 5e6, cl: 0.9, runner: 0, spikes: 0, score: 30, d: '2026-12-09', sess: 'regular', level: 1, step: 1, ...extra });
const TIERS = { LAES: { symbol: 'LAES', tier: 'both', why: '$730M market cap, under $10' }, TINY: { symbol: 'TINY', tier: 'small', why: 'under $10 and $20M market cap' },
  YSXT: { symbol: 'YSXT', tier: 'both', why: 'over $10 for 1 of 5 days' }, BIGCO: { symbol: 'BIGCO', tier: 'large', why: 'over $10 for 5 days in a row, $9.0B market cap' } };
let tierMode = 'ok';
for (const [type, name] of [[chromium, 'chromium'], [webkit, 'webkit']]) for (const [width, height, label] of [[1400, 900, 'desktop'], [390, 844, 'iPhone']]) {
  const tag = `${name} ${label}`, browser = await type.launch(), context = await browser.newContext({ viewport: { width, height } }), errors = [], calls = [];
  await context.addInitScript((s) => { localStorage.setItem('sp-auth', JSON.stringify(s)); localStorage.setItem('sp_live_filters', JSON.stringify({ min: 5, max: 50, mode: 'up', chg: 5, dol: 500000 })); }, SESSION);
  await context.route('**/*', async (route) => {
    const u = new URL(route.request().url()), n = u.pathname.split('/').pop();
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    if (u.pathname.includes('/functions/v1/')) return route.fulfill({ json: {} });
    if (n === 'sp_me') return route.fulfill({ json: ME });
    let body = {}; try { body = route.request().postDataJSON() || {}; } catch (_) {}
    if (u.pathname.includes('/rpc/')) calls.push({ n, body });
    if (n === 'jr_live_scan') return route.fulfill({ json: [row('LAES', 3.3), row('TINY', 1.2)] });
    if (n === 'jr_big_live_scan') return route.fulfill({ json: body.p_list === 'mag' ? [row('NVDA', 150)] : [row('YSXT', 13.26), row('BIGCO', 90)] });
    if (n === 'jr_eod_scan') return route.fulfill({ json: [row('LAES', 3.3), row('YSXT', 13.26)] });
    if (n === 'sp_size_tiers') return tierMode === 'fail' ? route.fulfill({ status: 404, json: { message: 'function not found' } }) : route.fulfill({ json: (body.p_syms || []).map((s) => TIERS[s]).filter(Boolean) });
    return route.fulfill({ status: route.request().method() === 'POST' && !u.pathname.includes('/rpc/') ? 201 : 200, json: [] });
  });
  const page = await context.newPage(); page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(APP);
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  const look = () => page.evaluate(() => ({
    tabs: [...document.querySelectorAll('#jr-eod [data-eod-drag] > button')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
    chips: Object.fromEntries([...document.querySelectorAll('#jr-eod-tbl tr')].slice(1).map((r) => [r.cells[2]?.querySelector('b')?.textContent, r.querySelector('.jr-both')?.title || ''])),
    bar: (document.querySelector('#jr-eod')?.textContent.match(/Price \$|Change|\$ traded|Reset/g) || []).join() }));

  await page.evaluate(() => jrEodScan('small', 'live'));
  await page.waitForSelector('#jr-eod .jr-both');
  let v = await look();
  ok(v.tabs[0] === 'Small stocks under $10 or under $100M' && v.tabs[1] === 'Large caps $10+ and $100M+', `${tag} tab labels: "${v.tabs[0]}" / "${v.tabs[1]}"`);
  ok(v.chips.LAES === 'In both lists: $730M market cap, under $10' && v.chips.TINY === '', `${tag} BOTH chip next to a stock in both lists, with the reason; none on a small-only stock`);
  ok(!/Price \$/.test(v.bar) && /Change/.test(v.bar) && /\$ traded/.test(v.bar) && !/Reset/.test(v.bar), `${tag} the Price boxes are gone, % change and $ traded stay (an old saved price range is ignored)`);
  const sent = calls.find((c) => c.n === 'jr_live_scan').body;
  ok(!('p_min_px' in sent) && !('p_max_px' in sent) && sent.p_chg === 5 && sent.p_min_dollars === 0 && sent.p_min_shares === 1000000, `${tag} the page no longer sends a price band; it sends % change, $ traded (Off) and 1M shares (STEP 257 defaults)`);
  await page.evaluate(() => jrEodScan('large', 'live'));
  await page.waitForSelector('#jr-eod .jr-both');
  v = await look();
  ok(v.chips.YSXT === 'In both lists: over $10 for 1 of 5 days' && v.chips.BIGCO === '', `${tag} Large caps: BOTH chip on YSXT ("over $10 for 1 of 5 days"), none on a large-only stock`);
  const big = calls.find((c) => c.n === 'jr_big_live_scan' && c.body.p_list === 'large').body;
  ok(!('p_min_px' in big) && !('p_max_px' in big) && big.p_chg_mode === 'both', `${tag} Large caps sends no price band either`);
  await page.evaluate(() => jrEodScan('small', 'close'));
  await page.waitForTimeout(500);
  await page.evaluate(() => jrEodScan('large', 'close'));
  await page.waitForTimeout(500);
  v = await look();
  ok(Object.values(v.chips).every((c) => !c) && v.tabs[0].endsWith('$0.10–$20') && v.tabs[1].endsWith('$10+') && !/and \$100M/.test(v.tabs[1]), `${tag} Last close keeps its price split and says so (no chips, "${v.tabs[0]}")`);
  await page.evaluate(() => jrEodScan('mag', 'live'));
  await page.waitForTimeout(400);
  ok(!(await look()).bar.includes('Reset') && !(await page.evaluate(() => !!document.querySelector('#jr-eod .jr-both'))), `${tag} MAG 7+ has no chips`);
  tierMode = 'fail'; await page.evaluate(() => { TIERS.map.clear(); jrEodScan('small', 'live'); });
  await page.waitForTimeout(800);
  ok(!(await page.evaluate(() => !!document.querySelector('#jr-eod .jr-both'))) && !!(await page.evaluate(() => document.getElementById('jr-eod-tbl')?.rows.length > 1)), `${tag} if the size answer cannot be loaded, the list still shows (no chips)`);
  tierMode = 'ok';
  ok(!errors.length, `${tag} no page errors ${errors.join('; ')}`);
  await browser.close();
}
srv.close();
process.exit(fails ? 1 : 0);
