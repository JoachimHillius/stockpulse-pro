// etf-universe-sync: the name parser and the directory reader, on a SAVED SAMPLE of the two Nasdaq Trader files (tests/fixtures/etf-directory).
// Made-up / public names only; nothing is fetched. The real directory is read only by the server-side function.
import fs from 'node:fs';
import { parseEtfName, parseDirectory } from '../../supabase/functions/etf-universe-sync/rules.js';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const fx = f => fs.readFileSync(new URL('./../fixtures/etf-directory/' + f, import.meta.url), 'utf8');
const { rows, unreadable, etfRows } = parseDirectory(fx('nasdaqlisted.txt'), fx('otherlisted.txt'));
const by = Object.fromEntries(rows.map(r => [r.symbol, r]));
const want = (sym, leverage, direction, underlying, kind, issuer) => {
  const r = by[sym], good = r && r.leverage === leverage && r.direction === direction && r.underlying === underlying && r.kind === kind && (!issuer || r.issuer === issuer);
  ok(good, `${sym}: ${leverage}x ${direction} → ${underlying} (${kind})${issuer ? ' · ' + issuer : ''}${good ? '' : '   GOT ' + JSON.stringify(r)}`);
};
// single stocks, one line per issuer style
want('ORCU', 2, 'bull', 'ORCL', 'single', 'Direxion');           // the example in the request ("ORCU - " prefix is stripped)
want('ORCD', -1, 'bear', 'ORCL', 'single', 'Direxion');
want('TSLL', 2, 'bull', 'TSLA', 'single', 'Direxion');
want('PLTU', 2, 'bull', 'PLTR', 'single', 'Direxion');
want('AAPU', 2, 'bull', 'AAPL', 'single', 'Direxion');
want('GGLL', 2, 'bull', 'GOOGL', 'single', 'Direxion');
want('AMZU', 2, 'bull', 'AMZN', 'single', 'Direxion');
want('NVDL', 2, 'bull', 'NVDA', 'single', 'GraniteShares');
want('CONL', 2, 'bull', 'COIN', 'single', 'GraniteShares');
want('NVDS', -1.5, 'bear', 'NVDA', 'single', 'Tradr');
want('TSLQ', -2, 'bear', 'TSLA', 'single', 'Tradr');
want('TSLT', 2, 'bull', 'TSLA', 'single', 'T-Rex');               // company name, not a ticker
want('MSTU', 2, 'bull', 'MSTR', 'single', 'T-Rex');
want('MSTX', 2, 'bull', 'MSTR', 'single', 'Defiance');
want('AAPX', 2, 'bull', 'AAPL', 'single', 'Leverage Shares');
// index / sector / commodity
want('TQQQ', 3, 'bull', 'QQQ', 'index', 'ProShares');
want('SQQQ', -3, 'bear', 'QQQ', 'index', 'ProShares');
want('QID', -2, 'bear', 'QQQ', 'index', 'ProShares');
want('PSQ', -1, 'bear', 'QQQ', 'index', 'ProShares');
want('QLD', 2, 'bull', 'QQQ', 'index', 'ProShares');
want('UPRO', 3, 'bull', 'SPY', 'index', 'ProShares');
want('SPXU', -3, 'bear', 'SPY', 'index', 'ProShares');
want('SH', -1, 'bear', 'SPY', 'index', 'ProShares');
want('SPXL', 3, 'bull', 'SPY', 'index', 'Direxion');
want('SPXS', -3, 'bear', 'SPY', 'index', 'Direxion');
want('UDOW', 3, 'bull', 'DIA', 'index', 'ProShares');
want('SOXL', 3, 'bull', 'SMH', 'sector', 'Direxion');
want('SOXS', -3, 'bear', 'SMH', 'sector', 'Direxion');
want('LABU', 3, 'bull', 'XBI', 'sector', 'Direxion');
want('TECL', 3, 'bull', 'XLK', 'sector', 'Direxion');
want('YINN', 3, 'bull', 'FXI', 'sector', 'Direxion');
want('URE', 2, 'bull', 'XLRE', 'sector', 'ProShares');
want('NUGT', 2, 'bull', 'GDX', 'sector', 'Direxion');
want('JNUG', 2, 'bull', 'GDXJ', 'sector', 'Direxion');
want('DUST', -2, 'bear', 'GDX', 'sector', 'Direxion');
want('UCO', 2, 'bull', 'Bloomberg Crude Oil', 'index', 'ProShares');
want('SCO', -2, 'bear', 'Bloomberg Crude Oil', 'index', 'ProShares');
want('TMF', 3, 'bull', '20+ Year Treasury', 'index', 'Direxion');
want('UVXY', 2, 'bull', 'VIX', 'index', 'ProShares');
want('SVXY', -1, 'bear', 'VIX', 'index', 'ProShares');
// kept, but with something the name does not say → null, and listed
ok(by.BEAR && by.BEAR.direction === 'bear' && by.BEAR.leverage === null && by.BEAR.underlying === null, 'BEAR: "Equity Bear" with no multiple: bear, leverage unknown (null)');
ok(by.INNO && by.INNO.leverage === 2 && by.INNO.direction === 'bull' && by.INNO.underlying === null, 'INNO: "2X Innovation" has no ticker or index in the name → underlying null');
ok(unreadable.includes('BEAR') && unreadable.includes('INNO') && !unreadable.includes('TSLL'), `the unreadable list names the funds with a null field: ${unreadable.join(', ')}`);
// excluded
for (const s of ['TSLY', 'YMAX', 'MSTY', 'QYLD', 'JEPQ', 'WKLY']) ok(!by[s], `${s}: an income / covered-call / option-income fund is not kept`);
for (const s of ['QQQ', 'SPY', 'SHV', 'IBIT', 'VGLT', 'VGSH', 'USHT', 'LSEQ']) ok(!by[s], `${s}: a plain, long-term, short-term or long/short fund is not kept`);
ok(!by.TEST && !by.STCK && !by['FAKE.X'] && !by['BRK.B'], 'a test issue, a non-ETF row, and a dotted symbol are skipped');
// the counts the report quotes
const EXPECTED = 42;
ok(rows.length === EXPECTED, `the sample directory gives ${rows.length} leveraged / inverse ETFs (expected ${EXPECTED})`);
ok(rows.filter(r => r.direction === 'bull').length === 28 && rows.filter(r => r.direction === 'bear').length === 14, `bull ${rows.filter(r => r.direction === 'bull').length} · bear ${rows.filter(r => r.direction === 'bear').length}`);
ok(rows.filter(r => r.kind === 'single').length === 15, `single-stock funds: ${rows.filter(r => r.kind === 'single').length}`);
ok(etfRows === 57, `ETF = Y rows read from the two files: ${etfRows}`);
ok(rows.every(r => /^[A-Z]{1,5}$/.test(r.symbol) && r.name && !/^[A-Z0-9]{2,6} - /.test(r.name)), 'every kept row has a plain symbol and a name without the "SYMBOL - " prefix');
// direct name checks
ok(parseEtfName('Direxion Daily ORCL Bull 2X ETF')?.underlying === 'ORCL', 'the request\'s example "Direxion Daily ORCL Bull 2X ETF" → ORCL, bull, 2');
ok(parseEtfName('SPDR S&P 500 ETF Trust') === null && parseEtfName('') === null && parseEtfName(null) === null && parseEtfName('iShares 1-3 Year Treasury Bond ETF') === null, 'ordinary names, empty and null give null');
ok(parseEtfName('Some Fund 1X Long Thing')?.leverage !== 1 && parseEtfName('Some Fund 1X Long Thing') === null, 'a 1X long fund is a plain fund, not leveraged');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
