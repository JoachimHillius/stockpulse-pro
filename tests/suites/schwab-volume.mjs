// STEP 326: Schwab as the pre-market / after-hours volume source — parsing of a recorded-shape answer, unknown stays unknown (never 0), one request per stock, the rate limiter.
// A fake Schwab answers; every number is made up. Nothing leaves the test.
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const rnd = () => Math.random().toString(36).slice(2, 12);
const ENV = { SCHWAB_CLIENT_ID: 'cid-' + rnd(), SCHWAB_CLIENT_SECRET: 'csec-' + rnd(), SCHWAB_CALLBACK_URL: 'http://site.invalid/cb', SCHWAB_BASE_URL: 'http://schwab.invalid' };
globalThis.Deno = { env: { get: k => ENV[k] } };
const { DB, createClient } = await import('../lib/stub-supabase.mjs');
const { splitVolume, etEpoch, etDateOf, RateLimiter, schwabVolumeSource } = await import('../../supabase/functions/_shared/schwab.ts');
const realFetch = globalThis.fetch;
const log = []; let reply = null, tokenAnswer = null;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)); log.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), auth: init.headers?.Authorization });
  if (u.origin !== ENV.SCHWAB_BASE_URL) throw new Error('no network in tests: ' + url);
  if (u.pathname === '/v1/oauth/token') return Response.json(tokenAnswer.body, { status: tokenAnswer.status });
  if (u.pathname === '/marketdata/v1/pricehistory') { const r = typeof reply === 'function' ? reply(u) : reply; if (r === 'down') throw new TypeError('fetch failed'); return Response.json(r.body ?? {}, { status: r.status ?? 200 }); }
  return new Response('{}', { status: 404 });
};

// ---- the split: recorded shape { symbol, empty, candles: [{ open, high, low, close, volume, datetime }] } ----
const DAY = '2026-12-09', at = (h, m) => etEpoch(DAY, h * 60 + m);
const candle = (t, volume) => ({ open: 1, high: 1, low: 1, close: 1, volume, datetime: t });
const answer = { symbol: 'TEST', empty: false, candles: [candle(at(3, 59), 999), candle(at(4, 0), 100), candle(at(9, 29), 50), candle(at(9, 30), 1000), candle(at(15, 59), 2000), candle(at(16, 0), 30), candle(at(19, 59), 20), candle(at(20, 0), 777)] };
const s1 = splitVolume(answer, DAY);
ok(s1.ok && s1.split.pre === 150 && s1.split.reg === 3000 && s1.split.post === 50 && s1.split.candles === 6, `split: pre 4:00–9:30 = 150, regular 9:30–16:00 = 3000, after-hours 16:00–20:00 = 50 (${JSON.stringify(s1.split)}); 3:59 and 20:00 are outside`);
ok(etEpoch('2026-12-09', 240) === Date.UTC(2026, 11, 9, 9, 0) && etEpoch('2026-07-08', 240) === Date.UTC(2026, 6, 8, 8, 0) && etDateOf(Date.UTC(2026, 6, 9, 3, 30)) === '2026-07-08', 'New York time is right in winter (UTC-5) and summer (UTC-4)');
const bad = [null, {}, { candles: 'x' }, { candles: [{ volume: 'abc', datetime: 1 }] }, { candles: [{ volume: -5, datetime: at(5, 0) }] }, { candles: [null] }];
ok(bad.every(b => splitVolume(b, DAY).ok === false), 'unreadable answers are failures (unknown), never a zero');
ok(splitVolume({ empty: true, candles: [] }, DAY).ok === true && splitVolume({ empty: true, candles: [] }, DAY).empty === true, 'an empty answer is read as empty (decided by the source, below)');

