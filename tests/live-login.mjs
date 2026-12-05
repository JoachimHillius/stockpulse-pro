// One-time: opens a browser window, you log in yourself, and the signed-in session is saved for live-check.mjs.
// Your password is never read or stored by this script.
import fs from 'node:fs';
import { chromium } from 'playwright';
import { SITE, DIR, SESSION_FILE } from './lib/live.mjs';

fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const browser = await chromium.launch({ headless: false });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } }), page = await context.newPage();
  await page.goto(SITE);
  console.log('Log in in the browser window that just opened. It closes by itself once you are in (10 minutes max).');
  await page.waitForFunction(() => localStorage.getItem('sp-auth') && !document.getElementById('spa-gate'), null, { timeout: 600000 });
  await page.waitForTimeout(1500);
  await context.storageState({ path: SESSION_FILE });
  fs.chmodSync(SESSION_FILE, 0o600);
  console.log('Saved. You can now run: node tests/live-check.mjs');
} catch {
  console.log('Login not completed — nothing was saved.');
  process.exitCode = 1;
} finally {
  await browser.close();
}
