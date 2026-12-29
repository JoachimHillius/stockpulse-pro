// Schwab (Trader API – Individual): login tokens kept on the server, and READ-ONLY market data (1-minute price history for pre-market / after-hours volume).
// NO ORDERS: nothing in this file places, changes or cancels an order, and it never calls the trading endpoints.
// Tokens live in public.schwab_tokens (service role only). They are never logged, never returned to a page, never put in an error text.

export const SCHWAB_REFRESH_DAYS = 7;             // a Schwab refresh token lives about 7 days; the answer does not say, so we count from the login
export const SCHWAB_ACCESS_MIN_LEFT_MS = 5 * 60_000;

export const schwabBase = () => (Deno.env.get('SCHWAB_BASE_URL') || 'https://api.schwabapi.com').replace(/\/+$/, '');

type Supa = any;

// ---- token table ----
export type TokenRow = {
  id: number; access_token: string | null; access_expires_at: string | null; refresh_token: string | null; refresh_expires_at: string | null;
  connected: boolean; last_error: string | null; last_error_at: string | null; reminder_kind: string | null; reminder_at: string | null; updated_at: string | null;
};
export async function loadTokens(supa: Supa): Promise<TokenRow | null> {
  const { data, error } = await supa.from('schwab_tokens').select('*').eq('id', 1).maybeSingle();
  if (error) throw new Error('token table unreadable');
  return data || null;
}
async function saveTokens(supa: Supa, patch: Record<string, unknown>) {
  const row = { ...patch, updated_at: new Date().toISOString() };
  const { data, error } = await supa.from('schwab_tokens').update(row).eq('id', 1).select('id');
  if (error) throw new Error('token table not saved');
  if (!data || !data.length) { const { error: e2 } = await supa.from('schwab_tokens').insert({ id: 1, ...row }); if (e2) throw new Error('token table not saved'); }
}

// ---- the token endpoint ----
function basicAuth(): string | null {
  const id = Deno.env.get('SCHWAB_CLIENT_ID'), secret = Deno.env.get('SCHWAB_CLIENT_SECRET');
  return id && secret ? 'Basic ' + btoa(`${id}:${secret}`) : null;
}
export const schwabConfigured = () => !!(Deno.env.get('SCHWAB_CLIENT_ID') && Deno.env.get('SCHWAB_CLIENT_SECRET') && Deno.env.get('SCHWAB_CALLBACK_URL'));

export function buildAuthorizeUrl(state: string): string {
  const u = new URL(schwabBase() + '/v1/oauth/authorize');
  u.searchParams.set('client_id', Deno.env.get('SCHWAB_CLIENT_ID') || '');
  u.searchParams.set('redirect_uri', Deno.env.get('SCHWAB_CALLBACK_URL') || '');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('state', state);
  return u.toString();
}

