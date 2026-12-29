// A tiny in-memory stand-in for @supabase/supabase-js, used only to run edge functions (xsp-spx, float-sync) in tests (no network, made-up data).
// Supports the calls the functions make: select / insert / upsert(ignoreDuplicates) / update / delete with .eq / .is / .in / .gte / .lt / .range, maybeSingle.
export const DB = { tables: {}, calls: [] };
const KEYS = { bars_1m: ['symbol', 'ts'], xsp_spx_15min: ['user_id', 'd', 't'], xsp_spx_days: ['user_id', 'd'], telegram_outbox: null, vol_accum: ['symbol'], coverage_symbols: ['symbol'], coverage_backfill: ['symbol'], price_sync_status: ['symbol'], price_history: ['symbol', 'trading_date'], nextday_outlook: ['user_id', 'symbol', 'd'], nextday_runs: ['user_id', 'd'], nextday_model: ['user_id'], outlook35: ['user_id', 'symbol', 'd'], outlook35_state: ['user_id', 'symbol'], outlook35_runs: ['user_id', 'symbol', 'd'], mag7_timing: ['symbol', 'rank'], bars_15m: ['symbol', 'ts'], bars_15m_state: ['symbol'], bars_5m: ['symbol', 'ts'], bars_5m_state: ['symbol'], etf_symbols: ['symbol'], etf_live: ['symbol'], nasdaq_ask_log: ['symbol', 'kind'], intraday_px: ['symbol', 'at'], vol_feed_status: ['id'] };
const rows = name => (DB.tables[name] ||= []);

class Query {
  constructor(table) { this.table = table; this.op = 'select'; this.filters = []; this.returning = false; }
  select() { if (this.op !== 'select') this.returning = true; return this; }
  eq(column, value) { this.filters.push(r => r[column] === value); return this; }
  is(column, value) { this.filters.push(r => (r[column] ?? null) === value); return this; }
  in(column, values) { this.filters.push(r => values.includes(r[column])); return this; }
  gte(column, value) { this.filters.push(r => r[column] >= value); return this; }
  lt(column, value) { this.filters.push(r => r[column] < value); return this; }
  range(from, to) { this.rangeFrom = from; this.rangeTo = to; return this; }
  order() { return this; }
  limit() { return this; }
  insert(payload) { this.op = 'insert'; this.payload = [].concat(payload); return this; }
  upsert(payload, options = {}) { this.op = 'upsert'; this.payload = [].concat(payload); this.options = options; return this; }
  update(payload) { this.op = 'update'; this.payload = payload; return this; }
  delete() { this.op = 'delete'; return this; }
  maybeSingle() { this.one = true; return this; }
  single() { this.one = true; return this; }
  run() {
    const table = rows(this.table), match = r => this.filters.every(f => f(r));
    DB.calls.push([this.op, this.table, this.payload]);
    if (DB.failTables?.includes(this.table)) return { data: null, error: { message: 'relation "' + this.table + '" does not exist' } };   // a table the test pretends is missing
    let out = [];
    if (this.op === 'select') { out = table.filter(match); if (this.rangeFrom != null) out = out.slice(this.rangeFrom, this.rangeTo + 1); }
    else if (this.op === 'insert') { for (const r of this.payload) table.push({ ...r }); out = this.payload; }
    else if (this.op === 'upsert') {
      const key = KEYS[this.table];
      for (const r of this.payload) {
        const same = key && table.find(x => key.every(k => x[k] === r[k]));
        if (same) { if (!this.options.ignoreDuplicates) { Object.assign(same, r); out.push(r); } continue; }   // a duplicate is skipped, or (without ignoreDuplicates) updated
        table.push({ ...r }); out.push(r);
      }
    } else if (this.op === 'update') { for (const r of table.filter(match)) { Object.assign(r, this.payload); out.push(r); } }
    else if (this.op === 'delete') { for (const r of table.filter(match)) { table.splice(table.indexOf(r), 1); out.push(r); } }
    return this.one ? { data: out[0] ?? null, error: null } : { data: this.op === 'select' || this.returning ? out : null, error: null };
  }
  then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }
}
export function createClient() { return { auth: { getUser: async () => ({ data: { user: { id: 'owner-test' } } }) }, from: table => new Query(table), rpc: (name, args) => { const handler = DB.rpc?.[name]; const result = { data: typeof handler === 'function' ? handler(args) : handler ?? 'owner-test', error: null }; return { range: () => Promise.resolve(result), then: (res, rej) => Promise.resolve(result).then(res, rej) }; } }; }   // .range() works like PostgREST's paging (the whole list in one page here)
