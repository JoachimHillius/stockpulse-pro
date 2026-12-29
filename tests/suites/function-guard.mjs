// Who may call the server functions. Loads every real function with its real guard and guard options; only the work behind the
// guard is replaced by a marker, so nothing touches a database or the network. All keys here are made up.
import fs from 'node:fs';
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

const root = new URL('../../supabase/functions/', import.meta.url);
const realGuard = new URL('_shared/guard.ts', root).href;
const stub = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
const marker = 'data:text/javascript,' + encodeURIComponent(`import { guard as real } from ${JSON.stringify(realGuard + '?real')};
export { serverHeaders, isAdmin } from ${JSON.stringify(realGuard + '?real')};
export const guard = (_handler, options) => real(() => new Response('ran'), options);`);
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.endsWith('_shared/guard.ts')) return { url: ${JSON.stringify(marker)}, shortCircuit: true };
  if (/^(npm:|jsr:|https:\\/\\/esm\\.sh\\/)/.test(s)) return { url: s.includes('edge-runtime') ? 'data:text/javascript,' : ${JSON.stringify(stub)}, shortCircuit: true };
  return n(s, c);
}`));

const ENV = { SUPABASE_URL: 'http://stub.invalid', SUPABASE_ANON_KEY: 'public-key-for-tests', SUPABASE_SERVICE_ROLE_KEY: 'service-key-for-tests', CRON_SECRET: 'server-secret-for-tests' };
let handler;
globalThis.Deno = { serve: (h) => { handler = h; }, env: { get: (name) => ENV[name] } };
// the only outside call the guard makes: "is this token an admin?"
globalThis.fetch = async (url, options) => {
  if (!String(url).endsWith('/rest/v1/rpc/sp_is_admin')) throw new Error('no network in tests: ' + url);
  const token = options.headers.Authorization.replace('Bearer ', '');
  if (token === 'expired-token') return new Response('{}', { status: 401 });
  return Response.json(token === 'admin-token');
};

const PAGE = ['chart-data', 'fast-scan', 'next-day', 'option-quotes', 'outlook35', 'schwab-auth', 'sync-price-history', 'sync-swing-baselines', 'ticker-info', 'yahoo-history'];
// (PAGE = a signed-in admin may call it too; schwab-auth: the Settings page starts the login, and the function itself re-checks the admin for everything but the cron refresh; outlook35 is not on the page, but its dry run is started with the owner's login)
const PUBLIC = ['auth-login'];   // it is the login itself
const USER_AUTH = ['send-push'];   // phone alarms: any signed-in USER may call it (for their own devices only), so it does not use the admin guard; the send-push suite tests it
const all = fs.readdirSync(root).filter((d) => !d.startsWith('_') && fs.existsSync(new URL(d + '/index.ts', root))).sort();

const status = async (headers, method = 'POST') => (await handler(new Request('http://stub.invalid', { method, headers, ...(method === 'POST' ? { body: '{}' } : {}) }))).status;
const bearer = (token) => ({ Authorization: 'Bearer ' + token });
for (const name of all.filter((d) => !PUBLIC.includes(d) && !USER_AUTH.includes(d))) {
  handler = null;
  await import(new URL(name + '/index.ts', root).href);
  const page = PAGE.includes(name);
  const rejected = [{}, bearer(ENV.SUPABASE_ANON_KEY), { apikey: ENV.SUPABASE_ANON_KEY }, { 'x-cron-secret': 'wrong-secret-for-tests!' }, bearer('user-token'), bearer('expired-token'),
    ...(page ? [] : [bearer('admin-token')])];
  const accepted = [{ 'x-cron-secret': ENV.CRON_SECRET }, bearer(ENV.SUPABASE_SERVICE_ROLE_KEY), { 'x-cron-secret': ENV.CRON_SECRET, ...bearer(ENV.SUPABASE_ANON_KEY) },
    ...(page ? [bearer('admin-token')] : [])];
  const wrong = [];
  for (const headers of rejected) if (await status(headers) !== 401) wrong.push('let in ' + JSON.stringify(headers));
  for (const headers of accepted) if (await status(headers) !== 200) wrong.push('kept out ' + JSON.stringify(headers));
  if (await status({}, 'OPTIONS') !== 200) wrong.push('browser pre-check refused');
  ok(!wrong.length, `${name}: ${page ? 'server or signed-in admin' : 'server only'} ${wrong.join('; ')}`);
}

const { serverHeaders } = await import(realGuard + '?real');
handler = null;
await import(new URL('rsi-scan/index.ts?headers', root).href);
const own = serverHeaders();
ok(own['x-cron-secret'] === ENV.CRON_SECRET && await status(own) === 200 && await status({ 'x-cron-secret': own['x-cron-secret'] }) === 200, 'a function calling itself sends the server secret and is let in');
ok(['mover-scan', 'rsi-scan'].every((name) => { const code = fs.readFileSync(new URL(name + '/index.ts', root), 'utf8'); const calls = [...code.matchAll(new RegExp('fetch\\(`[^`]*/functions/v1/' + name + '`,[\\s\\S]{0,120}', 'g'))]; return calls.length === 1 && calls[0][0].includes('headers: serverHeaders()'); }), 'mover-scan and rsi-scan self-calls use those headers');

delete ENV.CRON_SECRET;
ok(await status({ 'x-cron-secret': '' }) === 401 && await status({}) === 401, 'with no secret configured, an empty header still gets nothing');
const source = (name) => fs.readFileSync(new URL(name + '/index.ts', root), 'utf8');
ok(PUBLIC.every((name) => !source(name).includes('_shared/guard')), 'only the login is open: ' + PUBLIC.join(', '));
ok(USER_AUTH.every((name) => /auth\.getUser\(token\)/.test(source(name)) && !/body\.(user_?id|endpoint|keys|p256dh)/.test(source(name)) && /x-cron-secret/.test(source(name))), 'a signed-in-user function reads the user from the token (never from the request) and keeps real alarm pushes for the server secret: ' + USER_AUTH.join(', '));
ok(!/body\.bars/.test(source('abcd-scan')), 'abcd-scan takes no price bars from the request');
ok(!all.some((name) => /eyJ[A-Za-z0-9_-]{20,}|sb_secret_|[0-9]{8,10}:[A-Za-z0-9_-]{35}/.test(source(name))), 'no key written in any function');
const app = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
ok((app.match(/fetch\(PRICE_SYNC_URL/g) || []).length === (app.match(/headers: ?await priceSyncHeaders\(\)/g) || []).length, 'the page sends the signed-in token on every price sync call');

process.exit(fails ? 1 : 0);
