// STEP 173: which session the price sync must already have a bar for. Pure, so it can be tested.
import { isUsTradingDay } from './market-days.ts';

// The newest trading day whose regular session has started in New York (09:30 ET): today on a trading day after the open,
// otherwise the previous trading day. A symbol whose latest price_history date is older than this is missing a day.
export function expectedSession(now: Date = new Date()): string {
  const etDate = now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const minutes = Number(parts.find(p => p.type === 'hour')!.value) * 60 + Number(parts.find(p => p.type === 'minute')!.value);
  let day = etDate;
  if (!isUsTradingDay(day) || minutes < 9 * 60 + 30) {
    do { day = new Date(Date.parse(day + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10); } while (!isUsTradingDay(day));
  }
  return day;
}

// STEP 281: the regular session is over for the day once it is 16:05 New York time on a trading day (the closing auction has printed).
// From then on Yahoo's daily bar for today is FINAL: an open equal to the close is a real bar, not the in-session quirk,
// so the "no real open yet" wait (STEP 254) must not apply any more.
export function sessionOver(now: Date = new Date()): boolean {
  const etDate = now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  if (!isUsTradingDay(etDate)) return false;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  return Number(parts.find(p => p.type === 'hour')!.value) * 60 + Number(parts.find(p => p.type === 'minute')!.value) >= 16 * 60 + 5;
}
