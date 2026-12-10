// STEP 294: US stock-market (NYSE) trading days. A daily price row may only be written for a real session —
// Yahoo returns a bar for holidays too (a copy of the last session, stamped with the current time), and that is how
// Thanksgiving 2026 got 2,067 rows. The rules below are the NYSE calendar; the same dates sit in the database table
// public.us_market_holidays (migration 20261203_fifty_fifty.sql) — keep both in step.

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

// One-off closures that no rule predicts.
const EXTRA_CLOSURES = new Set<string>(['2025-01-09']);   // National Day of Mourning (President Carter)

// n-th weekday (0 = Sunday … 6 = Saturday) of a month; n = 0 means the last one.
function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lastWd = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return lastDay - ((lastWd - weekday + 7) % 7);
}

// Saturday holidays are observed on Friday, Sunday holidays on Monday.
function observed(y: number, m: number, d: number): string {
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const t = new Date(Date.UTC(y, m - 1, d + (wd === 6 ? -1 : wd === 0 ? 1 : 0)));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

// Good Friday = two days before Easter Sunday (anonymous Gregorian algorithm).
function goodFriday(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  const t = new Date(Date.UTC(y, month - 1, day - 2));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

const holidayCache = new Map<number, Set<string>>();
function holidaysOf(y: number): Set<string> {
  let s = holidayCache.get(y);
  if (s) return s;
  s = new Set<string>();
  // New Year's Day on a Saturday is not observed on the Friday before (NYSE rule 7.2).
  if (new Date(Date.UTC(y, 0, 1)).getUTCDay() !== 6) s.add(observed(y, 1, 1));
  s.add(iso(y, 1, nthWeekday(y, 1, 1, 3)));    // Martin Luther King Jr. Day
  s.add(iso(y, 2, nthWeekday(y, 2, 1, 3)));    // Presidents' Day
  s.add(goodFriday(y));
  s.add(iso(y, 5, nthWeekday(y, 5, 1, 0)));    // Memorial Day
  if (y >= 2022) s.add(observed(y, 6, 19));    // Juneteenth
  s.add(observed(y, 7, 4));                    // Independence Day
  s.add(iso(y, 9, nthWeekday(y, 9, 1, 1)));    // Labor Day
  s.add(iso(y, 11, nthWeekday(y, 11, 4, 4)));  // Thanksgiving
  s.add(observed(y, 12, 25));                  // Christmas
  holidayCache.set(y, s);
  return s;
}

// dateStr = 'YYYY-MM-DD' (a New York calendar date).
export function isUsTradingDay(dateStr: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return false;
  const y = +m[1], wd = new Date(Date.UTC(y, +m[2] - 1, +m[3])).getUTCDay();
  if (wd === 0 || wd === 6) return false;
  return !EXTRA_CLOSURES.has(dateStr) && !holidaysOf(y).has(dateStr);
}

// Days the market closes at 1 PM: the day after Thanksgiving, Christmas Eve, and July 3 (when they are trading days).
export function isUsHalfDay(dateStr: string): boolean {
  if (!isUsTradingDay(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (m === 11) return d === nthWeekday(y, 11, 4, 4) + 1;
  if (m === 12) return d === 24;
  // July 3 counts only when July 4 itself is the holiday that follows it (Tuesday – Friday).
  return m === 7 && d === 3 && new Date(Date.UTC(y, 6, 4)).getUTCDay() >= 2 && new Date(Date.UTC(y, 6, 4)).getUTCDay() <= 5;
}

// The New York calendar date of a Unix timestamp (seconds) — the session a bar belongs to.
export function etDateOfTimestamp(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

export function etToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}
