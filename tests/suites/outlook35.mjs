// STEP 169: the "next 3-5 days" meter — signal rules, meter cut-offs, "Check:" list, Telegram once-only + New York time check. Made-up prices, fake Yahoo, no Telegram.
import { register } from 'node:module';
import { addTierToText } from '../../supabase/functions/_shared/tier.js';
import { messagesFor, stockSpecific, ETF_LEVERAGE, etfLine, premarketFlags, convictionText, decideMessages, familyOf, PATTERN_LABEL, CTX_LABEL, LIGHT_ICON, MIN_CASES, SIGNALS, agreeing, candleMetrics, contextTags, convictionFor, convictionLabel, convictionStats, describeToday, namedTypes, passingSignals, sequencesAt, singlePatternAt, sizeBucket, candleOf, checkList, countedSignals, flagsOf, lightOfStats, meterFor, meterPos, rsiSeries, shouldSend, slotNow, splitTrainTest, statsOf, telegramText, whyOf } from '../../supabase/functions/outlook35/rules.js';
const PATTERN_NAMES = Object.keys(PATTERN_LABEL);
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- five meter colours, most bullish to most bearish; each cut-off tested at its edge (n >= 40, else yellow "not enough data")
const S = (n, up5, avg5) => ({ n, up5, avg5 });
const L = (up5, avg5, n = 100) => lightOfStats(S(n, up5, avg5));
ok(L(62, 1.5, 40) === 'green' && L(61.9, 3) === 'blue' && L(70, 1.4) === 'blue', 'green: 62% up AND +1.5% average; just under either → blue');
ok(L(57, 0.1) === 'blue' && L(56.9, 0.1) === 'yellow' && L(57, 0) === 'yellow' && L(57, -0.1) === 'orange', 'blue: 57% up AND average above 0; at 0 → yellow, below 0 → orange');
ok(L(48.1, 0) === 'yellow' && L(55, 0.5) === 'yellow' && L(48, 0.5) === 'orange' && L(55, -0.1) === 'orange', 'orange: 48% or less up, or average below 0; between → yellow');
ok(L(42, 0.5) === 'red' && L(42.1, 0.5) === 'orange' && L(55, -1.0) === 'red' && L(55, -0.9) === 'orange' && L(40, 3) === 'red', 'red: 42% or less, or −1.0% or worse (wins even with a high average)');
ok(lightOfStats(S(39, 90, 5)) === 'yellow' && lightOfStats(S(39, 10, -5)) === 'yellow' && lightOfStats(null) === 'yellow', 'under 40 cases → yellow (not enough data)');
ok(['green', 'blue', 'yellow', 'orange', 'red'].map((c) => LIGHT_ICON[c]).join('') === '🟢🔵🟡🟠🔴', 'icons 🟢 🔵 🟡 🟠 🔴');
for (const light of ['blue', 'yellow', 'orange']) ok(!shouldSend({ light, lastSent: 'green' }) && decideMessages({ light, lastLight: 'green', convLabel: 'LOW', convDir: 'up', lastConv: '' }).length === 0, `${light} → no Telegram message`);
ok(meterPos(S(50, 64.4, 1)) === 64 && meterPos(null) === 50, 'needle position = the odds');

// ---- signals
const bar = (o, h, l, c, date = '2026-01-01') => ({ date, o, h, l, c });
ok(candleOf([bar(10, 10.1, 9, 9.5), bar(9.4, 10.2, 9.3, 10.1)], 1) === 'bullEngulf' && candleOf([bar(9, 10.1, 8.9, 10), bar(10.1, 10.2, 8.5, 8.8)], 1) === 'bearEngulf', 'candles: bullish and bearish engulfing');
ok(candleOf([bar(9.6, 10.02, 8, 10)], 0) === 'hammer' && candleOf([bar(10, 11, 9, 10.05)], 0) === 'doji' && candleOf([bar(10, 11, 9, 10.8)], 0) === '', 'candles: hammer, doji, and a plain candle is none');
const base = { price: 100, rsi: 50, nearLow60: 20, move6: 0, move1: 0, move5: 0, sma50: 100, sma100: 100, sma200: 100, d50: 0, d100: 0, d200: 0, oil5: 0, sector1: 0, sector5: 0, spy1: 0, spy5: 0, qqq1: 0, qqq5: 0, vix: 15, vix5: 0, candle: '', semis: false };
const has = (patch, name) => flagsOf({ ...base, ...patch }).includes(name);
ok(has({ nearLow60: 3, rsi: 39.9 }, 'A_other_above200') && !has({ nearLow60: 3.1, rsi: 30 }, 'A_other_above200') && !has({ nearLow60: 2, rsi: 40 }, 'A_other_above200'), 'pullback: within 3% of the 60-day low and RSI under 40');
ok(has({ nearLow60: 1, rsi: 30, semis: true, price: 90, d200: -10, sma200: 100 }, 'A_semi_below200') && has({ nearLow60: 1, rsi: 30, price: 110, sma200: 100 }, 'A_other_above200'), 'pullback is split: semis vs others, below vs above the 200-day');
ok(has({ move6: -10 }, 'B_drop10') && has({ move6: -15 }, 'B_drop10') && has({ move6: -15.1 }, 'B_drop15') && !has({ move6: -9.9 }, 'B_drop10'), 'sharp drop: 10–15% and over 15% in 6 days');
ok(has({ oil5: -5.1 }, 'C_oilDown') && has({ oil5: 5.1 }, 'C_oilUp') && !has({ oil5: 5 }, 'C_oilUp'), 'oil: more than 5% either way');
ok(has({ sector5: -3 }, 'D_sectorDown') && has({ spy5: -2, qqq5: -2 }, 'E_marketDown') && !has({ spy5: -2, qqq5: -1 }, 'E_marketDown') && has({ vix: 25 }, 'E_vixHigh') && has({ vix5: 25 }, 'E_vixJump'), 'sector, market (SPY and QQQ together) and VIX signals');
ok(has({ d50: -1, d100: -1, d200: -1 }, 'F_below200') && has({ d50: 2, d100: 3, d200: 4 }, 'F_aboveAll') && !has({ d50: 2, d100: -3, d200: 4 }, 'F_aboveAll'), 'moving averages: below / above');
const rsi = rsiSeries(Array.from({ length: 40 }, (_, i) => 100 - i));
ok(rsi[39] < 1 && rsi[5] === null && rsi[14] !== null, 'RSI of a straight fall is near 0');

