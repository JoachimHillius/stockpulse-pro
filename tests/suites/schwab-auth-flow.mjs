// STEP 326: the Schwab login in the schwab-auth function — start → callback (valid / wrong / used / old state) → stored, refresh, refused / expired refresh → disconnected + reminder ONCE.
// A fake Schwab server and a fake database stand in; every key, token and address is made up at run time. No order endpoint exists anywhere in this flow.
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true };
  if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true };
  return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
const rnd = () => Math.random().toString(36).slice(2, 12);
const ENV = { SUPABASE_URL: 'http://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'svc-' + rnd(), SUPABASE_ANON_KEY: 'anon-' + rnd(), CRON_SECRET: 'cron-' + rnd(),
  SCHWAB_CLIENT_ID: 'cid-' + rnd(), SCHWAB_CLIENT_SECRET: 'csec-' + rnd(), SCHWAB_CALLBACK_URL: 'http://site.invalid/schwab-callback', SCHWAB_BASE_URL: 'http://schwab.invalid' };
let handler;
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => ENV[k] } };
const ADMIN = 'admin-' + rnd(), USER = 'user-' + rnd();
const realFetch = globalThis.fetch;
const schwabCalls = []; let tokenReply = null; const telegram = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url === ENV.SUPABASE_URL + '/rest/v1/rpc/sp_is_admin') return Response.json((init.headers?.Authorization || '') === 'Bearer ' + ADMIN);
  if (url === ENV.SUPABASE_URL + '/functions/v1/telegram-outbox') { telegram.push(true); return new Response('{}'); }
  if (url === ENV.SCHWAB_BASE_URL + '/v1/oauth/token') {
    const form = Object.fromEntries(new URLSearchParams(String(init.body)));
    schwabCalls.push({ auth: init.headers?.Authorization, form });
    const r = typeof tokenReply === 'function' ? tokenReply(form) : tokenReply;
    if (r === 'down') throw new TypeError('fetch failed');
    return Response.json(r.body, { status: r.status });
  }
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/schwab-auth/index.ts');
const call = async (body, token = ADMIN, extra = {}) => { const res = await handler(new Request('http://f.invalid', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra }, body: JSON.stringify(body) })); return { status: res.status, json: await res.json().catch(() => null) }; };
const cron = body => call(body, null, { 'x-cron-secret': ENV.CRON_SECRET });
const T = () => DB.tables.schwab_tokens[0], H = 3600_000, now = () => Date.now();
const good = (access, refresh) => ({ status: 200, body: { access_token: access, refresh_token: refresh, expires_in: 1800, token_type: 'Bearer', scope: 'api' } });
DB.tables.schwab_tokens = []; DB.tables.schwab_oauth_state = []; DB.tables.telegram_outbox = []; DB.tables.alarm_events = [];
DB.rpc = { sp_owner: () => 'owner-' + rnd() };

// ---- who may do what ----
let r = await call({ mode: 'start' }, USER);
ok(r.status === 401 || r.status === 403, `a normal user cannot start the login (HTTP ${r.status})`);
r = await call({ mode: 'status' }, null);
ok(r.status === 401, 'no sign-in at all: refused');
r = await cron({ mode: 'start' });
ok(r.status === 403, 'the cron header cannot start a login (admin only)');
r = await call({ mode: 'callback', code: 'c', state: 'a'.repeat(64) }, USER);
ok(r.status !== 200 && !schwabCalls.length, 'a normal user cannot send a callback');

// ---- start ----
r = await call({ mode: 'start' });
const url = new URL(r.json.url), state = url.searchParams.get('state');
ok(r.json.ok && url.origin === ENV.SCHWAB_BASE_URL && url.pathname === '/v1/oauth/authorize' && url.searchParams.get('client_id') === ENV.SCHWAB_CLIENT_ID && url.searchParams.get('redirect_uri') === ENV.SCHWAB_CALLBACK_URL && /^[0-9a-f]{64}$/.test(state), 'start: the login address is built on the server from the keys, with a random state');
ok(!JSON.stringify(r.json).includes(ENV.SCHWAB_CLIENT_SECRET), 'start: the client secret is never in the answer');
ok(DB.tables.schwab_oauth_state.length === 1 && DB.tables.schwab_oauth_state[0].state === state && !DB.tables.schwab_oauth_state[0].used_at, 'start: the state is stored on the server');

