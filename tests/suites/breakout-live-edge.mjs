// Breakout setup, the LIVE side (messages B volume up, C get ready, D breakout) - pure rules first, then the real fast-scan file against a stub database and fake Yahoo.
// CNEY is the example from the spec (top 3.45, setup from 12/16). Made-up numbers otherwise.
import { register } from 'node:module';
import fs from 'node:fs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const B = await import('../../supabase/functions/_shared/breakout.ts');
const S = (o = {}) => ({ boxes: 2, flag: true, id: 1, symbol: 'CNEY', top: 3.45, base_low: 2.47, detected_d: '2026-12-16', run_day: '2026-12-10', c_done: false, d_done: false, b_today: false, ...o });

// texts, character for character
ok(B.textGetReady(S(), 3.10) === '⭐⭐⭐ GET READY CNEY · $3.10 · 11% to the breakout at $3.45\nBoxes 2 of 5 · 🚩\nHistory: 60% broke out within 3 days, 33% fell 10%+\nSTOP CNEY to mute', 'C text matches the spec');
ok(B.textBreakout(S(), 3.50) === "⭐⭐⭐ BREAKOUT CNEY · $3.50 · above $3.45\nSetup from 12/16 · Boxes 2 of 5 · 🚩 · don't chase above $3.62 (+5%)\nBack below $3.45 = failed breakout\nSTOP CNEY to mute", 'D text matches the spec');
ok(B.textBreakout(S(), 3.80).includes('already +10% above, do not chase') && !B.textBreakout(S(), 3.80).includes("don't chase above"), 'D more than 5% above the top: "already +X% above, do not chase"');
ok(B.textVolume(S(), 2.84, { bar: 3.5 }, 824000) === '⭐⭐⭐ VOLUME UP CNEY · $2.84 · 3.5x normal in 15 min\nSetup from 12/16 · breakout above $3.45 (+21%) · Boxes 2 of 5 · 🚩\nVolume today 824K\nSTOP CNEY to mute', 'B text matches the spec');
ok(B.textVolume(S(), 2.84, { bar: 3.5 }, null).includes('Volume n/a') && !/Volume today 0|Volume today$/m.test(B.textVolume(S(), 2.84, { bar: 3.5 }, 0)) && B.textVolume(S(), 2.84, { bar: 3.5 }, 0).includes('Volume n/a'), 'unknown volume reads "Volume n/a", never 0');
ok(B.textVolume(S(), 2.84, { volume: true }, 1_050_000).includes('volume passed 1M shares today') && B.textVolume(S(), 2.84, { volume: true }, 1_050_000).includes('Volume today 1.1M'), 'B when volume passes 1M');

ok(B.textGetReady(S({ flag: false, boxes: 0 }), 3.10).includes('\nBoxes 0 of 5\n') && !B.textGetReady(S({ flag: false }), 3.10).includes('🚩'), 'no red flag: no flag sign');
ok(B.textGetReady(S({ boxes: null }), 3.10).includes('Boxes n/a'), 'no boxes saved yet: "Boxes n/a"');

// where is the price
ok(B.where(3.10, 3.45) === 'near' && B.where(3.0805, 3.45) === 'near' && B.where(3.0, 3.45) === 'far' && B.where(3.5, 3.45) === 'above' && B.where(2.24, 3.45) === 'below' && B.where(2.46, 3.45) === 'far', 'near = within 12% below the top; above = over it; below 65% = over; a dip under the base low (2.46) is just "far"');

// 15-minute bars
const t0 = 1_800_000_000 - (1_800_000_000 % 900);   // a quarter-hour boundary
const mk = (n, v) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * 900, v }));
const bars = [...mk(12, 10000), { t: t0 + 12 * 900, v: 35000 }], now13 = t0 + 13 * 900 + 60;
ok(Math.abs(B.barSurge(bars, now13, () => false).ratio - 3.5) < 1e-9, '35,000 against an average of 10,000 = 3.5x');
ok(B.barSurge(bars, now13, t => t === t0 + 12 * 900) === null, 'the 9:30 bar never counts');
ok(B.barSurge(bars.slice(1), now13, () => false) === null, 'fewer than 12 bars before it: no answer');
ok(B.barSurge([...mk(12, 10000), { t: t0 + 12 * 900, v: 24000 }], now13, () => false) === null, '2.4x is below 2.5x');
ok(B.barSurge(bars, t0 + 12 * 900 + 600, () => false) === null, 'a bar that is not finished yet is not used');