// ---- a signal counts only with 40+ test cases; the meter uses the biggest set of counted signals that still has 40 test cases
const ev = (date, flags, ret5, ret3 = ret5 / 2, reach = 4) => ({ sym: 'TSLA', date, flags, ret3, ret5, reach });
const rows = [];
for (let i = 0; i < 60; i++) rows.push(ev('2024-03-01', ['A_other_below200', 'B_drop15'], 5, 2, 6));
for (let i = 0; i < 45; i++) rows.push(ev('2024-04-01', ['B_drop15'], 4));
for (let i = 0; i < 39; i++) rows.push(ev('2024-05-01', ['G_hammer'], 5));
for (let i = 0; i < 50; i++) rows.push(ev('2022-05-01', ['B_drop15'], -3));
const counted = countedSignals(rows);
ok(counted.B_drop15 && counted.A_other_below200 && !counted.G_hammer, 'G_hammer has 39 test cases → "not enough data", does not count; the old (2022) cases are training only');
ok(splitTrainTest(rows).train.length === 50 && splitTrainTest(rows).test.length === 144, 'train = up to 2023, test = 2024 onward');
const m = meterFor(['A_other_below200', 'B_drop15', 'G_hammer'], rows);
ok(m.light === 'green' && m.used.join() === 'B_drop15' && m.stats.n === 105 && m.trainStats.n === 50, `combination chosen on the train years (only B_drop15 has 40+ train cases); its test years: n=${m.stats?.n} → ${m.light}`);
const only = meterFor(['G_hammer'], rows), none = meterFor([], rows);
ok(only.light === 'yellow' && only.stats === null && none.light === 'yellow' && none.used.length === 0, 'no counted signal active → yellow, no odds');
ok(statsOf([ev('2024-01-01', [], 10, 4, 6), ev('2024-01-02', [], -2, -1, 2)]).up5 === 50 && statsOf([ev('2024-01-01', [], 10, 4, 6), ev('2024-01-02', [], -2, -1, 2)]).reach5 === 50, 'stats: up %, reach share');

// ---- the "Check:" list names the bearish items
const bear = { ...base, oil5: 6, sector5: -3.1, d200: -4, d50: -2, d100: -3, spy5: -2.5, qqq5: -3, vix: 27, candle: 'bearEngulf' };
const list = checkList(bear, { sectorName: 'SMH', badHeadlines: 3 });
ok(list.includes('Oil +6% this week') && list.includes('SMH −3.1% in 5 days') && list.includes('below the 200-day') && list.includes('3 negative headlines') && list.includes('VIX 27') && list.includes('bearish engulfing candle'), `Check list: ${list.join(' · ')}`);
ok(checkList(base, { badHeadlines: 1 }).length === 0, 'nothing bearish → empty list');
ok(whyOf({ ...base, move6: -16, rsi: 31, oil5: -5.4 }) === 'down 16% in 6d, RSI 31, oil −5%', `why line: ${whyOf({ ...base, move6: -16, rsi: 31, oil5: -5.4 })}`);


