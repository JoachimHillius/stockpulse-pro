// Red flag for the breakout setup: did the company sell shares / start an offering / issue warrants / reverse split in the last 30 days?
// Source: the official SEC EDGAR files (submissions list + the filing text), read politely: an identifying User-Agent, one request at a time, at most ~5 per second.
// Pure functions + a runner with everything passed in, so tests run without a network.
// If a source does not answer the result is 'not checked' - it is NEVER 'none' unless every filing that matters was read.

export type FlagKind = 'sold' | 'offering' | 'warrants' | 'reverse split';
export type Flag = { state: 'flag' | 'none' | 'not checked'; kind?: FlagKind; event_date?: string; shares?: number; px?: number; form?: string; source?: string };
export type Filing = { form: string; date: string; doc: string; acc: string };

export const FLAG_DAYS = 30;
export const MAX_DOCS = 6;                         // filings read per stock
const TEXT_FORMS = /^(6-K|8-K)(\/A)?$/;            // the news forms: the text says what happened
const OFFERING_FORMS = /^(424B[1-7]|S-1|S-1\/A|F-1|F-1\/A)$/;   // a prospectus: an offering by itself. (S-3 / F-3 shelves are not a sale.)

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export function plain(html: string): string {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&amp;/g, '&').replace(/&#36;/g, '$').replace(/\s+/g, ' ').trim();
}

export function isoAddDays(iso: string, n: number): string { return new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }

// the filings of the last `days` days, newest first, from the submissions file
export function recentFilings(sub: any, today: string, days = FLAG_DAYS): Filing[] {
  const r = sub?.filings?.recent; if (!r || !Array.isArray(r.form)) return [];
  const since = isoAddDays(today, -days), out: Filing[] = [];
  for (let i = 0; i < r.form.length; i++) {
    const date = String(r.filingDate?.[i] || '');
    if (date >= since && date <= today) out.push({ form: String(r.form[i]), date, doc: String(r.primaryDocument?.[i] || ''), acc: String(r.accessionNumber?.[i] || '') });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

export function filingUrl(cik: number, f: Filing): string {
  return `https://www.sec.gov/Archives/edgar/data/${cik}/${f.acc.replace(/-/g, '')}/${f.doc}`;
}

// "December 16, 2026" -> 2026-12-16 (the last date written just before position `at`, within 250 characters)
function dateBefore(text: string, at: number): string | null {
  const win = text.slice(Math.max(0, at - 250), at);
  const re = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2}),\s+(\d{4})/gi;
  let m: RegExpExecArray | null, last: string | null = null;
  while ((m = re.exec(win))) last = `${m[3]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return last;
}

// what one 6-K / 8-K / prospectus says. null = nothing about a sale, offering, warrants or reverse split.
export function readFilingText(html: string, f: Filing): Omit<Flag, 'state'> | null {
  const t = plain(html);
  const base = { form: f.form, event_date: f.date };
  // a finished sale: "issued and sold an aggregate of 16,296,288 Class A ordinary shares at US$0.135 per share"
  const sold = /(issued and sold|issue and sell|sold|completed the sale of)[^.]{0,60}?(\d{1,3}(?:,\d{3}){1,3})\s+(?:[\w-]+\s+){0,4}?(?:shares|ADSs?)[^.]{0,120}?(?:\bat\b|price of|per share of)\s+(?:an? )?(?:US)?\$\s?(\d*\.?\d+)/i.exec(t);
  if (sold) return { ...base, kind: 'sold', shares: Number(sold[2].replace(/,/g, '')), px: Number(sold[3]), event_date: dateBefore(t, sold.index) || f.date };
  const rs = /(?:effect|effective|approv|implement|complet|announc)\w*[^.]{0,80}reverse (?:stock |share )?split|reverse (?:stock |share )?split[^.]{0,80}(?:effective|will (?:become|take)|takes effect)/i.exec(t);
  if (rs) return { ...base, kind: 'reverse split', event_date: dateBefore(t, rs.index + rs[0].length) || f.date };
  const off = /(registered direct offering|public offering|private placement|at-the-market|securities purchase agreement|underwritten offering)/i.exec(t);
  if (off || OFFERING_FORMS.test(f.form)) {
    const px = /(?:offering price|purchase price|price) of (?:an? )?(?:US)?\$\s?(\d*\.?\d+)\s+per/i.exec(t) || /\bat (?:an? )?(?:price of )?(?:US)?\$\s?(\d*\.?\d+)\s+per share/i.exec(t);
    return { ...base, kind: 'offering', px: px ? Number(px[1]) : undefined };
  }
  if (/warrants? to purchase/i.test(t)) { const px = /exercise price of (?:US)?\$\s?(\d*\.?\d+)/i.exec(t); return { ...base, kind: 'warrants', px: px ? Number(px[1]) : undefined }; }
  return null;
}

export type Deps = {
  getJson: (url: string) => Promise<any | null>;      // null = the source did not answer
  getText: (url: string) => Promise<string | null>;
  pause: () => Promise<void>;                          // keeps the request rate polite
};

// One stock. Newest filing first; the first one that says something decides.
export async function checkSymbol(cik: number | null, today: string, d: Deps): Promise<Flag> {
  if (!cik) return { state: 'not checked', source: 'no CIK' };
  const sub = await d.getJson(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`);
  if (!sub) return { state: 'not checked', source: 'submissions did not answer' };
  const list = recentFilings(sub, today);
  const reads = list.filter(f => TEXT_FORMS.test(f.form) || OFFERING_FORMS.test(f.form));
  let unread = 0, failed = 0, n = 0;
  for (const f of reads) {
    if (n >= MAX_DOCS) { unread++; continue; }
    n++;
    await d.pause();
    const html = f.doc ? await d.getText(filingUrl(cik, f)) : null;
    if (html == null) {
      failed++;
      if (OFFERING_FORMS.test(f.form)) return { state: 'flag', kind: 'offering', event_date: f.date, form: f.form, source: 'form only (text did not answer)' };   // the form itself is the news
      continue;
    }
    const hit = readFilingText(html, f);
    if (hit) return { state: 'flag', ...hit, source: filingUrl(cik, f) };
  }
  if (failed || unread) return { state: 'not checked', source: failed ? 'a filing did not answer' : 'more filings than read' };
  return { state: 'none', source: 'submissions' };
}