// one pass, with fake claims: nothing goes out twice
const claims = new Set(), ended = [];
const deps = (o = {}) => ({ claim: async (id, k) => { const key = id + k; if (claims.has(key)) return false; claims.add(key); return true; }, end: async id => { ended.push(id); }, bars: async () => bars, etMins: 11 * 60 + 15, nowS: now13, isOpenBar: () => false, ...o });
const q = (px, vol = 0, sk = 'reg') => ({ CNEY: { px, vol, sk } });
let out = await B.breakoutPass([S()], q(3.10), deps({ bars: async () => [] }));
ok(out.length === 1 && out[0].includes('GET READY') && out[0].includes('11%'), 'price 3.10: GET READY');
out = await B.breakoutPass([S({ c_done: true })], q(3.12), deps({ bars: async () => [] }));
ok(out.length === 0, 'again a minute later: nothing (once per setup)');
claims.clear();
out = await B.breakoutPass([S()], q(3.50), deps({ etMins: 11 * 60 + 5 }));
ok(out.length === 1 && out[0].includes('BREAKOUT') && claims.has('1C') && claims.has('1D'), 'price 3.50: BREAKOUT, and "get ready" is taken so it never comes after');
claims.clear();
out = await B.breakoutPass([S({ d_done: true, c_done: true })], q(3.60), deps({ etMins: 11 * 60 + 5 }));
ok(out.length === 0, 'above the top again: no second BREAKOUT');
claims.clear(); ended.length = 0;
out = await B.breakoutPass([S()], q(2.20), deps());
ok(out.length === 0 && ended.join() === '1', 'below 65% of the top (2.24): the setup ends, no message');
out = await B.breakoutPass([S()], q(2.46), deps({ etMins: 11 * 60 + 5 }));
ok(ended.length === 1, 'a dip just under the base low (2.46 vs 2.47) does NOT end it');
claims.clear();
out = await B.breakoutPass([S()], q(2.84, 824000), deps());
ok(out.length === 1 && out[0].startsWith('⭐⭐⭐ VOLUME UP CNEY · $2.84 · 3.5x normal in 15 min') && out[0].includes('Volume today 824K'), 'B: a 3.5x bar at 11:15 with 824K today');
claims.clear();
out = await B.breakoutPass([S({ b_today: true })], q(2.84, 824000), deps());
ok(out.length === 0, 'B already sent today: nothing');
claims.clear();
out = await B.breakoutPass([S()], q(2.84, 1_200_000), deps({ bars: async () => mk(13, 10000), etMins: 11 * 60 + 20 }));
ok(out.length === 1 && out[0].includes('volume passed 1M shares today'), 'B when today\'s volume passes 1M (no big bar)');
claims.clear();
out = await B.breakoutPass([S()], q(2.84, 824000, 'pre'), deps());
ok(out.length === 0, 'B never outside regular hours');
out = await B.breakoutPass([S()], q(3.10, 0, 'pre'), deps({ etMins: 4 * 60 }));
ok(out.length === 1 && out[0].includes('GET READY'), 'C works from 4 AM (pre-market)');
claims.clear();
out = await B.breakoutPass([S()], q(3.10, 0, 'post'), deps({ etMins: 20 * 60 }));
ok(out.length === 0, 'nothing from 8 PM');
out = await B.breakoutPass([S()], q(3.10, 0, 'pre'), deps({ etMins: 3 * 60 + 59 }));
ok(out.length === 0, 'nothing before 4 AM');
claims.clear();
out = await B.breakoutPass([S()], {}, deps());
ok(out.length === 0, 'no quote for the stock: nothing');
let barCalls = 0;
await B.breakoutPass([S()], q(2.84, 100000), deps({ etMins: 11 * 60 + 7, bars: async () => { barCalls++; return bars; } }));
ok(barCalls === 0, 'the bars are only fetched in the first 3 minutes of each quarter hour');