// ---- STEP 170: candle size and shape, named candles, context, sequences, Single Pattern, conviction
const flat20 = Array.from({ length: 20 }, () => bar(100, 101.5, 98.5, 101));   // 20 days with a body of 1 and a range of 3
const withLast = (last, ...before) => [...flat20, ...before, last];
const mt = (last, ...before) => { const bars = withLast(last, ...before); return candleMetrics(bars, bars.length - 1); };
ok(sizeBucket(0.49) === 'small' && sizeBucket(0.5) === 'normal' && sizeBucket(1.5) === 'normal' && sizeBucket(1.51) === 'large' && sizeBucket(2.5) === 'large' && sizeBucket(2.51) === 'vlarge', 'body size buckets: small < 0.5, normal, large > 1.5, very large > 2.5 (times the 20-day average body)');
ok(Math.abs(mt(bar(100, 103, 99, 102.5)).bodyX - 2.5) < 1e-9 && mt(bar(100, 103, 99, 102.5)).green === true && mt(bar(102.5, 103, 99, 100)).green === false, 'body size = body ÷ the 20-day average body; green and red are kept apart');
const wk = mt(bar(100, 110, 90, 104));   // range 20: body 4, upper wick 6, lower wick 10
ok(Math.abs(wk.upper - 0.3) < 1e-9 && Math.abs(wk.lower - 0.5) < 1e-9 && Math.abs(wk.bodyPct - 0.2) < 1e-9 && Math.abs(wk.closePos - 0.7) < 1e-9, 'wick % of the range, body % and the close position (0 = low, 1 = high)');
ok(mt(bar(100, 103, 97, 100)).rangeAtr > 0 && Math.abs(mt(bar(100, 106, 94, 100)).rangeAtr - 12 / ((13 * 3 + 12) / 14)) < 1e-9, 'range = high − low ÷ ATR(14)');
const types = (o, h, l, c) => namedTypes(mt(bar(o, h, l, c)));
ok(types(100, 110.4, 99.8, 110).join() === 'fullGreen' && types(110, 110.2, 99.6, 100).join() === 'fullRed' && !types(100, 110, 99, 108).includes('fullGreen'), 'full green / full red: body 85%+ of the range');
ok(types(100, 108, 99, 100.5).join() === 'upperWick,doji' || types(100, 108, 99, 100.5).includes('upperWick'), 'long upper wick: 50%+ of the range');
ok(types(100, 100.5, 92, 99).includes('lowerWick') && !types(100, 102, 98, 99.5).includes('lowerWick'), 'long lower wick / hammer: 50%+ of the range');
ok(types(100, 106, 96, 103.5).includes('spinning') && !types(100, 109, 99.8, 102.5).includes('spinning') && !types(100, 105, 95, 100.5).includes('spinning') && !types(100, 110, 99.5, 103.5).includes('spinning'), '50/50 candle: body 30–60% of the range with about equal wicks');
ok(types(100, 105, 95, 100.8).includes('doji') && !types(100, 105, 95, 101.2).includes('doji'), 'doji: body 10% or less of the range');
// context mapping for the indecision candles
const ctxBase = { ...base, nearLow60: 2, nearHigh60: 40, rsi: 28, d50: -4, d100: -6, d200: 5, sector5: -2, oil5: -6, spy5: -1, qqq5: -2, prevBig: 'red' };
const tags = contextTags(ctxBase);
ok(['loc_low60', 'rsi_lt30', 'ma50_below', 'ma100_below', 'ma200_above', 'sector_down', 'oil_down', 'mkt_down', 'after_bigRed'].every(t => tags.includes(t)) && !tags.includes('loc_high60') && !tags.includes('hot'), `context tags for a doji near the low: ${tags.join(', ')}`);
ok(contextTags({ ...base, nearLow60: 30, nearHigh60: 2, rsi: 75, d50: 12, d100: 15, d200: 20 }).filter(t => ['loc_high60', 'rsi_gt70', 'far50', 'hot'].includes(t)).length === 4 && contextTags({ ...base, nearLow60: 30, nearHigh60: 30, rsi: 50, d50: 0.5 }).includes('loc_mid') && contextTags({ ...base, d50: 0.5 }).includes('touch50'), 'near the high, RSI over 70, far above the 50-day, "hot", mid-range and touching the 50-day');
ok(flagsOf({ ...base, ...ctxBase, named: ['doji'] }).includes('X_doji__loc_low60') && flagsOf({ ...base, ...ctxBase, named: ['doji'] }).includes('X_doji__oil_down') && !flagsOf({ ...base, ...ctxBase, named: ['lowerWick'] }).some(n => n.startsWith('X_')), 'a doji is tested per context (X_doji__…); a plain lower wick has no context flags');
ok(Object.keys(SIGNALS).filter(n => n.startsWith('X_')).length === 5 * Object.keys(CTX_LABEL).length && SIGNALS.X_doji__loc_low60 === 'Doji at the 60-day low', 'every context flag has a readable label');
// sequences
const R_ = (o, c) => bar(o, Math.max(o, c) + 0.3, Math.min(o, c) - 0.3, c), seqOf = (...bars) => { const all = [...flat20, ...bars], i = all.length - 1; return sequencesAt(all, i, candleMetrics(all, i), candleMetrics(all, i - 1), -8); };
ok(seqOf(R_(100, 99), R_(99, 98), R_(98, 97)).includes('red3') && seqOf(R_(100, 101), R_(101, 102), R_(102, 103)).includes('green3'), 'sequences: 3 red / 3 green candles in a row');
ok(seqOf(R_(103, 100), R_(100, 98), R_(98, 97.2)).includes('shrinkRed') && !seqOf(R_(103, 101), R_(101, 98), R_(98, 94)).includes('shrinkRed'), 'sequences: shrinking red bodies after a drop');
ok(seqOf(R_(104, 100), bar(101, 103, 101, 102)).includes('bigRedInside') && seqOf(R_(104, 100), bar(100, 101, 99, 100.05)).includes('bigRedDoji') && seqOf(R_(104, 100), bar(99.5, 99.6, 95, 99.4)).includes('bigRedHammer'), 'sequences: a large red candle, then an inside day / a doji / a hammer');
ok(seqOf(R_(100, 100.5), bar(98.5, 100, 98.4, 99.6)).includes('gapDownUp') && !seqOf(R_(100, 100.5), bar(100.2, 101, 99, 99.6)).includes('gapDownUp'), 'sequences: gap down, then closed above the open');
// Single Pattern copy of refresh_single_pattern: 5 down closes then a doji on more volume than the 20-day average
const hist = Array.from({ length: 60 }, (_, k) => ({ date: '2026-01-01', o: 100, h: 101, l: 99, c: 100, v: 1e6 }));
for (let k = 0; k < 6; k++) hist[54 + k] = { ...hist[54 + k], c: 110 - k, o: 110 - k, h: 111, l: 90 };   // closes 110 109 108 107 106 105 (i-6 … i-1)
const sig = (last) => singlePatternAt([...hist, last], 60);
ok(sig({ date: 'x', o: 104.5, h: 108, l: 101, c: 104.6, v: 2e6 }) === 'large' && sig({ date: 'x', o: 104.5, h: 108, l: 101, c: 104.6, v: 5e5 }) === null, 'Single Pattern (large): doji after 5 straight down closes needs volume over the 20-day average');
ok(sig({ date: 'x', o: 105.5, h: 108, l: 101, c: 104.2, v: 2e6 }) === 'near' && sig({ date: 'x', o: 105, h: 111, l: 101, c: 108, v: 2e6 }) === null, 'Single Pattern (near): a red body up to 30%; a big green candle is nothing');
const hist2 = hist.map((b, k) => (k === 58 ? { ...b, c: 99 } : b));
ok(singlePatternAt([...hist2, { date: 'x', o: 104.5, h: 108, l: 101, c: 104.6, v: 2e6 }], 60) === null, 'Single Pattern: one up close in the run → no pattern');
ok(PATTERN_NAMES.join() === 'large,near,penny' && SIGNALS.P_large === 'Single Pattern (large)', 'the pattern names the pop-up can show: large, near, penny');
// conviction: passing signals chosen on the train years, counted by direction, bucketed 1/2/3/4+
const mk = (date, flags, ret5) => ({ sym: 'TSLA', date, flags, ret3: ret5 / 2, ret5, reach: 4 });
const cv = [];
for (let i = 0; i < 50; i++) cv.push(mk('2022-01-01', ['C_oilDown', 'D_sectorDown'], 4), mk('2022-01-01', ['F_below50'], -3), mk('2022-01-01', [], 1));
for (let i = 0; i < 45; i++) cv.push(mk('2024-01-01', ['C_oilDown', 'D_sectorDown'], 3), mk('2024-01-01', ['C_oilDown'], 2), mk('2024-01-01', ['F_below50'], -2));
for (let i = 0; i < 20; i++) cv.push(mk('2024-02-01', ['C_oilDown', 'D_sectorDown'], -1));
const pass = passingSignals(cv);
ok(pass.C_oilDown === 'up' && pass.D_sectorDown === 'up' && pass.F_below50 === 'down', `passing signals: direction from the train years (${JSON.stringify(pass)})`);
ok(agreeing(['C_oilDown', 'D_sectorDown'], pass).k === 2 && agreeing(['C_oilDown', 'F_below50'], pass).dir === null && agreeing(['F_below50'], pass).dir === 'down', 'conviction count: signals that agree; a tie means no direction');
const cst = convictionStats(cv, pass);
ok(cst.up2.n === 65 && cst.up1.n === 45 && cst.down1.n === 45, 'conviction buckets (test years): 1, 2, 3, 4+ agreeing');
ok(convictionLabel('up', { n: 40, up5: 68, avg5: 3 }) === 'HIGH' && convictionLabel('up', { n: 39, up5: 90, avg5: 9 }) === 'LOW' && convictionLabel('down', { n: 50, up5: 32, avg5: -3 }) === 'HIGH' && convictionLabel('down', { n: 50, up5: 35, avg5: -3 }) === 'MEDIUM' && convictionLabel('up', { n: 50, up5: 64, avg5: 2 }) === 'MEDIUM' && convictionLabel('up', { n: 50, up5: 61, avg5: 2 }) === 'LOW' && convictionLabel(null, null) === 'LOW', 'conviction label: HIGH 68%+ (32% or less) with 40+ cases, MEDIUM = meter cut-offs, otherwise LOW; never HIGH under 40 cases');
// STEP 171: a family is one vote; the combination is chosen without looking at the test years
ok(familyOf('A_semi_below200') === 'setup' && familyOf('B_drop15') === 'setup' && familyOf('C_oilUp') === 'oil' && familyOf('D_sectorUp') === 'sector' && familyOf('E_vixHigh') === 'market' && familyOf('F_below50') === 'moving averages'
  && ['SZ_small_red', 'RNG_wide', 'CP_top', 'N_fullRed', 'G_doji', 'X_doji__loc_low60'].every(n => familyOf(n) === 'candle') && familyOf('Q_red3') === 'sequence' && familyOf('P_large') === 'Single Pattern', 'every signal belongs to one family');
