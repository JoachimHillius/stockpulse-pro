// Playwright browsers with the same fixed time and timezone as the test process (see freeze.mjs).
import { chromium as realChromium, webkit as realWebkit } from 'playwright';
export { devices } from 'playwright';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { OFFSET, OWN_CLOCK, shiftClock } from './freeze.mjs';

export const APP_FILE = fileURLToPath(new URL('../../index.html', import.meta.url));
export const OUT = fileURLToPath(new URL('../output/', import.meta.url));
fs.mkdirSync(OUT, { recursive: true });

const wrap = type => ({
  launch: async options => {
    const browser = await type.launch(options), make = browser.newContext.bind(browser);
    browser.newContext = async (opts = {}) => {
      const context = await make({ timezoneId: 'America/New_York', ...opts });
      if (!OWN_CLOCK) await context.addInitScript(`(${shiftClock.toString()})(${OFFSET});`);
      return context;
    };
    browser.newPage = async opts => (await browser.newContext(opts)).newPage();
    return browser;
  },
});
export const chromium = wrap(realChromium), webkit = wrap(realWebkit);
