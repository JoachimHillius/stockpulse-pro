// schwab-auth (STEP 326): the Schwab login for StockPulse. READ-ONLY market data; this function never places, changes or cancels an order.
//   start    (admin)  → the Schwab login address, with a one-time state value kept on the server (10 minutes, single use)
//   callback (admin)  → { code, state } from /schwab-callback: the state is checked and burned, the code is exchanged, the tokens are stored
//   status   (admin)  → connected yes / no, when the access and refresh tokens run out, the last error. Never a token.
//   refresh  (cron)   → new access token when < 5 minutes are left; a refused / expired refresh token = disconnected; then the re-login reminder
// Tokens live only in public.schwab_tokens (service role only).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { guard, isAdmin } from '../_shared/guard.ts';
import { buildAuthorizeUrl, exchangeCode, loadTokens, refreshAccess, schwabConfigured, SCHWAB_ACCESS_MIN_LEFT_MS } from '../_shared/schwab.ts';

const STATE_TTL_MS = 10 * 60_000;
const REMIND_WITHIN_MS = 24 * 3600_000, REMIND_EVERY_MS = 20 * 3600_000;

const hex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('');
function leftText(ms: number): string {
  if (ms <= 0) return 'expired';
  const h = Math.floor(ms / 3600_000), d = Math.floor(h / 24);
  return d >= 1 ? `${d} d ${h - d * 24} h` : `${h} h`;
}
async function flushTelegram() {
  try { const r = await fetch(Deno.env.get('SUPABASE_URL')! + '/functions/v1/telegram-outbox', { method: 'POST',
    headers: { Authorization: 'Bearer ' + Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30_000) }); await r.text(); } catch (_) { /* the outbox is sent by its own job too */ }
}

// Telegram + the computer voice (owner only) when the refresh token has < 24 h left (once a day) or has run out (once).
export async function remindIfDue(supa: any, now = Date.now()): Promise<string | null> {
  const row = await loadTokens(supa);
  if (!row || !row.refresh_token) return null;   // never connected: nothing to remind about
  const left = row.refresh_expires_at ? Date.parse(row.refresh_expires_at) - now : -1;
  let kind: 'soon' | 'expired' | null = null, text = '';
  if (!row.connected || left <= 0) { if (row.reminder_kind !== 'expired') { kind = 'expired'; text = 'Schwab login has expired — open StockPulse → Settings → Re-login Schwab'; } }
  else if (left < REMIND_WITHIN_MS && (row.reminder_kind !== 'soon' || !row.reminder_at || now - Date.parse(row.reminder_at) >= REMIND_EVERY_MS)) {
    kind = 'soon'; text = `Schwab login expires in ${leftText(left)} — open StockPulse → Settings → Re-login Schwab`;
  }
  if (!kind) return null;
  // claim it first: a second run at the same moment finds the kind already set and sends nothing
  let claim = supa.from('schwab_tokens').update({ reminder_kind: kind, reminder_at: new Date(now).toISOString() }).eq('id', 1);
  claim = row.reminder_at ? claim.eq('reminder_at', row.reminder_at) : claim.is('reminder_at', null);
  const { data: claimed } = await claim.select('id');
  if (!claimed || !claimed.length) return null;
  await supa.from('telegram_outbox').insert({ text: '⚠️ ' + text });
  try {
    const { data: owner } = await supa.rpc('sp_owner');
    if (owner) await supa.from('alarm_events').insert({ user_id: owner, symbol: 'SCHWAB', text, to_computer: true, say: text.replace('→', 'then').replace(/\s+/g, ' ') });
  } catch (e) { console.error('[schwab reminder voice]', String(e).slice(0, 100)); }
  await flushTelegram();
  return kind;
}

Deno.serve(guard(async (req: Request) => {
  const supa = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const body = await req.json().catch(() => ({}));
  const mode = String(body?.mode || '');
  const now = Date.now();
  try {
    if (mode === 'refresh') {   // the cron job (or the service key); also fine for an admin to press
      const row = await loadTokens(supa);
      let refreshed = false, error: string | null = null;
      if (row && row.connected && row.refresh_token) {
        const accessLeft = row.access_expires_at ? Date.parse(row.access_expires_at) - now : 0;
        if (accessLeft < SCHWAB_ACCESS_MIN_LEFT_MS || (row.refresh_expires_at && Date.parse(row.refresh_expires_at) <= now)) {
          const r = await refreshAccess(supa, now); refreshed = r.ok; error = r.ok ? null : (r.error || 'refresh failed');
        }
      }
      const reminder = await remindIfDue(supa, now).catch(e => { console.error('[schwab reminder]', String(e).slice(0, 100)); return null; });
      return Response.json({ ok: true, refreshed, error, reminder });
    }
    // everything below is for a signed-in admin only (the cron header and the service key do not count here)
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token || !(await isAdmin(token))) return Response.json({ error: 'admin only' }, { status: 403 });

    if (mode === 'start') {
      if (!schwabConfigured()) return Response.json({ ok: false, error: 'The Schwab keys are not set on the server.' });
      const state = hex(32);
      await supa.from('schwab_oauth_state').delete().lt('created_at', new Date(now - 24 * 3600_000).toISOString());
      const { error } = await supa.from('schwab_oauth_state').insert({ state, created_at: new Date(now).toISOString() });
      if (error) return Response.json({ ok: false, error: 'Could not prepare the login.' });
      return Response.json({ ok: true, url: buildAuthorizeUrl(state) });
    }
    if (mode === 'callback') {
      const code = typeof body.code === 'string' ? body.code : '', state = typeof body.state === 'string' ? body.state : '';
      if (!code || code.length > 2000 || !/^[0-9a-f]{64}$/.test(state)) return Response.json({ ok: false, error: 'The Schwab answer is missing its code or state. Start again from Settings.' });
      // single use, 10 minutes: the row is marked used in the same statement that checks it
      const { data: hit } = await supa.from('schwab_oauth_state').update({ used_at: new Date(now).toISOString() })
        .eq('state', state).is('used_at', null).gte('created_at', new Date(now - STATE_TTL_MS).toISOString()).select('state');
      if (!hit || !hit.length) return Response.json({ ok: false, error: 'This login link is not valid any more (used already, or older than 10 minutes). Start again from Settings.' });
      const r = await exchangeCode(supa, code, now);
      return Response.json(r.ok ? { ok: true } : { ok: false, error: 'Schwab did not accept the login: ' + r.error + '. Start again from Settings.' });
    }
    if (mode === 'status') {
      const row = await loadTokens(supa);
      const refreshLeft = row?.refresh_expires_at ? Date.parse(row.refresh_expires_at) - now : null;
      const connected = !!(row && row.connected && refreshLeft !== null && refreshLeft > 0);
      return Response.json({ ok: true, configured: schwabConfigured(), connected, access_expires_at: row?.access_expires_at ?? null, refresh_expires_at: row?.refresh_expires_at ?? null,
        refresh_left_ms: refreshLeft, refresh_left_text: refreshLeft === null ? null : leftText(refreshLeft), last_error: row?.last_error ?? null });
    }
    return Response.json({ ok: false, error: 'unknown mode' }, { status: 400 });
  } catch (e) {
    console.error('[schwab-auth]', String(e).slice(0, 160));
    return Response.json({ ok: false, error: 'Something went wrong on the server.' }, { status: 500 });
  }
}, { admin: true }));
