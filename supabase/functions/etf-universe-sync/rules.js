// etf-universe-sync rules (pure functions, no network): which ETFs in the Nasdaq Trader symbol directory are leveraged / inverse, and what they track.
// Names in the directory look like "ORCU - Direxion Daily ORCL Bull 2X Shares". Anything the parser cannot read is kept with null fields (and listed
// in the run's answer) instead of being guessed.

const ISSUERS = ['Leverage Shares', 'Volatility Shares', 'Direxion', 'GraniteShares', 'T-Rex', 'Tradr', 'ProShares', 'Defiance', 'REX', 'Roundhill', 'AXS',
  'MicroSectors', 'Themes', 'Simplify', 'Kurv', 'Invesco', 'VelocityShares', 'Teucrium', 'iShares', 'Global X', 'WisdomTree', 'Cyber Hornet', 'Amplify', 'Innovator'];

// Income / covered-call / option-income funds are never wanted, even when they carry "2X" or "Short" in the name.
const INCOME_RE = /yield\s?max|income|covered[\s-]?call|buy[\s-]?write|option|premium|yield\s?boost|0dte|dividend|autocall|barrier|buffer|\bpower\s?income\b|weekly\s?pay|target\s?income/i;

// Words that look like part of a leveraged name but mean something else ("Short Term Treasury", "Ultra Short Duration", "Bear Market" funds...).
const NOT_INVERSE_RE = /short[\s-]?(term|duration|maturity|treasur|dated|interest|term\b)|ultra[\s-]?short[\s-]?(term|duration|bond|income|maturity|treasur)|ultra[\s-]?low|bearish\s+(?:put|spread)/i;

// All-capital words in a name that are not a stock ticker.
const NOT_TICKER = new Set(['ETF', 'ETFS', 'ETN', 'USA', 'US', 'U', 'S', 'P', 'AI', 'IT', 'THE', 'AND', 'FUND', 'TRUST', 'INDEX', 'DAILY', 'BULL', 'BEAR', 'LONG', 'SHORT', 'ULTRA',
  'ULTRAPRO', 'ULTRASHORT', 'INVERSE', 'LEVERAGED', 'LEVERAGE', 'TARGET', 'SHARES', 'REX', 'AXS', 'SPDR', 'GOLD', 'OIL', 'VIX', 'NOT', 'USD', 'EUR', 'REIT', 'FANG', 'ADR', 'ADRS', 'MSCI', 'CBOE', 'DOW', 'II', 'III']);

// Company names that stand in for a ticker in some issuers' names ("T-Rex 2X Long Tesla Daily Target ETF").
const COMPANY = { tesla: 'TSLA', nvidia: 'NVDA', apple: 'AAPL', amazon: 'AMZN', microsoft: 'MSFT', alphabet: 'GOOGL', google: 'GOOGL', meta: 'META', facebook: 'META',
  coinbase: 'COIN', microstrategy: 'MSTR', strategy: 'MSTR', palantir: 'PLTR', broadcom: 'AVGO', oracle: 'ORCL', netflix: 'NFLX', uber: 'UBER', robinhood: 'HOOD',
  circle: 'CRCL', intel: 'INTC', micron: 'MU', amd: 'AMD', 'advanced micro devices': 'AMD', 'super micro': 'SMCI', supermicro: 'SMCI', arm: 'ARM', salesforce: 'CRM',
  boeing: 'BA', disney: 'DIS', walmart: 'WMT', 'eli lilly': 'LLY', lilly: 'LLY', 'novo nordisk': 'NVO', 'taiwan semiconductor': 'TSM', tsmc: 'TSM', rivian: 'RIVN',
  'marathon digital': 'MARA', marathon: 'MARA', riot: 'RIOT', 'riot platforms': 'RIOT', paypal: 'PYPL', shopify: 'SHOP', snowflake: 'SNOW', 'sofi': 'SOFI', 'ibm': 'IBM',
  'nio': 'NIO', 'alibaba': 'BABA', 'baidu': 'BIDU', 'jd.com': 'JD', 'pdd': 'PDD', 'berkshire hathaway': 'BRK-B', 'jpmorgan': 'JPM', 'visa': 'V', 'exxon': 'XOM',
  'rocket lab': 'RKLB', 'quantum computing': 'QUBT', 'ionq': 'IONQ', 'rigetti': 'RGTI', 'applovin': 'APP', 'astera labs': 'ALAB', 'cvs': 'CVS', 'costco': 'COST' };