const dojiPass = { G_doji: 'up', X_doji__loc_low60: 'up', X_doji__rsi_lt30: 'up', X_doji__oil_down: 'up', C_oilDown: 'up' };
const dojiVote = agreeing(['G_doji', 'X_doji__loc_low60', 'X_doji__rsi_lt30', 'X_doji__oil_down', 'C_oilDown'], dojiPass);
ok(dojiVote.k === 2 && dojiVote.families.join() === 'oil,candle', `one doji with 3 context flags counts as 1 family (${dojiVote.families.join(', ')})`);
const mixedVote = agreeing(['X_doji__loc_low60', 'N_fullRed', 'C_oilDown'], { X_doji__loc_low60: 'up', N_fullRed: 'down', C_oilDown: 'up' });
ok(mixedVote.k === 1 && mixedVote.families.join() === 'oil', 'a family with an up and a down signal counts as neither');
ok(agreeing(['C_oilDown', 'F_below50'], { C_oilDown: 'up', F_below50: 'down' }).dir === null, 'one family up, one down → no direction');
// a combination that is only good in the test years is not picked (train years decide)
const tr = [], ev2 = (date, flags, ret5) => ({ sym: 'TSLA', date, flags, ret3: ret5 / 2, ret5, reach: 4 });
for (let i = 0; i < 60; i++) tr.push(ev2('2022-01-01', ['T1', 'T2'], -2), ev2('2022-01-01', ['T1'], 3));   // train: T1 alone is fine, T1+T2 is bad
for (let i = 0; i < 60; i++) tr.push(ev2('2024-01-01', ['T1', 'T2'], 6), ev2('2024-01-01', ['T1'], -1));  // test: T1+T2 looks great, T1 alone is poor
const pick = meterFor(['T1', 'T2'], tr);
ok([...pick.used].sort().join() === 'T1,T2' && pick.trainStats.n === 60 && pick.stats.n === 60, 'the biggest combination with 40+ TRAIN cases is picked (by size, not by how it did later)');
const tr2 = tr.filter(r => !(r.flags.length === 2 && r.date < '2023'));   // now T1+T2 has no train cases
const pick2 = meterFor(['T1', 'T2'], tr2);
ok(pick2.used.join() === 'T1' && pick2.light !== 'green' && pick2.stats.n === 120 - 0 - 60 + 60, `T1+T2 is great in the test years only → ignored; the train-supported T1 is used (${pick2.light}, test up5 ${Math.round(pick2.stats.up5)}%)`);
const few = meterFor(['T1'], [...tr.filter(r => r.date < '2023'), ...tr.filter(r => r.date > '2023').slice(0, 30)]);
ok(few.light === 'yellow' && few.stats === null && few.why === 'not enough data', 'enough train cases but under 40 test cases → yellow, "not enough data"');
const cf = convictionFor(['C_oilDown', 'D_sectorDown'], cv, pass);
ok(cf.dir === 'up' && cf.k === 2 && cf.stats.n === 65 && cf.label === 'HIGH', `conviction for today (2 agree): ${cf.label}, n=${cf.stats.n}`);
const dsc = describeToday({ pattern: 'large', named: ['doji'], seq: ['shrinkRed'] }, ['X_doji__loc_low60', 'Q_shrinkRed'], { P_large: 'up', X_doji__loc_low60: 'up', Q_shrinkRed: 'down' });
ok(dsc.pattern.text === 'Single Pattern (large)' && dsc.pattern.tone === 'green' && dsc.candle.text === 'doji at the 60-day low' && dsc.candle.tone === 'green' && dsc.last3.text.startsWith('shrinking red bodies') && dsc.last3.tone === 'red', 'pop-up line: indecision candle gets the colour its context test gave it; untested items are grey');
ok(describeToday({ named: ['doji'], seq: [] }, [], {}).candle.tone === 'grey' && describeToday({ named: [], seq: [] }, [], {}).last3.tone === '', 'an indecision candle without a conclusive test is grey; no sequence = nothing to say');
ok(whyOf({ ...base, move6: -12, rsi: 31 }, ['X_doji__loc_low60', 'B_drop10', 'Q_gapDownUp']) === 'down 12% in 6d, RSI 31, doji at the 60-day low, gap down, closed above the open', 'Telegram why: candle / sequence signals that count are added (others are not)');
ok(telegramText({ sym: 'TSLA', light: 'green', stats: S(73, 64.4, 2), reachUsd: 22, why: 'x', etf: 'TSLL', conviction: 'HIGH' }).split('\n')[0] === '🟢 TSLA ↑ next 3–5 days — 64% (n=73) · HIGH', 'Telegram line 1 carries the conviction label (the tier square comes after it)');

// ---- STEP 172: Telegram also fires when conviction turns HIGH
const dm = (o) => decideMessages({ light: 'orange', lastLight: 'orange', convLabel: 'LOW', convDir: null, lastConv: '', ...o });
ok(JSON.stringify(dm({ convLabel: 'HIGH', convDir: 'up' })) === '[{"dir":"up","kind":"conviction"}]', 'conviction turns HIGH ↑ with an orange meter → one conviction message');
ok(JSON.stringify(dm({ light: 'green', lastLight: 'orange', convLabel: 'HIGH', convDir: 'up' })) === '[{"dir":"up","kind":"meter","withConviction":true}]', 'green AND HIGH in the same direction → ONE message');
ok(dm({ light: 'green', lastLight: 'orange', convLabel: 'HIGH', convDir: 'down' }).map(x => x.kind + x.dir).join() === 'meterup,conviction' + 'down', 'green meter and HIGH ↓ are different directions → two messages');
ok(dm({ convLabel: 'HIGH', convDir: 'up', lastConv: 'up' }).length === 0 && dm({ convLabel: 'MEDIUM', convDir: 'up' }).length === 0 && dm({ convLabel: 'HIGH', convDir: null }).length === 0, 'already HIGH at the last check, or only MEDIUM / LOW → nothing');
ok(dm({ light: 'green', lastLight: 'green', convLabel: 'HIGH', convDir: 'up', lastConv: '' }).map(x => x.kind).join() === 'conviction', 'green since earlier but HIGH is new → a conviction message');
const ct = convictionText({ sym: 'NVDA', dir: 'up', k: 3, families: ['setup', 'oil', 'candle'], stats: { n: 108, up5: 75.9 }, reachUsd: 22.4, why: 'down 16% in 6d', etf: 'NVDL' });
ok(ct === '🔥 NVDA ↑ HIGH — 3 agree: setup, oil, candle — 76% up in 5d (n=108)\nbounce reach +$22 | why: down 16% in 6d\nETF: NVDL', `HIGH line 1: ${ct.split('\n')[0]}`);
ok(convictionText({ sym: 'MU', dir: 'down', k: 3, families: ['sector', 'market', 'candle'], stats: { n: 50, up5: 28 }, reachUsd: 9, why: '', etf: 'MUD' }).split('\n').join(' / ') === '🔥 MU ↓ HIGH — 3 agree: sector, market, candle — 72% down in 5d (n=50) / ETF: MUD', 'HIGH ↓: odds shown as % down, no bounce reach');
ok(addTierToText(ct, s => (s === 'NVDA' ? '🟦' : '')).split('\n')[0].endsWith('(n=108)  🟦'), 'the tier square stays at the end of the HIGH line 1');