// ---- the red flag from SEC EDGAR (no network: the filing text and the filing list are passed in)
const E = await import('../../supabase/functions/_shared/edgar_flags.ts');
const cney6k = '<html><body><p>Completion of Registered Direct Offering</p><p>As previously disclosed in its Report on Form 6-K furnished to the SEC on December 4, 2026, CN Energy Group. Inc. (the &ldquo;Company&rdquo;) entered into a securities purchase agreement dated December 2, 2026 with certain investors for the sale of Class A ordinary shares, no par value, in a registered direct offering (the &ldquo;Offering&rdquo;). On December 16, 2026, the Company completed the Offering and issued and sold an aggregate of 16,296,288 Class A ordinary shares at US$0.135 per share, for an aggregate purchase price of US$2,199,998.88 before deduction of offering expenses.</p></body></html>';
const f16 = { form: '6-K', date: '2026-12-16', doc: 'cney_6k.htm', acc: '0001477932-26-007597' };
const hit = E.readFilingText(cney6k, f16);
ok(hit && hit.kind === 'sold' && hit.shares === 16296288 && hit.px === 0.135 && hit.event_date === '2026-12-16', 'CNEY 12/16 6-K: 16,296,288 shares sold at $0.135 on 12/16');
ok(E.readFilingText('<p>On December 10, 2026, the Company issued a press release announcing an activated carbon supply contract.</p>', { form: '6-K', date: '2026-12-14', doc: 'a.htm', acc: 'x' }) === null, 'a contract press release is not a flag');
const rs = E.readFilingText('<p>The Company announced that its reverse share split will become effective on December 12, 2026.</p>', { form: '6-K', date: '2026-12-10', doc: 'a.htm', acc: 'x' });
ok(rs && rs.kind === 'reverse split', 'a reverse split is a flag');
const sub = { filings: { recent: { form: ['20-F/A', '6-K', '6-K/A', '6-K', '424B5', '6-K', '6-K'], filingDate: ['2026-12-18', '2026-12-16', '2026-12-15', '2026-12-14', '2026-12-04', '2026-12-04', '2026-11-13'],
  primaryDocument: ['a.htm', 'cney_6k.htm', 'b.htm', 'c.htm', 'd.htm', 'e.htm', 'f.htm'], accessionNumber: ['0001-26-1', '0001477932-26-007597', '0001-26-3', '0001-26-4', '0001-26-5', '0001-26-6', '0001-26-7'] } } };
ok(E.recentFilings(sub, '2026-12-18').length === 6 && E.recentFilings(sub, '2026-12-18')[0].date === '2026-12-18', 'only filings of the last 30 days, newest first (11/13 is too old)');
const asked = [];
const mkDeps = (o = {}) => ({ getJson: async u => { asked.push(u); return sub; }, getText: async u => { asked.push(u); return u.includes('007597') || u.includes('0001477932-26-007597'.replace(/-/g, '')) ? cney6k : '<p>nothing</p>'; }, pause: async () => {}, ...o });
let fl = await E.checkSymbol(1780785, '2026-12-18', mkDeps());
ok(fl.state === 'flag' && fl.kind === 'sold' && fl.px === 0.135 && fl.shares === 16296288 && fl.event_date === '2026-12-16', 'CNEY: the sale that closed 12/16 is found: flag, 16.3M shares at $0.135');
ok(asked.length === 2 && asked[0].startsWith('https://data.sec.gov/submissions/CIK0001780785.json'), `few calls: the list and the newest filing only (${asked.length})`);
fl = await E.checkSymbol(1780785, '2026-12-18', mkDeps({ getJson: async () => null }));
ok(fl.state === 'not checked', 'the list does not answer: "not checked", never "none"');
fl = await E.checkSymbol(1780785, '2026-12-18', mkDeps({ getText: async () => null }));
ok(fl.state === 'flag' && fl.kind === 'offering' && fl.form === '424B5', 'a filing text that does not answer, but a 424B5 prospectus is in the list: flagged by the form');
const subQuiet = { filings: { recent: { form: ['6-K'], filingDate: ['2026-12-14'], primaryDocument: ['c.htm'], accessionNumber: ['0001-26-4'] } } };
fl = await E.checkSymbol(1, '2026-12-18', mkDeps({ getJson: async () => subQuiet, getText: async () => '<p>Regulation FD. press release about a contract.</p>' }));
ok(fl.state === 'none', 'every filing read, nothing found: "none"');
fl = await E.checkSymbol(1, '2026-12-18', mkDeps({ getJson: async () => subQuiet, getText: async () => null }));
ok(fl.state === 'not checked', 'a filing text did not answer and nothing else was found: "not checked", not "none"');
fl = await E.checkSymbol(null, '2026-12-18', mkDeps());
ok(fl.state === 'not checked', 'a stock without an SEC number: "not checked"');
const edgarSrc = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/'User-Agent': SEC_UA/.test(edgarSrc) && /StockPulse Pro research/.test(edgarSrc) && /setTimeout\(r, 200\)/.test(edgarSrc), 'SEC calls say who we are and wait 200 ms between requests (5 per second, the SEC allows 10)');