// Index / sector names → a ticker that is priced live, so the page can show the underlying's % change. Anything else keeps its plain name.
const PROXY = [[/s&p\s?500/i, 'SPY'], [/nasdaq[\s-]?100|\bqqq\b/i, 'QQQ'], [/russell\s?2000|small\s?cap/i, 'IWM'], [/\bdow|djia/i, 'DIA'],
  [/semiconductor/i, 'SMH'], [/technology|\btech\b/i, 'XLK'], [/financial/i, 'XLF'], [/energy/i, 'XLE'], [/biotech/i, 'XBI'], [/junior\s+gold\s+miners/i, 'GDXJ'], [/gold\s+miners/i, 'GDX'],
  [/china|csi/i, 'FXI'], [/real\s?estate/i, 'XLRE'], [/health\s?care/i, 'XLV'], [/regional\s+banks?/i, 'KRE'], [/retail/i, 'XRT'], [/bitcoin/i, 'IBIT'], [/vix|volatility/i, 'VIX']];
// Bare index tickers in a name ("ProShares UltraPro QQQ"): an index, not a stock.
const INDEX_TICKER = { QQQ: 'QQQ', SPY: 'SPY', IWM: 'IWM', DIA: 'DIA', SPX: 'SPY', NDX: 'QQQ', RUT: 'IWM' };
const SECTOR_RE = /semiconductor|technology|\btech\b|financial|energy|biotech|gold\s+miners|real\s?estate|health\s?care|regional\s+banks?|retail|utilities|materials|industrials|consumer|oil\s+&\s+gas|homebuilders?|software|cloud|cyber|china|emerging|developed/i;

function stripIssuer(text) {
  const lower = text.toLowerCase();
  for (const issuer of ISSUERS) if (lower.startsWith(issuer.toLowerCase() + ' ')) return { issuer, rest: text.slice(issuer.length).trim() };
  const first = text.split(/\s+/)[0] || null;
  return { issuer: first, rest: text.slice((first || '').length).trim() };
}

