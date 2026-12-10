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
