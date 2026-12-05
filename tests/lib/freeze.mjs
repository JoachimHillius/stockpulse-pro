// Loaded before every suite (node --import). Tests must give the same answer on any day, so "now" starts at a fixed
// weekday and then runs on normally. A suite with its own `const NOW` (OWN_CLOCK) installs Playwright's fake clock itself and
// is left alone here: shifting this process's Date as well would move that clock, because Playwright reads it too.
export const OWN_CLOCK = !!process.env.OWN_CLOCK;
export const NOW_ISO = '2026-12-09T17:00:00Z';   // Wednesday 12:00 ET
process.env.TZ = 'America/New_York';
export const OFFSET = OWN_CLOCK ? 0 : Date.parse(NOW_ISO) - Date.now();

export function shiftClock(offset) {
  if (globalThis.__clockShifted) return;   // WebKit pop-ups can run an init script twice
  globalThis.__clockShifted = true;
  const Real = Date;
  class Shifted extends Real {
    constructor(...args) { if (args.length) super(...args); else super(Real.now() + offset); }
    static now() { return Real.now() + offset; }
  }
  globalThis.Date = function (...args) { return new.target ? new Shifted(...args) : new Shifted().toString(); };
  globalThis.Date.prototype = Shifted.prototype;
  Object.assign(globalThis.Date, { now: Shifted.now, parse: Real.parse, UTC: Real.UTC });
}
if (!OWN_CLOCK) shiftClock(OFFSET);
delete globalThis.__clockShifted;