type TokenAnswer = { ok: true; access: string; refresh: string | null; expiresInS: number } | { ok: false; rejected: boolean; why: string };
async function tokenCall(form: Record<string, string>): Promise<TokenAnswer> {
  const auth = basicAuth();
  if (!auth) return { ok: false, rejected: false, why: 'Schwab keys are not set on the server' };
  try {
    const r = await fetch(schwabBase() + '/v1/oauth/token', { method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form).toString() });
    const text = await r.text();
    let j: any = null; try { j = JSON.parse(text); } catch (_) { /* not JSON */ }
    if (r.ok) {
      if (!j || typeof j.access_token !== 'string' || !j.access_token || !(Number(j.expires_in) > 0)) {
        console.error('[schwab] token answer has an unexpected shape; fields seen:', j && typeof j === 'object' ? Object.keys(j).join(',') : 'none');
        return { ok: false, rejected: false, why: 'Schwab answered in a form we do not understand' };
      }
      return { ok: true, access: j.access_token, refresh: typeof j.refresh_token === 'string' && j.refresh_token ? j.refresh_token : null, expiresInS: Number(j.expires_in) };
    }
    // 400 / 401: Schwab says the code or the refresh token is no good (only the short error word is kept, never the body)
    const word = j && typeof j.error === 'string' ? j.error.replace(/[^a-z_ -]/gi, '').slice(0, 40) : '';
    if (r.status === 400 || r.status === 401) return { ok: false, rejected: true, why: `Schwab refused it${word ? ` (${word})` : ''}` };
    return { ok: false, rejected: false, why: `Schwab answered HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, rejected: false, why: (e as any)?.name === 'TimeoutError' ? 'Schwab did not answer in time' : 'could not reach Schwab' };
  }
}

// first login: the one-time code from the callback page
export async function exchangeCode(supa: Supa, code: string, now = Date.now()): Promise<{ ok: boolean; error?: string }> {
  const a = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: Deno.env.get('SCHWAB_CALLBACK_URL') || '' });
  if (!a.ok) { await noteError(supa, a.why, now); return { ok: false, error: a.why }; }
  if (!a.refresh) { await noteError(supa, 'Schwab gave no refresh token', now); return { ok: false, error: 'Schwab gave no refresh token' }; }
  await saveTokens(supa, { access_token: a.access, access_expires_at: new Date(now + a.expiresInS * 1000).toISOString(), refresh_token: a.refresh,
    refresh_expires_at: new Date(now + SCHWAB_REFRESH_DAYS * 864e5).toISOString(), connected: true, last_error: null, last_error_at: null, reminder_kind: null, reminder_at: null });
  return { ok: true };
}

async function noteError(supa: Supa, why: string, now: number) {
  try { await saveTokens(supa, { last_error: why.slice(0, 200), last_error_at: new Date(now).toISOString() }); } catch (_) { /* the table is the only place; nothing more to do */ }
}

// new access token from the refresh token. A refusal (or an expired refresh token) = disconnected; a network problem keeps the login and tries again next time.
export async function refreshAccess(supa: Supa, now = Date.now()): Promise<{ ok: boolean; disconnected?: boolean; error?: string }> {
  const row = await loadTokens(supa);
  if (!row || !row.refresh_token) return { ok: false, disconnected: true, error: 'not connected' };
  if (row.refresh_expires_at && Date.parse(row.refresh_expires_at) <= now) {
    await saveTokens(supa, { connected: false, access_token: null, access_expires_at: null, last_error: 'the Schwab login has expired', last_error_at: new Date(now).toISOString() });
    return { ok: false, disconnected: true, error: 'the Schwab login has expired' };
  }
  const a = await tokenCall({ grant_type: 'refresh_token', refresh_token: row.refresh_token });
  if (!a.ok) {
    if (a.rejected) {
      await saveTokens(supa, { connected: false, access_token: null, access_expires_at: null, last_error: a.why + ' — log in again', last_error_at: new Date(now).toISOString() });
      return { ok: false, disconnected: true, error: a.why };
    }
    await noteError(supa, a.why, now);
    return { ok: false, error: a.why };
  }
  // a refresh does not extend the 7 days: the expiry stays what the login set, even if Schwab hands back a new refresh token
  await saveTokens(supa, { access_token: a.access, access_expires_at: new Date(now + a.expiresInS * 1000).toISOString(), ...(a.refresh ? { refresh_token: a.refresh } : {}), connected: true, last_error: null, last_error_at: null });
  return { ok: true };
}

// an access token that is good for at least a minute (refreshed here if it is not); null = no Schwab data possible right now
export async function usableAccessToken(supa: Supa, now = Date.now()): Promise<{ token: string | null; why?: string }> {
  let row: TokenRow | null;
  try { row = await loadTokens(supa); } catch (_) { return { token: null, why: 'token table unreadable' }; }
  if (!row || !row.connected || !row.access_token) return { token: null, why: 'not connected' };
  if (row.access_expires_at && Date.parse(row.access_expires_at) - now > 60_000) return { token: row.access_token };
  const r = await refreshAccess(supa, now);
  if (!r.ok) return { token: null, why: r.error || 'refresh failed' };
  const again = await loadTokens(supa);
  return again?.access_token ? { token: again.access_token } : { token: null, why: 'refresh failed' };
}

// ---- rate limiter: never more than `max` requests in any 60 s (a sliding window), measured; callers wait their turn ----
export class RateLimiter {
  private stamps: number[] = [];
  public made = 0; public waitedMs = 0; public peak = 0;
  public max: number; private clock: () => number; private sleep: (ms: number) => Promise<void>;
  constructor(max = 60, clock: () => number = () => Date.now(), sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))) { this.max = max; this.clock = clock; this.sleep = sleep; }
  async take(): Promise<void> {
    for (;;) {
      const now = this.clock();
      this.stamps = this.stamps.filter(t => now - t < 60_000);
      if (this.stamps.length < this.max) { this.stamps.push(now); this.made++; this.peak = Math.max(this.peak, this.stamps.length); return; }
      const wait = this.stamps[0] + 60_000 - now + 1;
      this.waitedMs += wait; await this.sleep(wait);
    }
  }
}
export const SCHWAB_MAX_PER_MIN = Number(Deno.env.get('SCHWAB_MAX_PER_MIN')) > 0 ? Math.min(Number(Deno.env.get('SCHWAB_MAX_PER_MIN')), 100) : 60;   // Schwab's limit is 120 a minute; we stay at 60 at most
export const schwabLimiter = new RateLimiter(SCHWAB_MAX_PER_MIN);

// ---- New York clock helpers (daylight saving safe) ----
const etFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function etWall(ms: number) { const p = Object.fromEntries(etFmt.formatToParts(new Date(ms)).map(x => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) }; }
// epoch ms of a New York wall-clock time on a date ('2026-12-09', 9 * 60 + 30)
export function etEpoch(date: string, mins: number): number {
  const [y, m, d] = date.split('-').map(Number);
  let t = Date.UTC(y, m - 1, d, Math.floor(mins / 60), mins % 60);
  for (let i = 0; i < 2; i++) { const w = etWall(t), wd = Date.parse(w.date + 'T00:00:00Z'), want = Date.parse(date + 'T00:00:00Z'); t += (want - wd) + (mins - w.mins) * 60_000; }
  return t;
}
export const etDateOf = (ms: number) => etWall(ms).date;

// ---- 1-minute price history with extended hours → pre / regular / post volume of one day ----
// Endpoint: GET /marketdata/v1/pricehistory?symbol=…&periodType=day&frequencyType=minute&frequency=1&startDate=<ms>&endDate=<ms>&needExtendedHoursData=true
// Answer (as documented): { symbol, empty, candles: [ { open, high, low, close, volume, datetime(ms) } ] }.
export type Split = { pre: number; reg: number; post: number; candles: number };
export type SplitAnswer = { ok: true; split: Split; empty: boolean } | { ok: false; why: string };
export function splitVolume(answer: any, date: string): SplitAnswer {
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.candles)) {
    console.error('[schwab] price history has an unexpected shape; fields seen:', answer && typeof answer === 'object' ? Object.keys(answer).join(',') : 'none');
    return { ok: false, why: 'unreadable answer' };
  }
  const t0 = etEpoch(date, 4 * 60), t1 = etEpoch(date, 9 * 60 + 30), t2 = etEpoch(date, 16 * 60), t3 = etEpoch(date, 20 * 60);
  const split: Split = { pre: 0, reg: 0, post: 0, candles: 0 };
  for (const c of answer.candles) {
    const t = Number(c?.datetime), v = Number(c?.volume);
    if (!isFinite(t) || !isFinite(v) || v < 0) { console.error('[schwab] candle with unexpected fields:', c && typeof c === 'object' ? Object.keys(c).join(',') : typeof c); return { ok: false, why: 'unreadable answer' }; }
    if (t >= t0 && t < t1) split.pre += v; else if (t >= t1 && t < t2) split.reg += v; else if (t >= t2 && t < t3) split.post += v; else continue;
    split.candles++;
  }
  return { ok: true, split, empty: answer.candles.length === 0 };
}

export type Ext = { v: number | null; st: 'ok' | 'fail' | 'skip'; ms: number; why?: string; n?: number };

// The volume source used by fast-scan: ONE request per stock per run answers both pre-market and after-hours (the answer is kept for the run).
// Unknown stays unknown (v null): a zero is only reported when Schwab answered, the session is over and it saw no trades in it.
export function schwabVolumeSource(supa: Supa, limiter: RateLimiter = schwabLimiter, nowFn: () => number = () => Date.now()) {
  let tokenP: Promise<{ token: string | null; why?: string }> | null = null;
  const perSymbol = new Map<string, Promise<{ a: SplitAnswer; ms: number }>>();
  const fetchSplit = async (sym: string, token: string): Promise<{ a: SplitAnswer; ms: number }> => {
    const t0 = Date.now(), now = nowFn(), date = etDateOf(now);
    const u = new URL(schwabBase() + '/marketdata/v1/pricehistory');
    u.searchParams.set('symbol', sym.replace('.', '/')); u.searchParams.set('periodType', 'day'); u.searchParams.set('frequencyType', 'minute'); u.searchParams.set('frequency', '1');
    u.searchParams.set('startDate', String(etEpoch(date, 4 * 60))); u.searchParams.set('endDate', String(Math.min(now + 60_000, etEpoch(date, 20 * 60))));
    u.searchParams.set('needExtendedHoursData', 'true');
    await limiter.take();
    try {
      const r = await fetch(u, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (r.status === 401) { try { await r.body?.cancel(); } catch (_) { /**/ } return { a: { ok: false, why: 'login rejected' }, ms: Date.now() - t0 }; }
      if (r.status === 429) { try { await r.body?.cancel(); } catch (_) { /**/ } return { a: { ok: false, why: 'rate limit' }, ms: Date.now() - t0 }; }
      if (!r.ok) { try { await r.body?.cancel(); } catch (_) { /**/ } return { a: { ok: false, why: r.status >= 500 ? 'server error' : `HTTP ${r.status}` }, ms: Date.now() - t0 }; }
      return { a: splitVolume(await r.json().catch(() => null), date), ms: Date.now() - t0 };
    } catch (e) { return { a: { ok: false, why: (e as any)?.name === 'TimeoutError' ? 'timeout' : 'no connection' }, ms: Date.now() - t0 }; }
  };
  return {
    name: 'schwab',
    async ext(sym: string, type: 'pre' | 'post'): Promise<Ext> {
      const t0 = Date.now();
      tokenP ||= usableAccessToken(supa);   // the login clock is the real one; nowFn only moves the market clock
      const tk = await tokenP;
      if (!tk.token) return { v: null, st: 'skip', ms: 0, why: 'Schwab ' + (tk.why || 'not connected') };   // not asked: says nothing about the feed
      let p = perSymbol.get(sym);
      const first = !p;
      if (!p) { p = fetchSplit(sym, tk.token); perSymbol.set(sym, p); }
      const { a, ms } = await p;
      if (!a.ok) return { v: null, st: 'fail', ms: Date.now() - t0, n: first ? 1 : 0, why: a.why };
      const mins = etWall(nowFn()).mins, value = type === 'pre' ? a.split.pre : a.split.post, over = type === 'pre' ? mins >= 9 * 60 + 30 : mins >= 20 * 60;
      // 0 shares is believed only when that session is over AND the answer holds candles for the day (so the data exists, it just shows no trades there).
      // Otherwise (session still running, or an empty answer) we cannot tell "no trades" from "no data yet": unknown.
      if (value === 0 && !(over && a.split.candles > 0)) return { v: null, st: 'skip', ms: 0, why: 'no data yet' };   // an answer that says nothing is not a feed failure
      return { v: value, st: 'ok', ms: first ? ms : 0, n: first ? 1 : 0 };
    },
  };
}
