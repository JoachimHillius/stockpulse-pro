// "volume n/a" alerts in fast-scan: extended hours, today's volume unknown -> yesterday's volume is never used. Real fast-scan file, stub database, fake Yahoo.
// TKLF 12/18: $1.45 -> $3.08 pre-market, yesterday's volume 4,811 -> nothing was sent. Made-up quotes otherwise.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const keepAlive = setInterval(() => {}, 1000);
let quotes = [], nasdaq = 0;
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('api.nasdaq.com')) { nasdaq++; throw new TypeError('fetch failed'); }
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('/v7/finance/quote')) return Response.json({ quoteResponse: { result: quotes } });
  if (url.includes('/v8/finance/chart/')) return new Response('', { status: 404 });
  if (url.includes('telegram-outbox')) return Response.json({});
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const minuteAgo = () => new Date(Date.now() - 60_000).toISOString();
let claims = [];
const setup = ({ symbols, ticks, vol = [], claim = () => true }) => {
  DB.calls = []; claims = [];
  DB.tables = { fast_watch: symbols.map(symbol => ({ symbol })), tg_mute: [], telegram_outbox: [], fast_ticks: ticks.map(([symbol, px]) => ({ symbol, px, at: minuteAgo(), pct: 0, vol: 0 })), fast_alerts: [], fast_session: [], vol_accum: vol, tg_state: [], runner_alerts: [], meter_state: [] };
  DB.rpc = { alarm_eval: () => 0, breakout_live: () => [], volna_claim: a => { claims.push(a.p_symbol); return claim(a); } };
};
const pre = (symbol, price, pct, regVol) => ({ symbol, marketState: 'PRE', regularMarketPrice: 1, preMarketPrice: price, preMarketChangePercent: pct, regularMarketChangePercent: 0, regularMarketPreviousClose: 1, regularMarketVolume: regVol });
const texts = () => DB.tables.telegram_outbox.map(r => r.text);