// One directory name → { leverage, direction, underlying, kind, issuer } or null when it is not leveraged / inverse (or is an income fund).
// leverage is signed: bear funds are negative. A field the name does not say is null.
export function parseEtfName(rawName) {
  let name = String(rawName || '').replace(/^\s*[A-Z0-9.\-]{1,6}\s+-\s+/, '').replace(/\s+/g, ' ').trim();   // "ORCU - Direxion Daily …" → "Direxion Daily …"
  if (!name) return null;
  if (INCOME_RE.test(name)) return null;
  const vixFund = /\bvix\b|volatility/i.test(name);   // "Ultra VIX Short-Term Futures" is a leveraged fund; "Short-Term" there is part of the index name
  if (NOT_INVERSE_RE.test(name) && !vixFund && !/\b\d(?:\.\d+)?\s?x\b/i.test(name) && !/ultrapro|ultrashort/i.test(name)) return null;
  if (/long[\s/-]+short|short[\s/-]+long/i.test(name) && !/\b\d(?:\.\d+)?\s?x\b/i.test(name)) return null;   // long/short funds are neither bull nor bear
  const { issuer, rest } = stripIssuer(name);
  const proShares = /^proshares$/i.test(issuer || '');

  // 1) the multiple: "2X", "3x", "-1X", "1.5X" (a minus sign makes it a bear fund)
  let leverage = null;
  const multiple = name.match(/(?<![\w.])(-?\d+(?:\.\d+)?)\s?[xX](?![\w])/);
  if (multiple) leverage = Number(multiple[1]);

  // 2) the direction words
  const words = name.toLowerCase();
  const hasMultiple = leverage != null;
  // "Long" only counts next to a multiple ("2X Long"): "Long-Term Treasury" is not a bull fund. A bare "Short" only counts for ProShares or a "Daily" fund.
  const hasBull = /\bbull\b/.test(words) || (hasMultiple && /\blong\b/.test(words)) || (!/ultra\s?short|ultrapro\s?short/.test(words) && /\bultra(pro)?\b/.test(words) && (proShares || /\bdaily\b/.test(words)));
  const bareShort = /\bshort\b/.test(words.replace(/short[\s-]?(term|duration|maturity)/g, '')) && (proShares || hasMultiple || /\bdaily\b/.test(words));
  const hasBear = /\b(bear|inverse)\b/.test(words) || bareShort || /ultra\s?short|ultrapro\s?short/.test(words);
  let direction = null;
  if (leverage != null && leverage < 0) direction = 'bear';
  else if (hasBear && !hasBull) direction = 'bear';
  else if (hasBull && !hasBear) direction = 'bull';

  // 3) ProShares words when there is no "2X": Ultra = 2x, UltraPro = 3x, UltraShort = -2x, UltraPro Short = -3x, Short = -1x
  if (leverage == null && proShares) {
    if (/ultrapro\s?short/i.test(name)) leverage = -3;
    else if (/ultrashort/i.test(name)) leverage = -2;
    else if (/ultrapro/i.test(name)) leverage = 3;
    else if (/\bultra\b/i.test(name)) leverage = direction === 'bear' ? -2 : 2;
    else if (/\bshort\b/i.test(name)) leverage = -1;
  }
  if (leverage == null && direction === 'bear' && /\binverse\b/i.test(name) && !/bear/i.test(name)) leverage = -1;

  // not leveraged and not inverse: nothing in the name says so
  if (leverage == null && direction == null) return null;
  if (leverage != null && Math.abs(leverage) === 1 && direction !== 'bear' && leverage > 0) return null;   // "1X" is a plain fund
  if (leverage != null && leverage > 0 && direction === 'bear') leverage = -leverage;   // "2X Short" / "Bear 2X"
  if (direction == null && leverage != null) direction = leverage < 0 ? 'bear' : 'bull';
  if (direction === 'bull' && leverage != null && leverage < 0) direction = 'bear';

  // 4) what it tracks: first an all-capital ticker word, then a company name, then the index / sector words
  const cleaned = rest
    .replace(/(?<![\w.])-?\d+(?:\.\d+)?\s?[xX](?![\w])/g, ' ')
    .replace(/\b(Daily|Target|Shares|ETF|ETN|Fund|Trust|Bull|Bear|Long|Short|Inverse|UltraPro|UltraShort|Ultra|Leveraged|Leverage|Index|Strategy ETF|Direxion|Leveraged ETF)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  let underlying = null, kind = null;
  const tickers = (rest.match(/(?<![\w&.+])[A-Z]{1,5}(?:\.[A-Z])?(?![\w&+])/g) || []).filter(t => !NOT_TICKER.has(t) && !/^(X|XX)$/.test(t));
  const lowerCleaned = cleaned.toLowerCase();
  const company = Object.keys(COMPANY).sort((a, b) => b.length - a.length).find(c => new RegExp(`(^|[^a-z])${c.replace(/[.]/g, '\\.')}([^a-z]|$)`).test(lowerCleaned));
  if (SECTOR_RE.test(cleaned) || /s&p|nasdaq|russell|\bdow|treasury|bond|bitcoin|crude|natural gas|silver|gold|vix|volatility|ether|dollar|euro|yen|nikkei|msci|ftse|developed|emerging/i.test(cleaned)) {
    // an index, a sector, a commodity, a currency: the plain words, or a priced ticker standing in for them
    const proxy = PROXY.find(([re]) => re.test(cleaned));
    underlying = proxy ? proxy[1] : cleaned || null;
    kind = SECTOR_RE.test(cleaned) ? 'sector' : 'index';
  } else if (tickers.length && INDEX_TICKER[tickers[0]]) {
    underlying = INDEX_TICKER[tickers[0]]; kind = 'index';
  } else if (company) {
    underlying = COMPANY[company]; kind = 'single';
  } else if (tickers.length) {
    underlying = tickers[0]; kind = 'single';
  } else if (cleaned) {
    underlying = null; kind = null;   // not understood: kept, with no guess
  }
  return { leverage, direction, underlying, kind, issuer: issuer || null };
}

// "Symbol|Security Name|…|ETF|…" text of the two directory files → the leveraged / inverse ETFs.
// nasdaqlisted.txt:  Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares
// otherlisted.txt:   ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol
const EXCHANGE = { N: 'NYSE', A: 'NYSE American', P: 'NYSE Arca', Z: 'Cboe BZX', V: 'IEX' };
const SYMBOL_RE = /^[A-Z]{1,5}$/;
export function parseDirectory(nasdaqText, otherText) {
  const found = new Map(), unreadable = [];
  let etfRows = 0;
  const take = (symbol, name, exchange) => {
    etfRows++;
    if (!SYMBOL_RE.test(symbol)) return;
    const cleanName = String(name || '').replace(/^\s*[A-Z0-9.\-]{1,6}\s+-\s+/, '').trim().slice(0, 120);
    const parsed = parseEtfName(cleanName);
    if (!parsed) return;
    if (parsed.leverage == null || parsed.direction == null || parsed.underlying == null) unreadable.push(symbol);
    found.set(symbol, { symbol, name: cleanName, exchange, ...parsed });
  };
  for (const line of String(nasdaqText || '').split(/\r?\n/).slice(1)) {
    const f = line.split('|');
    if (f.length < 7 || f[0].startsWith('File Creation')) continue;
    if (f[3] === 'N' && f[6] === 'Y') take(f[0], f[1], 'NASDAQ');
  }
  for (const line of String(otherText || '').split(/\r?\n/).slice(1)) {
    const f = line.split('|');
    if (f.length < 7 || f[0].startsWith('File Creation')) continue;
    if (f[6] === 'N' && f[4] === 'Y') take(f[0], f[1], EXCHANGE[f[2]] || f[2]);
  }
  return { rows: [...found.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)), unreadable: unreadable.sort(), etfRows };
}