// ---- callback: wrong / forged ----
tokenReply = good('acc1', 'ref1');
r = await call({ mode: 'callback', code: 'abc%40', state: 'f'.repeat(64) });
ok(r.json.ok === false && /not valid any more/.test(r.json.error) && !schwabCalls.length && !DB.tables.schwab_tokens.length, 'callback with a wrong state: refused, Schwab is not even asked, nothing stored');
r = await call({ mode: 'callback', code: 'abc', state: 'short' });
ok(r.json.ok === false && !schwabCalls.length, 'callback with a malformed state: refused');
r = await call({ mode: 'callback', state });
ok(r.json.ok === false && /missing/.test(r.json.error) && !schwabCalls.length, 'callback without a code: refused');
// ---- callback: valid ----
r = await call({ mode: 'callback', code: 'the-code@', state });
ok(r.json.ok === true && schwabCalls.length === 1, 'callback with the right state: accepted');
const c0 = schwabCalls[0];
ok(c0.auth === 'Basic ' + btoa(ENV.SCHWAB_CLIENT_ID + ':' + ENV.SCHWAB_CLIENT_SECRET) && c0.form.grant_type === 'authorization_code' && c0.form.code === 'the-code@' && c0.form.redirect_uri === ENV.SCHWAB_CALLBACK_URL, 'the token request: Basic login, grant_type authorization_code, the code and the exact callback address');
ok(T().access_token === 'acc1' && T().refresh_token === 'ref1' && T().connected === true && Math.abs(Date.parse(T().refresh_expires_at) - (now() + 7 * 24 * H)) < 60_000 && Math.abs(Date.parse(T().access_expires_at) - (now() + 1800_000)) < 60_000, 'the tokens are stored: access ~30 min, refresh 7 days');
ok(DB.tables.schwab_oauth_state[0].used_at, 'the state is burned');
r = await call({ mode: 'callback', code: 'the-code@', state });
ok(r.json.ok === false && schwabCalls.length === 1, 'the same state a second time: refused (single use)');
// ---- an old state ----
r = await call({ mode: 'start' }); const oldState = new URL(r.json.url).searchParams.get('state');
DB.tables.schwab_oauth_state.find(x => x.state === oldState).created_at = new Date(now() - 11 * 60_000).toISOString();
r = await call({ mode: 'callback', code: 'x', state: oldState });
ok(r.json.ok === false && schwabCalls.length === 1, 'a state older than 10 minutes: refused');
// ---- Schwab refuses the code ----
r = await call({ mode: 'start' }); const st2 = new URL(r.json.url).searchParams.get('state');
tokenReply = { status: 400, body: { error: 'invalid_grant', error_description: 'secret detail ' + ENV.SCHWAB_CLIENT_SECRET } };
r = await call({ mode: 'callback', code: 'bad', state: st2 });
ok(r.json.ok === false && /Schwab did not accept/.test(r.json.error) && !JSON.stringify(r.json).includes(ENV.SCHWAB_CLIENT_SECRET) && T().access_token === 'acc1', 'Schwab refuses the code: plain words, nothing leaked, the old login is untouched');

// ---- status never shows a token ----
r = await call({ mode: 'status' });
ok(r.json.connected === true && /^6 d \d+ h$/.test(r.json.refresh_left_text) && !/acc1|ref1/.test(JSON.stringify(r.json)), `status: connected, ${r.json.refresh_left_text} left, no token in the answer`);

// ---- refresh ----
schwabCalls.length = 0; tokenReply = good('acc2', 'ref1');
T().access_expires_at = new Date(now() + 20 * 60_000).toISOString();
r = await cron({ mode: 'refresh' });
ok(r.json.ok && r.json.refreshed === false && !schwabCalls.length, 'refresh with 20 minutes left: nothing to do, Schwab not asked');
T().access_expires_at = new Date(now() + 4 * 60_000).toISOString();
const refreshExpiry = T().refresh_expires_at;
r = await cron({ mode: 'refresh' });
ok(r.json.refreshed === true && schwabCalls.length === 1 && schwabCalls[0].form.grant_type === 'refresh_token' && schwabCalls[0].form.refresh_token === 'ref1' && T().access_token === 'acc2', 'refresh with 4 minutes left: a new access token');
ok(T().refresh_expires_at === refreshExpiry && Date.parse(T().access_expires_at) > now() + 25 * 60_000, 'a refresh does not extend the 7 days');
// network problem: still connected, error noted, retry later
T().access_expires_at = new Date(now() + 60_000).toISOString(); tokenReply = 'down';
r = await cron({ mode: 'refresh' });
ok(r.json.refreshed === false && T().connected === true && /could not reach/.test(T().last_error) && !DB.tables.telegram_outbox.length, 'Schwab not reachable: stays connected, error noted, no reminder');
// a new refresh token from Schwab is stored (expiry still the login's)
tokenReply = good('acc3', 'ref2');
r = await cron({ mode: 'refresh' });
ok(T().refresh_token === 'ref2' && T().access_token === 'acc3' && T().last_error === null && T().refresh_expires_at === refreshExpiry, 'a new refresh token is stored, the old expiry kept, the error cleared');