// the real fast-scan file: a stub database and fake Yahoo, frozen clock (Wednesday 12:00 ET). Nothing is sent anywhere.
const stubUrl = new URL('../lib/stub-supabase.mjs', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('https://esm.sh/@supabase')) return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }; if (s.startsWith('jsr:')) return { url: 'data:text/javascript,', shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => (k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x') } };
const call = async body => (await handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }))).json();
const keepAlive = setInterval(() => {}, 1000);
let quotePx = 2.84, quoteVol = 824000, nasdaqCalls = 0, flushes = 0, barFetches = 0;
const nowSec = Math.floor(Date.now() / 1000), lastStart = nowSec - 900;
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('api.nasdaq.com')) { nasdaqCalls++; throw new TypeError('fetch failed'); }
  if (url.includes('fc.yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A1=test; Path=/' } });
  if (url.includes('getcrumb')) return new Response('crumb123');
  if (url.includes('/v7/finance/quote')) return Response.json({ quoteResponse: { result: [{ symbol: 'CNEY', marketState: 'REGULAR', regularMarketPrice: quotePx, regularMarketChangePercent: 1, regularMarketPreviousClose: 2.8, regularMarketVolume: quoteVol }] } });
  if (url.includes('interval=15m')) { barFetches++; const ts = [], v = []; for (let i = 0; i < 13; i++) { ts.push(lastStart - (12 - i) * 900); v.push(i === 12 ? 35000 : 10000); } return Response.json({ chart: { result: [{ timestamp: ts, indicators: { quote: [{ volume: v }] } }] } }); }
  if (url.includes('telegram-outbox')) { flushes++; return Response.json({}); }
  throw new Error('no network in tests: ' + url);
};
await import('../../supabase/functions/fast-scan/index.ts');
const sent = new Set();
const setup = (live) => { DB.calls = []; DB.tables = { fast_watch: [{ symbol: 'CNEY' }], tg_mute: [], telegram_outbox: [], fast_ticks: [], fast_alerts: [], fast_session: [], vol_accum: [], tg_state: [] };
  DB.rpc = { alarm_eval: () => 0, breakout_live: () => live, breakout_claim: a => { const k = a.p_id + a.p_kind; if (sent.has(k)) return false; sent.add(k); return true; }, breakout_end: () => null }; flushes = 0; barFetches = 0; };
const texts = () => DB.tables.telegram_outbox.map(r => r.text);
const live1 = [{ id: 7, symbol: 'CNEY', top: '3.45', base_low: '2.47', detected_d: '2026-12-16', run_day: '2026-12-10', c_done: false, d_done: false, b_today: false, boxes: 2, flag: true }];
sent.clear(); setup(live1); quotePx = 2.84; quoteVol = 824000; await call({ force: true });
ok(texts().length === 1 && texts()[0].includes('VOLUME UP CNEY · $2.84 · 3.5x normal in 15 min') && texts()[0].includes('Volume today 824K') && texts()[0].includes('Boxes 2 of 5 · 🚩') && barFetches === 1 && flushes >= 1, `fast-scan: B goes into the outbox and is flushed (${texts().length} message, ${barFetches} bar fetch)`);
setup(live1); await call({ force: true });
ok(texts().length === 0, 'the same minute again (job ran twice): no duplicate');
sent.clear(); setup(live1); quotePx = 3.50; quoteVol = 0; await call({ force: true });
ok(texts().some(t => t.includes('BREAKOUT CNEY · $3.50 · above $3.45')), 'fast-scan: price 3.50 sends BREAKOUT');
setup([]); await call({ force: true });
ok(texts().length === 0, 'no active setup: no breakout message');
setup(live1); DB.tables.tg_mute = [{ symbol: 'CNEY' }]; DB.rpc.breakout_live = () => live1.filter(s => !DB.tables.tg_mute.some(m => m.symbol === s.symbol)); sent.clear(); await call({ force: true });
ok(texts().length === 0, 'a muted ticker gets nothing');
setup(live1); DB.rpc.breakout_live = () => { throw new Error('function does not exist'); }; await call({ force: true });
ok(true, 'the migration not applied yet: the scan carries on');
ok(nasdaqCalls === 0, `no Nasdaq call from the breakout code (${nasdaqCalls})`);

// the file itself
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
ok(/breakout_live/.test(src) && src.indexOf('breakout_live') > src.indexOf("rpc('alarm_eval')"), 'the breakout pass runs after the prices are stored and the alarms are evaluated');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); clearInterval(keepAlive); process.exit(fails ? 1 : 0);
