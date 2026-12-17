import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

// send-push: phone alarms.
//  Three ways in, each with its own rule:
//   { action: 'key' }                    signed-in user -> the PUBLIC push key (the page needs it to subscribe a phone)
//   { action: 'test', device_id: <id> }  signed-in user -> one test push to that one device, only if the row is theirs
//   { action: 'test_mine' }              signed-in user -> a test push to ALL of their own phones (the user comes from the token, never the request)
//   { action: 'alarm', event_id: <id> }  the DATABASE only (x-cron-secret) -> the push for one alarm event, to the phones of that event's owner.
//                                        A signed-in user can never call this: a real alarm push is only ever started by the database.
//  A device the push service reports as gone (404 / 410) is deleted. One phone failing never stops the others.
// Secrets (Supabase function secrets, never in code): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto: or https: contact), CRON_SECRET.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const lastTest = new Map<string, number>();   // one test per user (or device) every 10 s, so a stuck button cannot flood a phone
const SYMBOL = /^[A-Z][A-Z0-9.\-^=]{0,11}$/;

// compares every character so response timing says nothing about the secret
function same(given: string, expected: string): boolean {
  if (!expected || given.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}
const plain = (html: string) => String(html ?? '').replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

type Device = { id: number; endpoint: string; keys: { p256dh: string; auth: string } };
// sends one payload to every device; returns how many went out. Gone devices are deleted; any other failure is only counted.
async function sendAll(supa: any, devices: Device[], payload: Record<string, unknown>, ttl: number): Promise<{ sent: number; gone: number; failed: number }> {
  const body = JSON.stringify(payload);
  const results = await Promise.allSettled(devices.map(async d => {
    try {
      await webpush.sendNotification({ endpoint: d.endpoint, keys: d.keys }, body, { TTL: ttl, urgency: 'high', topic: String(payload.tag || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined });
      return 'sent';
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) { await supa.from('push_subscriptions').delete().eq('id', d.id); return 'gone'; }
      console.error('[send-push] push service answered', status ?? 'no status');   // never log an address or a key
      return 'failed';
    }
  }));
  const out = results.map(r => (r.status === 'fulfilled' ? r.value : 'failed'));
  return { sent: out.filter(x => x === 'sent').length, gone: out.filter(x => x === 'gone').length, failed: out.filter(x => x === 'failed').length };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'POST only' }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch (_) { return reply({ error: 'bad request' }, 400); }
  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY'), privateKey = Deno.env.get('VAPID_PRIVATE_KEY'), subject = Deno.env.get('VAPID_SUBJECT');

  // ---- the database starts a real alarm push ----
  if (body.action === 'alarm') {
    if (!same(req.headers.get('x-cron-secret') || '', Deno.env.get('CRON_SECRET') || '')) return reply({ error: 'not allowed' }, 401);
    if (!publicKey || !privateKey || !subject) return reply({ error: 'push is not set up on the server yet' }, 503);
    const eventId = Number(body.event_id);
    if (!Number.isInteger(eventId) || eventId <= 0) return reply({ error: 'event_id missing' }, 400);
    const { data: ev } = await supa.from('alarm_events').select('id, user_id, symbol, text, fired_at, to_phone').eq('id', eventId).maybeSingle();
    if (!ev || !ev.to_phone) return reply({ skipped: 'not a phone alarm' });
    if (Date.now() - Date.parse(ev.fired_at) > 10 * 60_000) return reply({ skipped: 'too old' });   // a stale or replayed request rings nothing
    if (!SYMBOL.test(String(ev.symbol))) return reply({ skipped: 'bad symbol' });
    const { data: devices } = await supa.from('push_subscriptions').select('id, endpoint, keys').eq('user_id', ev.user_id);
    if (!devices || !devices.length) return reply({ sent: 0, none: true });
    const lines = plain(ev.text).split('\n').map(l => l.trim()).filter(Boolean);
    webpush.setVapidDetails(subject, publicKey, privateKey);
    // one notification per ticker: the same tag makes a newer alarm for it replace the older one on the phone
    const r = await sendAll(supa, devices as Device[], { title: (lines[0] || ev.symbol + ' alarm').slice(0, 120), body: lines.slice(1).join('\n').slice(0, 300), url: '/?t=' + encodeURIComponent(ev.symbol), tag: 'alarm-' + ev.symbol }, 600);
    return reply(r);
  }

  // ---- everything else needs a signed-in user ----
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return reply({ error: 'sign in first' }, 401);
  // the public (anon) key is also a bearer token: it has no user, so it stops here
  const { data: who, error: whoErr } = await supa.auth.getUser(token);
  const userId = who?.user?.id;
  if (whoErr || !userId) return reply({ error: 'sign in first' }, 401);
  if (!publicKey || !privateKey || !subject) return reply({ error: 'push is not set up on the server yet' }, 503);

  if (body.action === 'key') return reply({ publicKey });
  const testPayload = { title: 'StockPulse test alarm', body: 'Phone alarms work. Tap to open StockPulse.', url: '/', tag: 'sp-test' };

  if (body.action === 'test_mine') {
    const now = Date.now();
    if (now - (lastTest.get(userId) || 0) < 10_000) return reply({ error: 'wait a few seconds between tests' }, 429);
    lastTest.set(userId, now);
    const { data: devices } = await supa.from('push_subscriptions').select('id, endpoint, keys').eq('user_id', userId);   // only this user's own phones
    if (!devices || !devices.length) return reply({ sent: 0, none: true });
    webpush.setVapidDetails(subject, publicKey, privateKey);
    return reply(await sendAll(supa, devices as Device[], testPayload, 60));
  }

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
  const r = await sendAll(supa, [device as Device], testPayload, 60);
  if (r.gone) return reply({ error: 'this phone no longer accepts alarms — tick the box again', gone: true }, 410);
  if (r.sent) return reply({ sent: true });
  return reply({ error: 'the push service did not accept the test' }, 502);
});