// 1) TKLF: +112% pre-market, up 4.4% in the last minute, no reading for today, yesterday 4,811 shares
quotes = [pre('TKLF', 3.08, 112, 4811)]; setup({ symbols: ['TKLF'], ticks: [['TKLF', 2.95]] }); await call({ force: true });
ok(texts().length === 1 && texts()[0].startsWith('🚀 TKLF') && texts()[0].includes('📊 Volume n/a') && texts()[0].includes('+112% today pre-market') && DB.tables.fast_alerts.length === 1, 'TKLF: +112% pre-market with unknown volume is sent, and says "Volume n/a"');
ok(texts()[0]?.indexOf('Volume n/a') < texts()[0]?.indexOf('STOP TKLF'), 'the volume line sits above the STOP line');
// 2) yesterday's volume is never used, even when it is big
quotes = [pre('BIGY', 3.08, 112, 90_000_000)]; setup({ symbols: ['BIGY'], ticks: [['BIGY', 2.95]] }); await call({ force: true });
ok(texts().length === 1 && texts()[0].includes('Volume n/a') && claims.length === 1, 'a huge yesterday volume does not count either: unknown stays unknown (and the limit is used)');
// 3) known volume under $1M: not sent, and no claim is used
quotes = [pre('KNWN', 3.08, 112, 4811)]; setup({ symbols: ['KNWN'], ticks: [['KNWN', 2.95]], vol: [{ symbol: 'KNWN', d: today, today_vol: 100000, pre_vol: 100000, prev_vol: 5000, updated_at: new Date().toISOString() }] }); await call({ force: true });
ok(texts().length === 0 && claims.length === 0, 'known volume 100,000 x $3.08 = $308K (under $1M): not sent, no "n/a" claim');
// 4) known volume over $1M: sent as before, no "n/a"
quotes = [pre('KNW2', 3.08, 112, 4811)]; setup({ symbols: ['KNW2'], ticks: [['KNW2', 2.95]], vol: [{ symbol: 'KNW2', d: today, today_vol: 2_000_000, pre_vol: 2_000_000, prev_vol: 5000, updated_at: new Date().toISOString() }] }); await call({ force: true });
ok(texts().length === 1 && !texts()[0].includes('Volume n/a') && claims.length === 0, 'known volume $6M: sent as before, without "Volume n/a"');
// 5) the limit says no (4th of the day, or within 30 minutes): nothing is sent
quotes = [pre('LIMT', 3.08, 112, 4811)]; setup({ symbols: ['LIMT'], ticks: [['LIMT', 2.95]], claim: () => false }); await call({ force: true });
ok(texts().length === 0 && DB.tables.fast_alerts.length === 0 && claims.length === 1, 'the shared limit refuses (4th today / inside 30 minutes): no message, no alert row');
// 6) the function is not there yet (SQL not run): nothing is sent, nothing breaks
quotes = [pre('NOFN', 3.08, 112, 4811), pre('KNW2', 3.08, 112, 4811)]; setup({ symbols: ['NOFN', 'KNW2'], ticks: [['NOFN', 2.95], ['KNW2', 2.95]], vol: [{ symbol: 'KNW2', d: today, today_vol: 2_000_000, pre_vol: 2_000_000, prev_vol: 5000, updated_at: new Date().toISOString() }] });
DB.rpc.volna_claim = () => { throw new Error('function public.volna_claim does not exist'); };
const out6 = await call({ force: true });
ok(texts().length === 1 && texts()[0].includes('KNW2') && !texts().some(t => t.includes('NOFN')) && out6 && !out6.error, 'SQL not run yet: the "n/a" alert is held back, the normal $1M alert still goes out, no crash');
// 7) the move and the price
quotes = [pre('SMLL', 3.08, 15, 100)]; setup({ symbols: ['SMLL'], ticks: [['SMLL', 2.95]] }); await call({ force: true });
ok(texts().length === 0 && claims.length === 0, 'a +15% session move with unknown volume: not sent');
quotes = [pre('PENY', 0.25, 80, 100)]; setup({ symbols: ['PENY'], ticks: [['PENY', 0.23]] }); await call({ force: true });
ok(texts().length === 0, 'price $0.25 (under $0.30): not sent');
quotes = [pre('EDGE', 0.30, 20, 100)]; setup({ symbols: ['EDGE'], ticks: [['EDGE', 0.28]] }); await call({ force: true });
ok(texts().length === 1, 'exactly +20% and exactly $0.30: sent');
// 8) down moves too
quotes = [pre('DOWN', 1.0, -25, 100)]; setup({ symbols: ['DOWN'], ticks: [['DOWN', 1.1]] }); await call({ force: true });
ok(texts().length === 1 && texts()[0].startsWith('🔻 DOWN') && texts()[0].includes('Volume n/a'), '-25% pre-market with unknown volume: sent (down moves count too)');
// 9) muted: nothing
quotes = [pre('MUTE', 3.08, 112, 4811)]; setup({ symbols: ['MUTE'], ticks: [['MUTE', 2.95]] }); DB.tables.tg_mute = [{ symbol: 'MUTE' }]; await call({ force: true });
ok(texts().length === 0, 'a muted ticker gets nothing');
// 10) a reading of 0 counts as unknown
quotes = [pre('ZERO', 3.08, 112, 4811)]; setup({ symbols: ['ZERO'], ticks: [['ZERO', 2.95]], vol: [{ symbol: 'ZERO', d: today, today_vol: 0, pre_vol: 0, prev_vol: 5000, updated_at: new Date().toISOString() }] }); await call({ force: true });
ok(texts().length === 1 && texts()[0].includes('Volume n/a'), 'a stored reading of 0 is unknown too');
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(!/a\.px \* x\.vol >= MIN_DOLLARS/.test(src), 'the yesterday-volume line is gone from the file');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); clearInterval(keepAlive); process.exit(fails ? 1 : 0);
