// STEP 261: the order in which the price sync takes symbols. Pure, so it can be tested.
// A "partial" symbol (Yahoo has no bar for the newest session yet) must not block the queue: it used to be retried first on every run,
// so 14 such symbols filled 14 of the 30 slots forever. Now it waits PARTIAL_COOLDOWN_MS before it is tried again, behind everyone else.
export const PARTIAL_COOLDOWN_MS = 6 * 3600_000;
export type SyncState = { last_status: string | null; last_synced_at: string | null };

export function orderSyncQueue(tickers: string[], state: Map<string, SyncState>, watchSet: Set<string>, nowMs: number = Date.now()): string[] {
  const rank = (t: string): number => {
    const st = state.get(t);
    if (st?.last_status === 'partial' && st.last_synced_at && nowMs - Date.parse(st.last_synced_at) < PARTIAL_COOLDOWN_MS) return 2;   // waits
    if (st?.last_status === 'pending' && watchSet.has(t.toUpperCase())) return 0;   // the watch list first (STEP 286)
    return 1;
  };
  // inside a group: never synced first, then the longest ago, then alphabetical — so every symbol gets its turn
  const synced = (t: string) => { const s = state.get(t)?.last_synced_at; return s ? Date.parse(s) : 0; };
  return [...tickers].sort((a, b) => rank(a) - rank(b) || synced(a) - synced(b) || (a < b ? -1 : a > b ? 1 : 0));
}
