// Meter colours: up strong green · up weak blue · flat yellow · down weak orange · down strong red · 6+ purple —
// the same from the database (Telegram) and the page. Made-up stocks, fixed clock, no real database.
// The in-memory Postgres (PGlite) is not a project dependency: it is used from tests/node_modules or the npm cache when present.
import { chromium, webkit, APP_FILE } from '../lib/harness.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { meterSquares } from '../../supabase/functions/_shared/meter.js';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const migration = read('supabase/migrations/20261220_meter_colors.sql'), fastScan = read('supabase/functions/fast-scan/index.ts');
ok(!/Bearer [A-Za-z0-9]{8}|eyJ|https:\/\/[a-z0-9]{10,}\.supabase/.test(migration) && !/^\s*grant\b/im.test(migration), 'migration: no key or address written in it, nothing granted');
ok(/await meterSquares\(supa,/.test(fastScan) && !/'(🟩|🟨|🟦|🟪)+'/u.test(fastScan), 'fast-scan takes its runner squares from the database, none of its own');

// name, level, strong, expected
const CASES = [['strong up', 2, true, '🟩🟩'], ['weak up', 2, false, '🟦🟦'], ['flat', 0, false, '🟨'], ['weak down', -2, false, '🟧🟧'],
  ['strong down', -2, true, '🟥🟥'], ['6+ up', 6, true, '🟪🟪🟪🟪🟪'], ['6+ down', -6, false, '🟪🟪🟪🟪🟪']];

const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find((f) => fs.existsSync(f));
if (!found) console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)');
else {
  const { PGlite } = await import(pathToFileURL(found).href);
  const db = new PGlite();
  // stand-ins for the live functions, closed the way the access rules leave them
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create function public.sp_meter_sq(p_n integer, p_strong boolean, p_up boolean) returns text language sql immutable as $f$ select repeat('x', p_n) $f$;
    create function public.meter_check() returns text language plpgsql security definer set search_path to 'public' as $function$
    declare r record; txt text; strong boolean := false;
    begin
      select 'FLATCO'::text as symbol into r;
      txt := '⬜ <b>' || r.symbol || '</b> back near the previous close';
      return txt;
    end $function$;
    revoke all on function public.meter_check() from public, anon, authenticated;
    grant execute on function public.meter_check() to service_role;
    revoke all on function public.sp_meter_sq(integer, boolean, boolean) from public, anon;
  `);
  const acl = async () => JSON.stringify((await db.query("select proname, proacl::text, prosecdef from pg_proc where proname in ('meter_check','sp_meter_sq') order by 1")).rows);
  const before = await acl();
  await db.exec(migration); await db.exec(migration);
  ok(await acl() === before, 'access rules are exactly as before the migration (run twice)');
  const sq = async (n, strong, up) => (await db.query('select sp_meter_sq($1, $2, $3) s', [n, strong, up])).rows[0].s;
  for (const [name, level, strong, want] of CASES) {
    const got = await sq(Math.abs(level), strong, level >= 0);
    ok(got === want, `Telegram ${name} → ${want} (${got})`);
  }
  const flat = (await db.query('select meter_check() t')).rows[0].t;
  ok(flat === '🟨 <b>FLATCO</b> back near the previous close', `Telegram flat message starts with 🟨 (${flat})`);
  const supa = { rpc: async (name, a) => ({ data: name === 'sp_meter_sq' ? await sq(a.p_n, a.p_strong, a.p_up) : null, error: null }) };
  ok(await meterSquares(supa, 1, false) === '🟦' && await meterSquares(supa, 3, true) === '🟩🟩🟩', 'runner label: weak 🟦, strong 🟩');
  ok(await meterSquares({ rpc: async () => ({ data: null, error: { message: 'down' } }) }, 2, true) === '', 'runner label: a failed lookup leaves the squares out, the alert still goes');
}

const html = fs.readFileSync(APP_FILE);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0);
const ME = { role: 'admin', first_name: 'Test', last_name: 'T', username: 'tester', status: 'active', users_open: true, welcomed_at: '2026-01-01T00:00:00Z', features: { all: true } };
const SESSION = { access_token: 'test-token-not-real', refresh_token: 'test-refresh-not-real', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'tester@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };

for (const [bt, bn] of [[chromium, 'chromium'], [webkit, 'webkit']]) {
  const browser = await bt.launch(), ctx = await browser.newContext(), errs = [];
  await ctx.addInitScript((s) => { localStorage.setItem('sp-auth', JSON.stringify(s)); }, SESSION);
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname.includes('finnhub') || u.hostname.includes('yahoo')) return route.fulfill({ json: [] });
    if (!u.hostname.endsWith('supabase.co')) return route.continue();
    return route.fulfill({ json: u.pathname.endsWith('/rpc/sp_me') ? ME : u.pathname.includes('/functions/v1/') ? {} : [] });
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`http://localhost:${srv.address().port}/`);
  await page.waitForFunction(() => typeof wmSquares === 'function' && !document.getElementById('spa-gate'), null, { timeout: 20000 });
  const r = await page.evaluate((cases) => {
    const text = (h) => { const d = document.createElement('div'); d.innerHTML = h; return d; };
    const marks = (level, strong) => { WM.map.set('ZZZ', { meter_level: level, meter_strong: strong }); const el = text(wmMarks('ZZZ')).querySelector('.wm-meter'); return [el.textContent, el.title]; };
    JR.eod = { sel: new Set(), kind: 'mlive', tab: 'mag', mode: { mag: 'live' } }; JR.watch = [];
    const scanRow = (level, rv) => text(`<table>${jrEodRowHtml({ symbol: 'ZZZ', close: 100, chg: 1, level, rv, step: 1, score: 1 }, 0, { live: true, mag: true })}</table>`).querySelectorAll('td')[5].textContent.trim();
    const parse = (t) => tgParse({ text: t, created_at: new Date().toISOString() })[0]?.meter?.sq;
    return {
      wm: cases.map(([, level, strong]) => marks(level, strong)[0]),
      scan: cases.map(([, level, strong]) => scanRow(level, strong ? 1.4 : 0.5)),
      flatTip: marks(0, false)[1],
      legend: ['up_s', 'up_w', 'flat', 'dn_w', 'dn_s', 'top'].map((k) => LG_ITEMS[k].s).join(''),
      parsed: ['🟦🟦 <b>ZZZ +2.5%</b> · $10.00  🟦', '🟨 <b>ZZZ</b> back near the previous close · +0.3% · $10.00', '🟨🟨 <b>ZZZ +2.5%</b> · $10.00', '⬜ <b>ZZZ</b> back near the previous close · +0.3% · $10.00',
        '🟦\n<b>🔥 RUNNER ZZZ · $1.00 · +42% today</b>', '🟧🟧 <b>ZZZ -2.5%</b> · $10.00'].map(parse),
    };
  }, CASES);
  CASES.forEach(([name, , , want], i) => ok(r.wm[i] === want && r.scan[i].replace(/ flat$/, '') === want, `${bn} page ${name} → ${want} (list ${r.wm[i]}, MAG 7+ scan ${r.scan[i]})`));
  ok(/^Meter flat/.test(r.flatTip), `${bn} flat hover says flat (${r.flatTip})`);
  ok(r.legend === '🟩🟦🟨🟧🟥🟪', `${bn} legend shows the new colours (${r.legend})`);
  ok(r.parsed.join() === '🟦🟦,🟨,🟦🟦,🟨,🟦,🟧🟧', `${bn} Telegram page reads new and older messages in the new colours (${r.parsed.join()})`);
  ok(!errs.length, `${bn} no page errors ${errs.join('; ')}`);
  await browser.close();
}
srv.close();
process.exit(fails ? 1 : 0);
