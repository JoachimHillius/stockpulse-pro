// After a deploy: opens the live site with your saved login and only looks. One line:
// "Live check: PASSED" or "Live check: FAILED — …".
// READ-ONLY is enforced on the network, not just by not clicking: every request that could write is answered
// here with an empty reply and never reaches the server.
import fs from 'node:fs';
import { SITE, SESSION_FILE, CONFIG_FILE, LOGIN_COMMAND } from './lib/live.mjs';

const problems = [];
const finish = () => {
  console.log(problems.length ? `Live check: FAILED — ${problems.join('; ')}` : 'Live check: PASSED');
  process.exit(problems.length ? 1 : 0);
};
if (!fs.existsSync(SESSION_FILE)) { problems.push(`no saved login. Create it once with: ${LOGIN_COMMAND}`); finish(); }

// database functions that only read
const READ_RPC = /^(get_\w+|sp_me|sp_watch_marks|sp_phase_get|sp_starter_get|sp_volumes|sp_vol10|sp_vol_chg|sp_options_flow|sp_compare_rows|sp_5050_chart|jr_quotes|jr_last5|jr_symbol_search|tg_feed|tg_vol|tg_vol_hist|ticker_brief|coil_setups|current_feed|pattern_history_\w+|list_options_snapshots)$/;
const config = { date: '2026-12-04', grouped: null, ...(fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {}) };

let browser, step = 'starting';
try {
  const { chromium } = await import('playwright');
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, storageState: SESSION_FILE, serviceWorkers: 'block' });
  let scans = 0;
  await context.route('**/*', route => {
    const request = route.request(), method = request.method(), url = new URL(request.url());
    if (/\/rpc\/jr_(eod|live|big_live)_scan$/.test(url.pathname)) { scans++; return route.fulfill({ json: [] }); }
    if (['GET', 'HEAD', 'OPTIONS'].includes(method) && !url.pathname.includes('/functions/v1/')) return route.continue();
    const allowed = url.hostname.endsWith('supabase.co')
      && (url.pathname === '/auth/v1/token' || (url.pathname.startsWith('/rest/v1/rpc/') && READ_RPC.test(url.pathname.split('/').pop())));
    return allowed ? route.continue() : route.fulfill({ json: url.pathname.includes('/functions/v1/') ? {} : [] });
  });
  const page = await context.newPage();
  const errors = [];
  // error text only, never URLs with query strings: they can carry keys
  const clean = text => String(text).replace(/https?:\/\/[^\s'")]+/g, u => u.split('?')[0]).slice(0, 140);
  page.on('pageerror', e => errors.push(clean(e.message)));
  page.on('console', m => { if (m.type() === 'error') errors.push(clean(m.text())); });

  step = 'page load';
  await page.goto(SITE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => typeof jrEodScan === 'function' && !document.getElementById('spa-gate'), null, { timeout: 30000 })
    .catch(() => { throw new Error(`not signed in. Log in again with: ${LOGIN_COMMAND}`); });
  // the refresh token changes when used: keep the new one for next time
  const keep = async () => { await context.storageState({ path: SESSION_FILE }); fs.chmodSync(SESSION_FILE, 0o600); };
  await keep();
  await page.waitForTimeout(4000);
  if (errors.length) problems.push(`console errors on load: ${[...new Set(errors)].slice(0, 3).join(' | ')}`);

  step = 'Journal';
  await page.evaluate(() => { JR.tab = 'today'; goPage('journal', null); });
  await page.waitForFunction(() => JR.loaded, null, { timeout: 30000 });
  await page.evaluate(date => { JR.d = date; jrRender(); }, config.date);
  await page.waitForTimeout(1000);
  const journal = await page.evaluate(() => ({
    cards: document.querySelectorAll('#jr-root [id^="jr-card-"]').length,
    groups: [...document.querySelectorAll('.jr-grp-hd')].map(h => h.firstElementChild?.textContent.trim()),
  }));
  if (!journal.cards) problems.push(`Journal ${config.date} shows no trades`);
  else if (config.grouped ? !journal.groups.includes(config.grouped) : !journal.groups.length)
    problems.push(`Journal ${config.date}: ${config.grouped || 'same-ticker trades'} not grouped`);

  step = 'Scan window';
  scans = 0;
  await page.evaluate(() => jrEodScan('small', 'close'));
  await page.waitForFunction(() => /Scanned \d/.test(document.querySelector('#jr-eod h3')?.textContent || ''), null, { timeout: 20000 })
    .catch(() => problems.push('Scan window does not show "Scanned …"'));
  if (scans) problems.push('Scan window scanned on opening');
  await page.evaluate(() => jrEodClose());

  step = 'chart';
  await page.evaluate(() => jcOpenFull('SPY'));
  for (const title of ['News', 'Single Pattern']) {
    await page.locator(`#jc-full .jc-symbtn[title="${title}"]`).first().waitFor({ state: 'visible', timeout: 20000 })
      .catch(() => problems.push(`chart has no ${title} button`));
  }
  await keep();
} catch (e) {
  problems.push(`${step}: ${String(e.message).split('\n')[0].slice(0, 160)}`);
} finally {
  await browser?.close();
}
finish();