// ---- Telegram text and the once-only rule
ok(telegramText({ sym: 'TSLA', light: 'green', stats: S(73, 64.4, 2), reachUsd: 22, why: 'down 16% in 6d, RSI 31, oil −5%', etf: 'TSLL' }) === '🟢 TSLA ↑ next 3–5 days — 64% (n=73)\nbounce reach +$22 | why: down 16% in 6d, RSI 31, oil −5%\nETF: TSLL', 'Telegram text: three lines');
ok(telegramText({ sym: 'MU', light: 'red', stats: S(60, 40, -2), reachUsd: null, why: '', etf: '' }) === '🔴 MU ↓ next 3–5 days — 40% (n=60)', 'Telegram text for red without extras: one line');
ok(shouldSend({ light: 'green', lastSent: 'orange' }) && shouldSend({ light: 'red', lastSent: undefined }) && !shouldSend({ light: 'green', lastSent: 'green' }) && !shouldSend({ light: 'orange', lastSent: 'green' }) && !shouldSend({ light: 'red', lastSent: 'orange', sentToday: ['red'] }), 'send only when it changes to green/red; never twice the same direction in a day');
ok(slotNow(9 * 60 + 44) === null && slotNow(9 * 60 + 45).name === '9:45 AM' && slotNow(9 * 60 + 59).name === '9:45 AM' && slotNow(10 * 60) === null && slotNow(15 * 60 + 45).name === '3:45 PM' && slotNow(12 * 60) === null, 'New York windows: 9:45–9:59 AM and 3:45–3:59 PM');

// ---- the function (stub database, fake Yahoo, no Telegram)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
let handler; const flushed = [];
globalThis.Deno = { serve: h => { handler = h; }, env: { get: k => k === 'SUPABASE_URL' ? 'http://stub.invalid' : 'x' } };
const N = 900, dates = [];
for (let d = Date.parse('2026-12-08T12:00:00Z'); dates.length < N; d -= 864e5) { const wd = new Date(d).getUTCDay(); if (wd !== 0 && wd !== 6) dates.unshift(new Date(d).toISOString().slice(0, 10)); }
const phaseOf = k => (k + (29 - ((N - 1) % 40)) + 40) % 40;   // the last day of history sits at phase 29 (flat, just before a drop)
const priceAt = k => { const p = phaseOf(k), wiggle = 1 + 0.002 * Math.sin(k); if (p < 30) return 100 * wiggle; if (p < 36) return (100 - 3 * (p - 29)) * wiggle; return (82 + (18 / 5) * (p - 35)) * wiggle; };   // flat · fall 18% in 6 days · rebound
// drift = an optional steady uptrend ending at the same last close, so a drop can happen while the long averages still hold
const rowsOf = (sym, drift = 0) => dates.map((d, k) => { const scale = sym === 'VIX' ? 0.15 : 1, at_ = j => priceAt(j) * (1 + drift) ** (j - (N - 1)), c = at_(k) * scale, o = at_(k ? k - 1 : k) * scale; return { symbol: sym, trading_date: d, open: o, high: Math.max(o, c) * 1.004, low: Math.min(o, c) * 0.996, close: c }; });
const TICKS = ['TSLA', 'META', 'MSFT', 'AMZN', 'AAPL', 'GOOGL', 'NVDA', 'MU', 'AMD', 'AVGO', 'SNDK', 'TSM'], CTX = ['USO', 'SMH', 'XLK', 'XLC', 'XLY', 'SPY', 'QQQ', 'VIX'];
const yahoo = {}; let yahooUp = true;
globalThis.fetch = async url => {
  url = String(url);
  if (url.includes('telegram-outbox')) { flushed.push(url); return Response.json({}); }
  const m = url.match(/\/v8\/finance\/chart\/([A-Z0-9%]+)\?/);
  if (!m) throw new Error('unexpected fetch ' + url);
  const sym = m[1] === '%5EVIX' ? 'VIX' : m[1], p = yahoo[sym];
  if (!yahooUp || p == null) return new Response('{}', { status: 429 });
  return Response.json({ chart: { result: [{ timestamp: [Math.floor(Date.now() / 1000)], indicators: { quote: [{ open: [p], high: [p], low: [p], close: [p] }] } }] } });
};
await import('../../supabase/functions/outlook35/index.ts');
const Real = Date;
const at = iso => { globalThis.Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.parse(iso)); } static now() { return Real.parse(iso); } }; };
const call = async (body = {}) => handler(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'x' }, body: JSON.stringify(body) }));
const lastClose = sym => rowsOf(sym).at(-1).close;   // (VIX is 15 in this made-up data)
const reset = (tslaToday = lastClose('TSLA') * 0.82, drift = 0) => {
  DB.tables = { sp_compare: [...TICKS, 'SPCX', 'ANT'].map(symbol => ({ symbol, list: 'mag7' })), price_history: [...TICKS, ...CTX, 'SPCX'].flatMap(s => s === 'SPCX' ? rowsOf(s).slice(-100) : rowsOf(s, drift)), symbol_sectors: [{ symbol: 'TSLA', sector: 'Consumer' }, { symbol: 'AAPL', sector: 'Technology' }, { symbol: 'META', sector: 'Communication' }, { symbol: 'NVDA', sector: 'Semiconductors' }],
    market_news: [], sp_news: [], nextday_etf: [{ user_id: 'owner-test', symbol: 'TSLA', long_etf: 'TSLL', inverse_etf: 'TSLZ' }], outlook35: [], outlook35_state: [], outlook35_runs: [], telegram_outbox: [] };
  DB.rpc = { sp_owner: 'owner-test', tg_tier: ({ p_symbol }) => ([...TICKS, 'SPCX', 'ANT'].includes(p_symbol) ? '🟦' : '') };
  for (const s of [...TICKS, ...CTX, 'SPCX']) yahoo[s] = lastClose(s);   // a flat day for everyone …
  yahoo.TSLA = tslaToday;   // … except TSLA, down 18% from six days ago (the planted "drop then bounce" setup)
  flushed.length = 0; yahooUp = true;
};

