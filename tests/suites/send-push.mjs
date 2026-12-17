// STEP 14 phase 1: the send-push function. The real file runs against a stand-in database, a stand-in sign-in and a stand-in push service. Made-up data only.
import { register } from 'node:module';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const W = globalThis.__push = { users: { 'token-u1': 'u1', 'token-u2': 'u2' }, rows: [], sent: [], failWith: null, deleted: [] };
const supaSrc = `
const W = globalThis.__push;
class Q { constructor(){ this.f=[]; this.op='select'; }
  select(){ return this; } eq(c,v){ this.f.push(r=>r[c]===v); return this; } delete(){ this.op='delete'; return this; } maybeSingle(){ this.one=true; return this; }
  then(res,rej){ const rows=W.rows.filter(r=>this.f.every(f=>f(r)));
    if(this.op==='delete'){ for(const r of rows){ W.rows.splice(W.rows.indexOf(r),1); W.deleted.push(r.id); } return Promise.resolve({data:null,error:null}).then(res,rej); }
    return Promise.resolve({data:this.one?(rows[0]??null):rows,error:null}).then(res,rej); } }
export function createClient(){ return { auth: { getUser: async t => W.users[t] ? { data: { user: { id: W.users[t] } }, error: null } : { data: { user: null }, error: { message: 'bad token' } } }, from: () => new Q() }; }`;
const pushSrc = `
const W = globalThis.__push;
export default { setVapidDetails(s,p,k){ W.vapid=[s,p,k]; }, async sendNotification(sub,payload,opts){ if(W.failWith){ const e=new Error('x'); e.statusCode=W.failWith; throw e; } W.sent.push({sub,payload:JSON.parse(payload),opts}); } };`;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s.startsWith('npm:@supabase/supabase-js')) return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(supaSrc)}), shortCircuit: true };
  if (s.startsWith('npm:web-push')) return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(pushSrc)}), shortCircuit: true };
  return n(s, c); }`));
let handler; const env = { SUPABASE_URL: 'http://stub.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service-test', VAPID_PUBLIC_KEY: 'PUBLIC-TEST', VAPID_PRIVATE_KEY: 'PRIVATE-TEST-VALUE', VAPID_SUBJECT: 'mailto:test@example.test' };
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => env[k] } };
await import('../../supabase/functions/send-push/index.ts');
const call = async (body, token = 'token-u1', method = 'POST') => { const r = await handler(new Request('http://x', { method, headers: token ? { Authorization: 'Bearer ' + token } : {}, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined })); return { status: r.status, json: await r.json().catch(() => null), text: '' }; };
const reset = () => { W.rows = [{ id: 1, user_id: 'u1', endpoint: 'https://push.example.test/phone1', keys: { p256dh: 'p', auth: 'a' } }, { id: 2, user_id: 'u2', endpoint: 'https://push.example.test/phone2', keys: { p256dh: 'p2', auth: 'a2' } }, { id: 3, user_id: 'u1', endpoint: 'https://push.example.test/phone3', keys: { p256dh: 'p', auth: 'a' } }, { id: 4, user_id: 'u1', endpoint: 'https://push.example.test/phone4', keys: { p256dh: 'p', auth: 'a' } }]; W.sent = []; W.deleted = []; W.failWith = null; };
reset();

ok((await call({ action: 'key' }, null)).status === 401, 'no sign-in: refused');
ok((await call({ action: 'key' }, 'public-anon-key')).status === 401, 'the public key alone (no user): refused');
ok((await call({}, 'token-u1', 'GET')).status === 405, 'only POST is accepted');
const key = await call({ action: 'key' }); ok(key.status === 200 && key.json.publicKey === 'PUBLIC-TEST', 'a signed-in user gets the PUBLIC key');
ok(!JSON.stringify(key.json).includes('PRIVATE'), 'the private key is never in a reply');

let r = await call({ action: 'test', device_id: 1 });
ok(r.status === 200 && r.json.sent === true && W.sent.length === 1, 'the test goes to the user\'s own phone');
ok(W.sent[0].sub.endpoint === 'https://push.example.test/phone1' && W.sent[0].payload.url === '/' && /test/i.test(W.sent[0].payload.title), 'it goes to that phone\'s saved address and tapping opens the app');
ok(W.sent[0].opts.TTL === 60, 'a test that cannot be delivered soon is dropped, not kept for days');
r = await call({ action: 'test', device_id: 1 }); ok(r.status === 429 && W.sent.length === 1, 'a second test within seconds is refused (no flooding)');
reset();
r = await call({ action: 'test', device_id: 2 }); ok(r.status === 404 && W.sent.length === 0, 'someone else\'s device id: refused, nothing sent');
r = await call({ action: 'test', device_id: 2 }, 'token-u2'); ok(r.status === 200 && W.sent[0].sub.endpoint.endsWith('phone2'), 'the other user can test their own phone');
reset();
r = await call({ action: 'test', device_id: 1, user_id: 'u2', endpoint: 'https://evil.example.test/x', keys: { p256dh: 'x', auth: 'y' } }, 'token-u1', 'POST');
ok(r.status === 429 || r.status === 200, 'extra fields in the request are ignored');
ok(W.sent.every(s => s.sub.endpoint === 'https://push.example.test/phone1'), 'a user id or push address in the request is never used');
reset();
ok((await call({ action: 'test' })).status === 400 && (await call({ action: 'test', device_id: 'abc' })).status === 400 && (await call({ action: 'test', device_id: -3 })).status === 400, 'a missing or bad device id: refused');
ok((await call('not json')).status === 400, 'a broken request: refused');
ok((await call({ action: 'nope' })).status === 400, 'an unknown action: refused');
W.failWith = 410; r = await call({ action: 'test', device_id: 3 });
ok(r.status === 410 && r.json.gone === true && W.deleted.join() === '3' && !W.rows.some(x => x.id === 3), 'a phone the push service says is gone is deleted');
reset(); W.failWith = 500; r = await call({ action: 'test', device_id: 4 });
ok(r.status === 502 && W.deleted.length === 0, 'a push service error keeps the phone and says so');
ok(!JSON.stringify(r.json).includes('phone1') && !JSON.stringify(r.json).includes('PRIVATE'), 'errors never show the address or a key');
reset(); env.VAPID_PRIVATE_KEY = ''; ok((await call({ action: 'key' })).status === 503, 'keys not set on the server: a clear "not set up" answer');
process.exit(fails ? 1 : 0);