// ---- reminder: under 24 h, once a day ----
T().refresh_expires_at = new Date(now() + 20 * H + 5 * 60_000).toISOString(); T().access_expires_at = new Date(now() + 25 * 60_000).toISOString();
r = await cron({ mode: 'refresh' });
ok(r.json.reminder === 'soon' && DB.tables.telegram_outbox.length === 1 && /Schwab login expires in 20 h — open StockPulse → Settings → Re-login Schwab/.test(DB.tables.telegram_outbox[0].text), `under 24 h: one Telegram (${DB.tables.telegram_outbox[0]?.text})`);
ok(DB.tables.alarm_events.length === 1 && DB.tables.alarm_events[0].to_computer === true && /Re-login Schwab/.test(DB.tables.alarm_events[0].text) && DB.tables.alarm_events[0].say, 'and one computer-voice row for the owner');
await cron({ mode: 'refresh' }); await cron({ mode: 'refresh' });
ok(DB.tables.telegram_outbox.length === 1 && DB.tables.alarm_events.length === 1, 'run again and again the same day: no second reminder');
T().reminder_at = new Date(now() - 21 * H).toISOString();
await cron({ mode: 'refresh' });
ok(DB.tables.telegram_outbox.length === 2, 'a day later: the daily reminder again');

// ---- Schwab refuses the refresh token → disconnected + "expired" once ----
T().access_expires_at = new Date(now() + 60_000).toISOString(); tokenReply = { status: 400, body: { error: 'invalid_grant' } };
r = await cron({ mode: 'refresh' });
ok(r.json.refreshed === false && T().connected === false && T().access_token === null && /log in again/.test(T().last_error) && r.json.reminder === 'expired', 'a refused refresh token: disconnected, access token removed, reminder "expired"');
ok(DB.tables.telegram_outbox.length === 3 && /has expired — open StockPulse → Settings → Re-login Schwab/.test(DB.tables.telegram_outbox[2].text) && DB.tables.alarm_events.length === 3, 'one "expired" Telegram + voice');
const before = DB.tables.telegram_outbox.length, calls = schwabCalls.length;
await cron({ mode: 'refresh' }); await cron({ mode: 'refresh' });
ok(DB.tables.telegram_outbox.length === before && schwabCalls.length === calls, 'disconnected: no more reminders, no more calls to Schwab');
r = await call({ mode: 'status' });
ok(r.json.connected === false && /log in again/.test(r.json.last_error), 'status: not connected, with the reason');
// ---- re-login resets everything ----
r = await call({ mode: 'start' }); const st3 = new URL(r.json.url).searchParams.get('state'); tokenReply = good('acc9', 'ref9');
r = await call({ mode: 'callback', code: 'again', state: st3 });
ok(r.json.ok && T().connected === true && T().reminder_kind === null && T().refresh_token === 'ref9', 'a new login: connected again, reminders reset');

// ---- an expired refresh token (by the clock) is disconnected without asking Schwab ----
DB.tables.telegram_outbox.length = 0; DB.tables.alarm_events.length = 0; schwabCalls.length = 0;
T().refresh_expires_at = new Date(now() - 60_000).toISOString(); T().access_expires_at = new Date(now() - 1000).toISOString();
r = await cron({ mode: 'refresh' });
ok(T().connected === false && !schwabCalls.length && r.json.reminder === 'expired' && DB.tables.telegram_outbox.length === 1, 'refresh token past its time: disconnected, Schwab not asked, one "expired" reminder');
await cron({ mode: 'refresh' });
ok(DB.tables.telegram_outbox.length === 1, 'and only once');
// never connected: silence
DB.tables.schwab_tokens.length = 0; DB.tables.telegram_outbox.length = 0; r = await cron({ mode: 'refresh' });
ok(r.json.ok && DB.tables.telegram_outbox.length === 0, 'never connected: no reminder');
r = await call({ mode: 'status' });
ok(r.json.connected === false && r.json.refresh_expires_at === null, 'status with no login yet: not connected');
// ---- no order code anywhere in the Schwab files ----
const fs = await import('node:fs');
const src = ['_shared/schwab.ts', 'schwab-auth/index.ts'].map(f => fs.readFileSync(new URL('../../supabase/functions/' + f, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')).join('\n');
ok(!/\/orders|\/trader\/|placeOrder|cancelOrder|replaceOrder/i.test(src), 'no order endpoint or order call in the Schwab code (NO ORDERS)');
globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
