// Same-day pattern "jump, sideways, breakout": pure rules first (TKLF 12/18 is the real example), then the texts and one pass with fake claims.
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const I = await import('../../supabase/functions/_shared/intraday.ts');
// TKLF, 5-minute bars (high / low / close), New York time on 12/18. 12/18 is winter time: 06:00 ET = 11:00 UTC.
const base = Date.parse('2026-12-18T11:00:00Z') / 1000;
const raw = `06:00 1.90/1.55/1.65, 06:05 1.90/1.45/1.78, 06:10 1.95/1.58/1.61, 06:15 2.13/1.59/2.10, 06:20 2.15/1.94/2.11, 06:25 2.11/1.88/2.03, 06:30 2.18/1.98/2.07, 06:35 2.14/2.00/2.12, 06:40 2.23/2.08/2.22, 06:45 2.28/2.08/2.10, 06:50 2.16/2.05/2.09, 06:55 2.43/2.09/2.40, 07:00 2.47/2.10/2.32, 07:05 2.55/2.28/2.45, 07:10 2.67/2.38/2.56, 07:15 2.91/2.56/2.84, 07:20 3.08/2.78/2.79`;
const tklf = raw.split(', ').map(r => { const [hm, v] = r.split(' '), [h, l, c] = v.split('/').map(Number), [hh, mm] = hm.split(':').map(Number); return { t: base + (hh - 6) * 3600 + mm * 60, hi: h, lo: l, c }; });
const clock = t => new Date((t - 5 * 3600) * 1000).toISOString().slice(11, 16);   // ET clock for winter time
const upTo = i => tklf.slice(0, i + 1);
let setupAt = null, breakAt = null;
for (let i = 0; i < tklf.length; i++) { const st = I.scan(upTo(i)); if (st.setup && !setupAt) setupAt = clock(tklf[i].t); if (st.breakout && !breakAt) breakAt = clock(tklf[i].t); }
ok(setupAt === '06:30', `TKLF: the setup is found at ${setupAt} (10 minutes after the jump top at 06:20), before the breakout`);
ok(breakAt === '06:55', `TKLF: the breakout is found at ${breakAt} (06:55 to 06:59 is the 06:55 bar)`);
let st = I.scan(upTo(10));   // up to 06:50
ok(st.phase === 'side' && st.L === 1.45 && st.T === 2.15 && st.Ls === 1.88 && st.Hs === 2.28, `at 06:50: jump from 1.45 to 2.15, sideways between 1.88 and 2.28 (${st.L}, ${st.T}, ${st.Ls}, ${st.Hs})`);
st = I.scan(tklf);
ok(st.breakout && st.breakout.Hs === 2.28 && st.breakout.Ls === 1.88 && st.breakout.minutes === 35 && Math.round((st.breakout.T / st.breakout.L - 1) * 100) === 48, 'at the breakout: above 2.28, 35 minutes sideways, jumped +48%');
ok(I.scan(upTo(9)).breakout === null && I.scan(upTo(10)).breakout === null, 'no breakout at 06:40, 06:45 or 06:50: highs of 2.23 and 2.28 are less than 3% above the box, they only widen it');
ok(I.scan(upTo(2)).setup === null && I.scan(upTo(4)).setup === null, 'nothing yet while the price is still climbing (06:10, 06:20)');

// ── the rules, one at a time (made-up prices, 5-minute points) ───────────────────────────────────
const P = (arr, t0 = base) => arr.map(([hi, lo], i) => ({ t: t0 + i * 300, hi, lo }));
const good = [[1.2, 1.0], [1.5, 1.2], [1.7, 1.4], [1.7, 1.45], [1.65, 1.45], [1.68, 1.46]];   // low 1.0, top 1.7 (+70%), then 15 min sideways
ok(I.scan(P(good)).setup !== null, 'a clean pattern is found');
ok(I.scan(P([[1.2, 1.0], [1.25, 1.1], [1.28, 1.2], [1.27, 1.2], [1.27, 1.2], [1.27, 1.2]])).setup === null, 'a +28% climb is not a jump (30% needed)');
ok(I.scan(P(good.slice(0, 4))).setup === null && I.scan(P(good.slice(0, 4))).phase === 'side', '5 minutes of sideways is not enough yet');
ok(I.scan(P(good.slice(0, 5))).setup !== null, '10 minutes of sideways is enough');
ok(I.scan(P([[1.2, 1.0], [1.5, 1.2], [1.7, 1.4], [1.6, 1.3], [1.6, 1.3], [1.6, 1.3]])).setup === null, 'the low (1.3) is under half of the jump (1.35): not a pattern');
ok(I.scan(P([[1.2, 1.0], [1.5, 1.2], [1.7, 1.4], [1.6, 1.36], [1.6, 1.36], [1.6, 1.36]])).setup !== null, 'a low of 1.36 (just above half) still counts');
ok(I.scan(P([...good, [1.74, 1.6]])).breakout === null && I.scan(P([...good, [1.76, 1.6]])).breakout !== null, 'a breakout needs 3% above the sideways high (1.7 -> 1.751): 1.74 is not, 1.76 is');
const long = [...good, ...Array.from({ length: 41 }, () => [1.68, 1.5])];   // 4 hours later
ok(I.scan(P(long)).setup !== null && I.scan(P([...long, ...Array.from({ length: 5 }, () => [1.68, 1.5])])).phase === 'watch', 'after 4 hours of sideways the pattern is over');
ok(I.scan(P([[1.2, 1.0], [1.5, 1.2], [1.7, 1.4], [1.9, 1.7]])).breakout === null && I.scan(P([[1.2, 1.0], [1.5, 1.2], [1.7, 1.4], [1.9, 1.7]])).phase === 'up', 'a break above the top within 5 minutes is just the climb going on, not a breakout');
const day = I.scan(P([[1.2, 1.0], [1.5, 1.2], [1.7, 1.4], [1.65, 1.45], [1.65, 1.45], [1.65, 1.45]]).map((p, i) => i === 0 ? { ...p, lo: 1.2, low0: 1.0 } : p));
ok(day.setup !== null, 'the price memory may start late: the day\'s low (low0) from the session is used for the jump');