reset(lastClose('TSLA') * 0.86, 0.003); at('2026-12-09T14:45:00Z');   // 9:45 AM New York (EST)
let result = await (await call()).json();
const tsla = () => DB.tables.outlook35.find(r => r.symbol === 'TSLA');
ok(result.status === 'ok' && DB.tables.outlook35.length === 12 && !DB.tables.outlook35.some(r => r.symbol === 'SPCX'), `9:45 AM: a meter row per stock with a tested history (${result.status}, ${DB.tables.outlook35.length} rows; SPCX has too little history, no row)`);
ok(tsla().light === 'green' && tsla().n >= MIN_CASES && tsla().up5 >= 62 && tsla().avg5 >= 1.5 && tsla().slot === '9:45 AM' && tsla().used.length >= 1, `TSLA after a 10%+ drop that bounced in the data → green, ${Math.round(tsla().up5)}% (n=${tsla().n}) from ${tsla().used.join(' + ')}`);
ok(tsla().active.some(a => a.name === 'B_drop10' && a.counted) && tsla().reach_usd > 0 && tsla().exp_usd > 0 && tsla().info && 'news_count' in tsla().info, 'row holds active signals, bounce reach $, expected move $ and the info-only news part');
const msgs = DB.tables.telegram_outbox, tslaMsgs = (icon = '') => msgs.filter(m => new RegExp('^' + icon + '.{0,3}TSLA ', 'u').test(m.text)), firstCount = msgs.length;   // (the flat made-up stocks may light up too; TSLA is the one checked in detail)
ok(tslaMsgs().length === 1 && /^🟢 TSLA ↑ next 3–5 days — \d+% \(n=\d+\) · (HIGH|MEDIUM|LOW)  🟦\nbounce reach \+\$\d+ \| why: .*down 1\d% in 6d.*\nETF: TSLL\nBull: TSLL 2x \(no price yet\) · Bear: TSLZ \(no price yet\)$/.test(tslaMsgs()[0]?.text), `Telegram message for TSLA: tier square 🟦 after line 1 (${tslaMsgs()[0]?.text.split('\n').join(' / ')})`);
ok(flushed.length === 1 && DB.tables.outlook35_state.find(s => s.symbol === 'TSLA').last_light === 'green', 'the outbox is flushed once and the last state is remembered');
at('2026-12-09T14:49:00Z'); result = await (await call()).json();
ok(msgs.length === firstCount && DB.tables.outlook35.length === 12, '9:49 AM retry: still green → nothing sent again, still one row per stock');
at('2026-12-09T20:45:00Z'); result = await (await call()).json();
ok(msgs.length === firstCount && tsla().slot === '3:45 PM', '3:45 PM: still green → no second message, the row is refreshed');
yahoo.TSLA = lastClose('TSLA'); at('2026-12-09T20:49:00Z'); await call();
ok(tsla().light !== 'green' && tslaMsgs('🟢').length === 1, 'TSLA back to normal → no 🟢 message (a new 🔴 one is allowed when it turns red)');
yahoo.TSLA = lastClose('TSLA') * 0.86; at('2026-12-09T20:54:00Z'); await call();
ok(tsla().light === 'green' && tslaMsgs('🟢').length === 1, 'green again the same day → not sent twice for the same direction');
at('2026-12-10T14:45:00Z'); yahoo.TSLA = lastClose('TSLA') * 0.86;
const nextDay = await (await call()).json();
ok(nextDay.status === 'ok' && DB.tables.outlook35.filter(r => r.symbol === 'TSLA').length === 2, 'the next trading day writes a new row');
for (const [iso, why] of [['2026-12-09T14:30:00Z', '9:30 AM'], ['2026-12-09T15:00:00Z', '10:00 AM'], ['2026-12-09T17:00:00Z', '12:00 PM'], ['2026-12-09T13:45:00Z', '8:45 AM (the summer hour, not New York 9:45)']]) {
  reset(); at(iso); const r = await (await call()).json();
  ok(r.status === 'outside_window' && !DB.tables.outlook35.length && !DB.tables.telegram_outbox.length, `${why}: outside the New York windows → nothing`);
}
// ---- STEP 172: TODAY's values of oil / SPY / QQQ / VIX / sector ETFs come from market_live, then price_live, then Yahoo; old values are labelled
reset(); at('2026-12-09T14:45:00Z');
DB.tables.market_live = [{ symbol: 'USO', price: lastClose('USO') * 1.1, updated_at: '2026-12-09T14:40:00Z' }];
DB.tables.price_live = [{ symbol: 'USO', price: lastClose('USO') * 0.5, quote_date: '2026-12-09' }, { symbol: 'SPY', price: lastClose('SPY') * 0.97, quote_date: '2026-12-04' }, { symbol: 'QQQ', price: lastClose('QQQ') * 0.97, quote_date: '2026-12-09' }];
await call();
ok(Math.abs(tsla().facts.oil5 - 10) < 0.5 && tsla().facts.asof.USO === undefined, `oil today comes from market_live before price_live and Yahoo (oil5 ${tsla().facts.oil5.toFixed(1)}%)`);
ok(tsla().facts.asof.SPY === '2026-12-04' && !('QQQ' in tsla().facts.asof) && !('USO' in tsla().facts.asof) && Math.abs(tsla().facts.qqq5 + 3) < 0.6, `SPY value from 12/4 is labelled as old; QQQ from today is not (asof ${JSON.stringify(tsla().facts.asof)})`);
reset(); at('2026-12-09T14:45:00Z'); yahoo.SPY = null; DB.tables.market_live = []; DB.tables.price_live = [];
await call();
ok(tsla().facts.asof.SPY === undefined && Object.keys(tsla().facts.asof).length === 0, 'no live SPY at all → the last saved close (12/8, one trading day old) is used and not labelled');
DB.tables.price_history = DB.tables.price_history.filter(r => r.symbol !== 'SPY' || r.trading_date <= '2026-12-03'); at('2026-12-09T14:49:00Z');
await call();
ok(tsla().facts.asof.SPY === '2026-12-03', 'saved SPY ends 12/3 and nothing live exists → used, labelled "as of 12/3" (never carried silently)');

