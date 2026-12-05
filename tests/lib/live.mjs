// Shared by live-login.mjs and live-check.mjs. The login lives outside the repo and is never committed.
import os from 'node:os';
import path from 'node:path';

export const SITE = process.env.STOCKPULSE_URL || 'https://propsst.evolutionx4u.com';
export const DIR = path.join(os.homedir(), '.stockpulse');
export const SESSION_FILE = path.join(DIR, 'live-session.json');
export const CONFIG_FILE = path.join(DIR, 'live-check.json');   // optional: { "date": "YYYY-MM-DD", "grouped": "TICKER" }
export const LOGIN_COMMAND = 'cd tests && npm run login';