// ---- the source ----
const farFuture = new Date(Date.now() + 3600_000).toISOString();
const connect = () => { DB.tables.schwab_tokens = [{ id: 1, access_token: 'tok-live', access_expires_at: farFuture, refresh_token: 'rt', refresh_expires_at: farFuture, connected: true }]; };
const supa = createClient();
const limiter = new RateLimiter(60, () => Date.now(), async () => {});
const mk = nowEt => schwabVolumeSource(supa, limiter, () => at(...nowEt));
connect(); log.length = 0; reply = { body: answer };
let src = mk([20, 5]);
let pre = await src.ext('TEST', 'pre'), post = await src.ext('TEST', 'post');
ok(pre.st === 'ok' && pre.v === 150 && post.st === 'ok' && post.v === 50, `pre-market ${pre.v} and after-hours ${post.v} from one answer`);
ok(log.filter(l => l.path === '/marketdata/v1/pricehistory').length === 1, 'ONE request answers both sessions of a stock');
const q = log[0].q;
ok(log[0].auth === 'Bearer tok-live' && q.symbol === 'TEST' && q.frequencyType === 'minute' && q.frequency === '1' && q.needExtendedHoursData === 'true' && q.startDate === String(at(4, 0)) && Number(q.endDate) <= at(20, 0), 'request: /marketdata/v1/pricehistory, 1-minute candles, extended hours, from 4:00 ET, bearer login');
ok(!log.some(l => /order|trader|account/i.test(l.path)), 'only the market-data endpoint is used (no orders, no accounts)');
await src.ext('TEST', 'pre'); ok(log.length === 1, 'asking again in the same run costs no new request');
// failures are unknown, never 0
for (const [name, rep, why] of [['server error', { status: 503 }, 'server error'], ['rate limit', { status: 429 }, 'rate limit'], ['login rejected', { status: 401 }, 'login rejected'], ['no connection', 'down', 'no connection'], ['broken answer', { body: { oops: 1 } }, 'unreadable answer']]) {
  reply = rep; const x = await mk([20, 5]).ext('FAIL' + name.length, 'pre');
  ok(x.st === 'fail' && x.v === null && x.why === why, `${name}: unknown (v null, "${x.why}"), not 0`);
}
// zero rules
reply = { body: { symbol: 'Q', empty: true, candles: [] } };
let x = await mk([8, 0]).ext('QUIET', 'pre'); ok(x.st === 'skip' && x.v === null, 'pre-market still running and nothing yet: unknown (not 0)');
x = await mk([21, 0]).ext('QUIET2', 'post'); ok(x.st === 'skip' && x.v === null, 'an empty answer is never a believed zero');
reply = { body: { empty: false, candles: [candle(at(10, 0), 500)] } };
x = await mk([21, 0]).ext('QUIET3', 'post'); ok(x.st === 'ok' && x.v === 0, 'session over and the day has candles but none in it: a real 0');
x = await mk([15, 0]).ext('QUIET4', 'post'); ok(x.st === 'skip' && x.v === null, 'after-hours not started yet: unknown, not 0');
x = await mk([10, 0]).ext('QUIET5', 'pre'); ok(x.st === 'ok' && x.v === 0, 'regular session running, pre-market over, none traded: a real 0');
// not connected / table unreadable → skipped (says nothing about the feed)
DB.tables.schwab_tokens = []; reply = { body: answer }; log.length = 0;
x = await mk([20, 5]).ext('TEST', 'pre'); ok(x.st === 'skip' && x.v === null && !log.length && /not connected/.test(x.why), 'not connected: skipped, Schwab is not called');
connect(); DB.tables.schwab_tokens[0].connected = false; x = await mk([20, 5]).ext('TEST', 'pre'); ok(x.st === 'skip' && !log.length, 'marked disconnected: skipped');
// expired access token → refreshed before use
connect(); DB.tables.schwab_tokens[0].access_expires_at = new Date(Date.now() - 1000).toISOString(); tokenAnswer = { status: 200, body: { access_token: 'tok-new', refresh_token: 'rt', expires_in: 1800 } }; log.length = 0;
x = await mk([20, 5]).ext('TEST', 'pre');
ok(x.st === 'ok' && log[0].path === '/v1/oauth/token' && log[1].auth === 'Bearer tok-new', 'an expired access token is refreshed first, then used');
connect(); DB.tables.schwab_tokens[0].access_expires_at = new Date(Date.now() - 1000).toISOString(); tokenAnswer = { status: 400, body: { error: 'invalid_grant' } };
x = await mk([20, 5]).ext('TEST', 'pre'); ok(x.st === 'skip' && DB.tables.schwab_tokens[0].connected === false, 'a refused refresh token: skipped and marked disconnected');

// ---- the rate limiter: never more than the limit in any 60 seconds ----
let clock = 1_000_000; const stamps = [];
const rl = new RateLimiter(60, () => clock, async ms => { clock += ms; });
for (let i = 0; i < 300; i++) { await rl.take(); stamps.push(clock); clock += 100; }   // 300 requests, one every 0.1 s if allowed
let worst = 0; for (let i = 0; i < stamps.length; i++) worst = Math.max(worst, stamps.filter(t => t >= stamps[i] && t < stamps[i] + 60_000).length);
ok(worst <= 60 && rl.made === 300 && rl.peak <= 60 && rl.waitedMs > 0, `limiter: 300 requests asked at 10 per second, at most ${worst} in any 60 s (limit 60, Schwab allows 120), the rest waited ${Math.round(rl.waitedMs / 1000)} s`);
const { SCHWAB_MAX_PER_MIN } = await import('../../supabase/functions/_shared/schwab.ts');
ok(SCHWAB_MAX_PER_MIN <= 100, `the real limit is ${SCHWAB_MAX_PER_MIN} a minute, well under Schwab's 120`);
// 100 stocks through the real source with a real-speed-free limiter of 60: never more than 60 in a minute
clock = 5_000_000; const times = []; const rl2 = new RateLimiter(60, () => clock, async ms => { clock += ms; });
connect(); reply = () => { times.push(clock); return { body: answer }; };
const src2 = schwabVolumeSource(supa, rl2, () => at(20, 5)); const nowReal = Date.now;
const results = []; for (let i = 0; i < 100; i++) results.push(await src2.ext('S' + i, i % 2 ? 'pre' : 'post'));
let worst2 = 0; for (const t of times) worst2 = Math.max(worst2, times.filter(u => u >= t && u < t + 60_000).length);
ok(results.every(r => r.st === 'ok') && times.length === 100 && worst2 <= 60, `100 stocks: 100 requests, at most ${worst2} in any minute`);

// ---- fast-scan is wired: Schwab first, Nasdaq second, the answering source reported ----
const fs_src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/\[schwabVolumeSource\(supa\), \{ name: 'nasdaq', ext: nasdaqExt \}\]/.test(fs_src) && /p_source:/.test(fs_src), 'fast-scan asks Schwab first, then Nasdaq, and reports which source answered (vol_feed_status.source)');
globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