// ── texts ───────────────────────────────────────────────────────────────────────────────────────
const bx = { boxes: 2, float_shares: 364000, flag_state: 'none' };
const sBox = { Hs: 2.28, Ls: 1.88, minutes: 35, T: 2.15, L: 1.45, t: 0 };
ok(I.textSetup('TKLF', 2.12, sBox, bx, 'volume n/a') === '⭐⭐⭐ SETUP TODAY TKLF · $2.12 · breakout above $2.28\nJumped +48%, sideways for 35 min between $1.88 and $2.28\nBoxes: 2 of 5 · Float 364K\nStop idea: below $1.88 · volume n/a\nSTOP TKLF to mute', 'SETUP text matches the spec');
ok(I.textSetup('TKLF', 2.12, sBox, { ...bx, flag_state: 'flag' }, 'volume n/a').includes('Boxes: 2 of 5 · Float 364K · 🚩\n'), 'a red flag shows 🚩');
ok(I.textSetup('TKLF', 2.12, sBox, { ...bx, flag_state: 'not checked' }, 'volume n/a').includes('share sale: not checked') && I.textSetup('TKLF', 2.12, sBox, null, 'volume n/a').includes('Boxes: n/a · Float n/a · share sale: not checked'), 'a source that does not answer says "not checked", never "none"');
I.HISTORY.ran20 = 35; I.HISTORY.stop = 58; I.HISTORY.cases = 52;
ok(I.textBreakout('TKLF', 2.35, sBox, bx) === "⭐⭐⭐ BREAKOUT TODAY TKLF · $2.35 · above $2.28\nBoxes: 2 of 5 · Float 364K · don't chase above $2.39 (+5%)\nHistory: 35% ran 20%+ more, 58% also fell to the stop (52 cases)\nSTOP TKLF to mute", 'BREAKOUT text matches the spec');
ok(I.textBreakout('TKLF', 2.60, sBox, bx).includes('already +14% above, do not chase') && !I.textBreakout('TKLF', 2.60, sBox, bx).includes("don't chase above"), 'more than 5% above the box: "already +14% above, do not chase"');
I.HISTORY.ran20 = 0; I.HISTORY.stop = 0; I.HISTORY.cases = 0;

// ── one pass: once per pattern, breakout replaces the setup, nothing for old breakouts ───────────────
const claimed = new Set();
const deps = (nowS, o = {}) => ({ claim: async (s, k) => { const key = s + k; if (claimed.has(key)) return false; claimed.add(key); return true; }, boxes: async () => bx, nowS, ...o });
const toPts = arr => arr.map(b => ({ t: b.t, hi: b.hi, lo: b.lo }));
const quotes = (px, sk = 'pre', vol = 0) => ({ TKLF: { px, vol, sk } });
let out = await I.intradayPass({ TKLF: toPts(upTo(7)) }, quotes(2.12), deps(tklf[7].t + 120));
ok(out.length === 1 && out[0].startsWith('⭐⭐⭐ SETUP TODAY TKLF · $2.12') && out[0].includes('volume n/a'), 'at 06:35: SETUP TODAY goes out (pre-market: volume n/a)');
out = await I.intradayPass({ TKLF: toPts(upTo(8)) }, quotes(2.2), deps(tklf[8].t + 120));
ok(out.length === 0, 'a minute later: nothing (once per pattern)');
out = await I.intradayPass({ TKLF: toPts(tklf.slice(0, 12)) }, quotes(2.35), deps(tklf[11].t + 120));
ok(out.length === 1 && out[0].startsWith('⭐⭐⭐ BREAKOUT TODAY TKLF · $2.35 · above $2.28'), 'at 06:55: BREAKOUT TODAY goes out');
out = await I.intradayPass({ TKLF: toPts(tklf.slice(0, 13)) }, quotes(2.4), deps(tklf[12].t + 120));
ok(out.length === 0, 'and only once');
claimed.clear();
out = await I.intradayPass({ TKLF: toPts(tklf.slice(0, 12)) }, quotes(2.35), deps(tklf[11].t + 120));
ok(out.length === 1 && out[0].includes('BREAKOUT') && claimed.has('TKLFS') && claimed.has('TKLFB'), 'a breakout seen first: only BREAKOUT is sent, the setup message is taken silently (no doubles)');
claimed.clear();
out = await I.intradayPass({ TKLF: toPts(tklf.slice(0, 12)) }, quotes(2.35), deps(tklf[11].t + 3600));
ok(out.length === 0 && claimed.size === 0, 'a breakout that is an hour old is not sent late');
out = await I.intradayPass({ TKLF: toPts(tklf.slice(0, 12)) }, quotes(2.20), deps(tklf[11].t + 120));
ok(out.length === 0, 'the price is already back inside the box: no breakout message');
out = await I.intradayPass({ TKLF: toPts(upTo(7)) }, {}, deps(tklf[7].t + 120));
ok(out.length === 0, 'no quote for the stock: nothing');
out = await I.intradayPass({ TKLF: toPts(upTo(7)) }, quotes(2.12, 'reg', 824000), deps(tklf[7].t + 120, { boxes: async () => { throw new Error('boxes failed'); } }));
ok(out.length === 1 && out[0].includes('share sale: not checked') && out[0].includes('volume 824K'), 'the boxes could not be worked out: still sent, "not checked"; regular hours show the volume');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