// HIGH conviction fires on its own (the meter was already green at the last check, HIGH is new): one 🔥 message, once
reset(lastClose('TSLA') * 0.96); at('2026-12-09T14:45:00Z');
DB.tables.outlook35_state = [{ user_id: 'owner-test', symbol: 'TSLA', last_light: 'green', last_conv: '' }];
await call();
const fire = () => DB.tables.telegram_outbox.filter(m => /^🔥 TSLA /u.test(m.text));
ok(tsla().conviction === 'HIGH' && fire().length === 1 && /^🔥 TSLA ↑ HIGH — 1 agree: moving averages — \d+% up in 5d \(n=\d+\)  🟦\n/.test(fire()[0].text) && !DB.tables.telegram_outbox.some(m => /^🟢 TSLA /u.test(m.text)), `HIGH with the meter unchanged → one 🔥 message, no second 🟢 one (${fire()[0]?.text.split('\n')[0]})`);
at('2026-12-09T14:49:00Z'); await call(); at('2026-12-09T20:45:00Z'); await call();
ok(fire().length === 1 && DB.tables.outlook35_state.find(x => x.symbol === 'TSLA').last_conv === 'up', 'HIGH still on at the next checks → not sent again');
reset(lastClose('TSLA') * 0.96); at('2026-12-09T14:45:00Z'); await call();
ok(fire().length === 1 && !DB.tables.telegram_outbox.some(m => /^🟢 TSLA /u.test(m.text)), 'STEP 179: green from moving averages only + HIGH → just the 🔥 message');
// ---- STEP 178: who may send
ok(stockSpecific(['C_oilDown', 'B_drop15']) && stockSpecific(['G_doji']) && stockSpecific(['Q_red3']) && stockSpecific(['P_large']) && !stockSpecific(['F_below200', 'F_aboveAll']) && !stockSpecific(['C_oilDown', 'D_sectorDown', 'E_marketDown']) && !stockSpecific([]), 'stock-specific = setup, candle, sequence or Single Pattern; moving averages / oil / sector / market are not');
ok(messagesFor({ light: 'green', used: ['F_below50', 'F_below200', 'D_sectorDown'], premarket: false, lastLight: 'yellow', convLabel: 'LOW', convDir: null, lastConv: '' }).messages.length === 0, '9:45 green from moving averages + sector → no message');
const mf = (o) => messagesFor({ light: 'green', used: ['B_drop15'], premarket: false, lastLight: 'yellow', convLabel: 'LOW', convDir: null, lastConv: '', ...o });
ok(mf({ premarket: true }).messages.length === 0 && mf({ premarket: true }).stateLight === 'yellow', '4:05 green without HIGH → no message (and the green is not remembered as sent)');
ok(mf({ premarket: true, convLabel: 'HIGH', convDir: 'up' }).messages.map(m => m.kind).join() === 'conviction', '4:05 HIGH → exactly one message (the HIGH one)');
ok(mf({ used: ['C_oilDown', 'D_sectorDown'] }).messages.length === 0 && mf({ used: ['C_oilDown', 'D_sectorDown'] }).stateLight === 'yellow', '9:45 green from oil + sector only → no message');
ok(mf({ used: ['C_oilDown', 'B_drop15'] }).messages.map(m => m.kind + m.dir).join() === 'meterup' && mf({}).stateLight === 'green', '9:45 green with a setup signal → one message');
ok(mf({ light: 'red', used: ['E_marketDown'] }).messages.length === 0 && mf({ used: ['C_oilDown'], convLabel: 'HIGH', convDir: 'up' }).messages.map(m => m.kind).join() === 'conviction', 'same rule for red; HIGH conviction still sends when the meter message is held back');

// ---- STEP 177: the Bull / Bear line, with the leverage after each name
const q = { NVDU: { price: 80, ext_price: 81.5, ext_change_pct: 1.88, market_state: 'PRE' }, NVDD: { price: 12, ext_price: 11.7, ext_change_pct: -2.5, market_state: 'PRE' } };
ok(etfLine('NVDU', 'NVDD', q) === 'Bull: NVDU 2x $81.50 (+1.9% pre) · Bear: NVDD 1x $11.70 (−2.5% pre)', `before the open: ${etfLine('NVDU', 'NVDD', q)}`);
ok(etfLine('LOFF', null, { LOFF: { price: 20, ext_price: null, market_state: 'REGULAR' } }) === 'Bull: LOFF $20.00 · Bear: none' && etfLine('AAA', 'BBB', {}) === 'Bull: AAA (no price yet) · Bear: BBB (no price yet)', 'unknown leverage → no label; during the session the price alone; no ETF → "none"; no quote → says so');
{
  const { readFileSync } = await import('node:fs');
  const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const block = read('index.html').match(/const ND_LEVERAGE = \{([\s\S]*?)\};/)[1];
  const inPage = Object.fromEntries([...block.matchAll(/(\w+): '(\dx)'/g)].map(m => [m[1], m[2]]));
  ok(JSON.stringify(inPage) === JSON.stringify(ETF_LEVERAGE), 'the leverage map is the same on the card (index.html) and in Telegram (rules.js)');
  const sql = read('supabase/migrations/20261216_etf_names.sql').replace(/--.*$/gm, '');
  const rows = [...sql.matchAll(/update public\.nextday_etf set long_etf = (null|'\w+'), inverse_etf = (null|'\w+'), updated_at = now\(\) where symbol = '(\w+)';/g)];
  const name = (x) => x.slice(1, -1);
  ok(rows.length === 14 && new Set(rows.map(m => m[3])).size === 14 && !/insert into/i.test(sql) && rows.every(m => (m[1] === 'null' || ['LOFF', 'SNXX'].includes(name(m[1])) || ETF_LEVERAGE[name(m[1])] === '2x') && (m[2] === 'null' || ETF_LEVERAGE[name(m[2])] === '1x')), 'migration: 14 UPDATEs (no insert); every bull is 2x (LOFF, SNXX unlabelled) and every bear 1x');
  ok(/check \(light in \('green', 'blue', 'yellow', 'orange', 'red'\)\)/.test(sql) && /'outlook35-premarket', '5,9,14 8,9 \* \* 1-5'/.test(sql) && /🌅 PRE/.test(sql), 'migration: five colours allowed, 4:05 AM cron in both UTC hours, premarket prefix known to the tier square');
  ok(/from\('nextday_etf'\)\.select\('long_etf, inverse_etf'\)/.test(read('supabase/functions/price-scan/index.ts')), 'price-scan includes the nextday_etf tickers, so price_live gets their prices');
}

