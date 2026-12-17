import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

// send-push: phone alarms (phase 1 = the test alarm only; real alarms are connected in a later phase).
//  Who: a signed-in user. The user is read from the sign-in token — a user id or a push address in the request is never used.
//  { action: 'key' }                     -> the PUBLIC push key (the page needs it to subscribe this phone)
//  { action: 'test', device_id: <id> }   -> one test push to that device, only if the row belongs to the caller
//  A device the push service reports as gone (404 / 410) is deleted.
// Secrets (Supabase function secrets, never in code): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto: or https: contact).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const lastTest = new Map<string, number>();   // one test per device every 10 s, so a stuck button cannot flood a phone

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'POST only' }, 405);
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return reply({ error: 'sign in first' }, 401);
  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  // the public (anon) key is also a bearer token: it has no user, so it stops here
  const { data: who, error: whoErr } = await supa.auth.getUser(token);
  const userId = who?.user?.id;
  if (whoErr || !userId) return reply({ error: 'sign in first' }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch (_) { return reply({ error: 'bad request' }, 400); }
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY'), privateKey = Deno.env.get('VAPID_PRIVATE_KEY'), subject = Deno.env.get('VAPID_SUBJECT');
  if (!publicKey || !privateKey || !subject) return reply({ error: 'push is not set up on the server yet' }, 503);

  if (body.action === 'key') return reply({ publicKey });
  if (body.action !== 'test') return reply({ error: 'unknown action' }, 400);

  const deviceId = Number(body.device_id);
  if (!Number.isInteger(deviceId) || deviceId <= 0) return reply({ error: 'device_id missing' }, 400);
  // the row must belong to the caller: someone else's device id looks exactly like one that does not exist
  const { data: device } = await supa.from('push_subscriptions').select('id, endpoint, keys').eq('id', deviceId).eq('user_id', userId).maybeSingle();
  if (!device) return reply({ error: 'this phone is not registered — untick and tick the box again' }, 404);
  const key = userId + ':' + deviceId, now = Date.now();
  if (now - (lastTest.get(key) || 0) < 10_000) return reply({ error: 'wait a few seconds between tests' }, 429);
  lastTest.set(key, now);

  webpush.setVapidDetails(subject, publicKey, privateKey);
  const payload = JSON.stringify({ title: 'StockPulse test alarm', body: 'Phone alarms work. Tap to open StockPulse.', url: '/', tag: 'sp-test' });
  try {
    await webpush.sendNotification({ endpoint: device.endpoint, keys: device.keys }, payload, { TTL: 60, urgency: 'high' });
    return reply({ sent: true });
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) {   // the phone removed the app or the permission: forget it
      await supa.from('push_subscriptions').delete().eq('id', deviceId).eq('user_id', userId);
      return reply({ error: 'this phone no longer accepts alarms — tick the box again', gone: true }, 410);
    }
    console.error('[send-push] push service answered', status ?? 'no status');   // never log the address or keys
    return reply({ error: 'the push service did not accept the test' }, 502);
  }
});