// ---- STEP 177: the 4:05 AM premarket slot, winter and summer
ok(slotNow(4 * 60 + 4) === null && slotNow(4 * 60 + 5).name === '4:05 AM' && slotNow(4 * 60 + 5).premarket === true && slotNow(4 * 60 + 19).premarket && slotNow(4 * 60 + 20) === null, 'window 4:05–4:19 AM New York');
ok(premarketFlags(['B_drop15', 'F_below50', 'G_doji', 'CP_top', 'SZ_small_red', 'Q_red3', 'P_large', 'C_oilDown']).join() === 'B_drop15,F_below50,C_oilDown', 'premarket: there is no candle yet, so candle / sequence / Single Pattern signals are left out');
const premarket = (day, factor = 0.82, extra = {}) => [...TICKS, ...CTX.filter(s => s !== 'VIX')].map(s => ({ symbol: s, price: lastClose(s), ext_price: lastClose(s) * (s === 'TSLA' ? factor : 1), market_state: 'PRE', updated_at: `${day}T08:00:00Z`, ...extra }))
  .concat([{ symbol: 'TSLL', price: 10, ext_price: 9, ext_change_pct: -10, market_state: 'PRE' }, { symbol: 'TSLZ', price: 10, ext_price: 11, ext_change_pct: 10, market_state: 'PRE' }]);
reset(); yahooUp = false; at('2026-12-09T09:05:00Z'); DB.tables.price_live = premarket('2026-12-09');
let pre = await (await call()).json();
const preMsg = () => DB.tables.telegram_outbox.filter(m => /TSLA /.test(m.text.split('\n')[0]));
ok(pre.status === 'ok' && pre.slot === '4:05 AM' && tsla().slot === '4:05 AM' && Math.abs(tsla().price - lastClose('TSLA') * 0.82) < 0.01 && tsla().facts.premarket === true && !tsla().active.some(a => ['candle', 'sequence', 'Single Pattern'].includes(familyOf(a.name))) && /premarket estimate/.test(tsla().line.candle.text), `winter 4:05 AM (09:05 UTC): the premarket price is today's price, no candle signals (${pre.status} ${pre.slot}, no Yahoo needed)`);
ok(tsla().light === 'green' && !DB.tables.telegram_outbox.some(m => m.text.includes('🟢')) && DB.tables.telegram_outbox.every(m => m.text.includes('🔥')), '4:05 AM: the green colour is stored for the card; no 🟢 meter message goes out, only HIGH ones');
reset(); yahooUp = false; at('2026-12-09T09:05:00Z'); DB.tables.price_live = premarket('2026-12-09', 0.96); await call();
ok(tsla().conviction === 'HIGH' && preMsg().length === 1 && /^🌅 PRE 4:05 — 🔥 TSLA ↑ HIGH — .* · premarket estimate  🟦\n/u.test(preMsg()[0].text) && /\nBull: TSLL 2x \$9\.00 \(−10\.0% pre\) · Bear: TSLZ \$11\.00 \(\+10\.0% pre\)$/.test(preMsg()[0].text), `4:05 AM HIGH → one message: ${preMsg()[0]?.text.split('\n').join(' / ')} (${tsla().conviction})`);
yahooUp = true; yahoo.TSLA = lastClose('TSLA') * 0.96; at('2026-12-09T14:45:00Z'); await call();
ok(preMsg().length === 1, '9:45 AM, same direction → not sent a second time after the 4:05 message');
reset(); at('2027-07-07T08:05:00Z'); DB.tables.price_live = premarket('2027-07-07');
pre = await (await call()).json(); ok(pre.status === 'ok' && pre.slot === '4:05 AM', `summer 4:05 AM (08:05 UTC) runs (${pre.status} ${pre.slot})`);
reset(); at('2027-07-07T09:05:00Z'); ok((await (await call()).json()).status === 'outside_window', 'summer: 09:05 UTC is 5:05 AM New York → nothing');
reset(); at('2026-12-09T08:05:00Z'); ok((await (await call()).json()).status === 'outside_window', 'winter: 08:05 UTC is 3:05 AM New York → nothing');
reset(); at('2026-12-09T09:05:00Z'); DB.tables.price_live = premarket('2026-12-08');
ok((await (await call()).json()).status === 'too_few_quotes' && !DB.tables.telegram_outbox.length, 'only yesterday\'s quotes → nothing is estimated from old prices');

// ---- STEP 177: dry run — computes, writes nothing, sends nothing; not open without a token
reset(); at('2026-12-09T09:35:00Z'); DB.tables.price_live = premarket('2026-12-09'); DB.calls.length = 0;
const dryCall = (headers) => handler(new Request('http://x', { method: 'POST', headers, body: JSON.stringify({ dry: true }) }));
const dry = await (await dryCall({ Authorization: 'Bearer x' })).json();
ok(dry.status === 'dry' && dry.premarket === true && dry.rows.length === 12 && dry.would_send.every(m => /^🌅 PRE 4:05 — 🔥 /u.test(m.text)) && /^Bull: TSLL 2x \$9\.00/.test(dry.rows.find(r => r.symbol === 'TSLA').etfs), `dry run outside the window returns 12 rows and what it would send (${dry.status}, ${dry.would_send?.length} message(s))`);
ok(!DB.calls.some(([op]) => op !== 'select') && !DB.tables.outlook35.length && !DB.tables.telegram_outbox.length && !DB.tables.outlook35_state.length && !flushed.length, 'dry run: no insert / update / upsert / delete, no Telegram, no flush');
ok((await dryCall({})).status === 401, 'dry run without a token → 401');

reset(); at('2026-12-12T14:45:00Z'); ok((await (await call()).json()).status === 'not_a_trading_day', 'Saturday → nothing');
reset(); at('2026-07-15T13:45:00Z'); { const r = await (await call()).json(); ok(r.status === 'ok', `summer time: 13:45 UTC is 9:45 AM New York (${r.status})`); }
reset(); yahooUp = false; at('2026-12-09T14:45:00Z');
ok((await (await call()).json()).status === 'too_few_quotes' && !DB.tables.outlook35.length && !DB.tables.telegram_outbox.length, 'Yahoo down → nothing stored, nothing sent');
reset(); yahoo.TSLA = lastClose('TSLA'); at('2026-12-09T14:45:00Z'); await call();
ok(!DB.tables.telegram_outbox.some(m => /^🟢.{0,3}TSLA /u.test(m.text)) && tsla().light !== 'green', 'a calm TSLA → no 🟢 message');
at('2026-12-09T14:45:00Z'); DB.tables.price_history = DB.tables.price_history.filter(r => r.symbol !== 'SPY'); yahoo.SPY = null; await call();
ok(tsla() && Array.isArray(tsla().active), 'SPY missing → the market signals are simply off, the rest still works');
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
