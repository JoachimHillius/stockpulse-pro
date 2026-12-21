// Migration 20261248 (pullback & hold watch, volume-surge voice, snapshots) in an in-memory Postgres (PGlite). NOT applied to the real database.
// Whole days are replayed minute by minute the way fast-scan does it (pb_track -> pb_seed -> one price -> pb_eval). All numbers are made up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const read = f => fs.readFileSync(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8');
const migration = read('20261248_pullback_watch_voice.sql');
ok(!/https?:\/\/[a-z0-9]{10,}|api_key|secret|Bearer [A-Za-z0-9._-]{8,}|eyJ|\bsb_/i.test(migration), 'the migration has no address, key or secret');
ok(['pb_settings', 'pb_watch', 'pb_surge', 'pb_seeded', 'pb_skip'].every(t => migration.includes(`alter table public.${t} enable row level security`)) && !/create policy/i.test(migration), 'new tables: row level security on, no policy (nothing for anon or signed-in users)');
const cache = path.join(os.homedir(), '.npm/_npx');
const found = [new URL('../node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).pathname,
  ...(fs.existsSync(cache) ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/@electric-sql/pglite/dist/index.js')) : [])].find(f => fs.existsSync(f));
if (!found) { console.log('PASS (SKIPPED: the SQL checks need PGlite, which is not on this machine)'); process.exit(fails ? 1 : 0); }
const { PGlite } = await import(pathToFileURL(found).href);
const db = new PGlite();
const center = read('20261231_alarm_center.sql');
const fn = name => center.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$fn\\$;`))[0];
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table vol_accum (symbol text primary key, d date, today_vol bigint, pre_vol bigint, reg_vol bigint, post_vol bigint, prev_vol bigint, prev_date date, updated_at timestamptz default now());
  create table vol_accum_hist (symbol text not null, d date not null, at timestamptz not null default now(), today_vol bigint, pre_vol bigint, reg_vol bigint, post_vol bigint, primary key (symbol, d, at));
  create table intraday_px (symbol text not null, d date not null, at timestamptz not null, px numeric not null, day_low numeric, primary key (symbol, at));
  create table price_history (symbol text, trading_date date, low numeric, close numeric);
  create table tg_mute (symbol text primary key);
  create table alarm_events (id bigint generated always as identity primary key, user_id uuid not null, symbol text not null, fired_at timestamptz, text text not null, px numeric, say text, to_computer boolean);
  create table alarm_rules (type int, symbols text[], active boolean, to_telegram boolean, to_computer boolean, to_phone boolean);
  create table sp_compare (symbol text, list text);
  create table breakout_setups (symbol text, status text);
  create table price_live (symbol text, price numeric, change_pct numeric, ext_price numeric, ext_change_pct numeric, market_state text, updated_at timestamptz);
  create table market_live (like price_live);
  create function public.sp_owner() returns uuid language sql as $f$ select '00000000-0000-0000-0000-000000000001'::uuid $f$;
  ${fn('alarm_fmt_vol')}
  ${fn('alarm_signed')}
`);
await db.exec(migration);
await db.exec(`create trigger vol_accum_log after insert or update on public.vol_accum for each row execute function public.vol_accum_log();`);
const q = async (sql, p) => (await db.query(sql, p)).rows;
const ET = (day, hhmm) => new Date(`${day}T${hhmm}:00-05:00`).getTime();
const iso = ms => new Date(ms).toISOString();
const clock = ms => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
const reset = async () => db.exec(`delete from pb_watch; delete from pb_surge; delete from pb_seeded; delete from pb_skip; delete from intraday_px; delete from vol_accum_hist; delete from alarm_events; delete from tg_mute; delete from price_history;`);
// straight lines between [time, price] points
const line = (day, pts) => ms => { for (let i = 1; i < pts.length; i++) { const a = ET(day, pts[i - 1][0]), b = ET(day, pts[i][0]); if (ms <= b) return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * (ms - a) / (b - a); } return pts.at(-1)[1]; };

// one day, minute by minute. vol(ms) = shares traded in that minute; known(ms) = false while the extended-hours source gives nothing.
async function replay({ sym, day, pc, from, to, price, vol = () => 1000, known = () => true, state = {} }) {
  const out = []; state.total ??= 0; const pts = [];
  for (let ms = ET(day, from); ms <= ET(day, to); ms += 60_000) {
    const px = Math.round(price(ms) * 10000) / 10000, hm = clock(ms); pts.push({ t: ms / 1000, px }); state.total += vol(ms);
    const tr = (await q(`select public.pb_track($1::jsonb, $2) r`, [JSON.stringify([{ s: sym, px, pc }]), iso(ms)]))[0].r;
    if (tr.seed.includes(sym)) await q(`select public.pb_seed($1, $2, $3::jsonb, $4)`, [sym, pc, JSON.stringify(pts), iso(ms)]);
    if (tr.seed.includes(sym) || tr.track.includes(sym)) await q(`insert into intraday_px (symbol, d, at, px, prev_close, same) values ($1, $2, $3, $4, $5, false) on conflict (symbol, at) do update set px = excluded.px`, [sym, day, iso(ms), px, pc]);
    if (Math.round(ms / 60_000) % 2 === 0) {
      const ext = hm < '09:30' || hm >= '16:00', k = known(ms);
      await q(`insert into vol_accum_hist (symbol, d, at, today_vol, pre_vol, post_vol, px, pct, ext_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [sym, day, iso(ms), ext && !k ? null : state.total, ext && !k ? null : 0, hm >= '16:00' && !k ? null : 0, px, Math.round((px / pc - 1) * 10000) / 100, ext && k ? iso(ms) : null]);
    }
    const r = (await q(`select public.pb_eval($1) r`, [iso(ms)]))[0].r;
    for (const text of r.messages) out.push({ hm, text });
  }
  return out;
}
const events = async () => q(`select symbol, say, text, user_id from alarm_events order by id`);
const show = m => JSON.stringify(m.map(x => x.hm + ' ' + x.text));

// ---- WIMI-style: +600% spike, back to +290%, holds, breaks out
await reset();
await db.exec(`insert into price_history values ('WIMI', '2026-12-16', 0.48, 0.50)`);
let out = await replay({ sym: 'WIMI', day: '2026-12-17', pc: 0.50, from: '09:30', to: '12:00',
  price: line('2026-12-17', [['09:30', 0.55], ['09:55', 3.50], ['10:25', 1.95], ['10:45', 2.05], ['11:00', 1.92], ['11:15', 2.04], ['11:30', 1.93], ['11:45', 2.03], ['11:52', 2.20], ['12:00', 2.25]]),
  vol: ms => ms >= ET('2026-12-17', '11:45') ? 80_000 : 20_000 });
const on = out.filter(x => x.text.includes('on watch:')), bo = out.filter(x => x.text.includes('breaking out'));
ok(on.length === 1 && on[0].hm >= '10:09' && on[0].hm <= '10:30', `WIMI: on watch once, after the high and 1/3 given back (${show(on)})`);
ok(on[0] && /^WIMI on watch: pulled back from \+600% \(high \$3\.50\), holding \+\d+% \(\$\d\.\d\d\) above yesterday's close\. In our test this setup closed above yesterday's close 62% of the time\.$/.test(on[0].text), 'the on-watch text is the agreed one');
ok(bo.length === 1 && bo[0].hm >= '11:46' && bo[0].hm <= '11:55' && bo[0].text === 'WIMI breaking out of consolidation — watch volume and price now.', `WIMI: one breakout, when price and volume come (${show(bo)})`);
let ev = await events();
ok(ev.length === 1 && ev[0].say === 'WIMI breaking out of consolidation — watch volume and price now.' && ev[0].user_id === '00000000-0000-0000-0000-000000000001', 'the computer voice gets the breakout only, for the owner only');
ok(out.length === 2, `no other message (${show(out)})`);

// ---- BDRX-style: +166% at 4 AM, fades to +80%, holds until noon, runs. No pre-market volume (feed down).
await reset();
await db.exec(`insert into price_history values ('BDRX', '2026-12-17', 0.95, 1.00)`);
out = await replay({ sym: 'BDRX', day: '2026-12-18', pc: 1.00, from: '04:00', to: '12:20',
  price: line('2026-12-18', [['04:00', 2.66], ['06:00', 1.80], ...Array.from({ length: 24 }, (_, i) => [String(6 + Math.floor((i + 1) / 4)).padStart(2, '0') + ':' + String((i + 1) % 4 * 15).padStart(2, '0'), i % 2 ? 1.80 : 1.84]), ['12:08', 2.10], ['12:20', 2.30]]),
  vol: ms => ms >= ET('2026-12-18', '12:00') ? 90_000 : 15_000, known: ms => ms >= ET('2026-12-18', '09:30') });
ok(out.length === 2 && out[0].text.startsWith('BDRX on watch: pulled back from +166% (high $2.66)') && out[0].hm < '06:30', `BDRX: on watch in pre-market, price alone (${show(out)})`);
ok(out[1] && out[1].hm >= '12:01' && out[1].hm <= '12:10' && out[1].text.includes('breaking out'), 'BDRX: breakout at noon');

// ---- a straight fade with no pause at all still comes off once it no longer holds +5%
await reset();
await db.exec(`insert into price_history values ('FADE', '2026-12-16', 0.80, 1.00)`);
out = await replay({ sym: 'FADE', day: '2026-12-17', pc: 1.00, from: '09:30', to: '12:00', price: line('2026-12-17', [['09:30', 1.00], ['09:45', 1.60], ['11:30', 0.92], ['12:00', 0.85]]) });
ok(out.length === 2 && out[1].text.startsWith('FADE off watch — 3 lower lows'), `straight fade: off once under +5% (${show(out)})`);

// ---- lower lows -> off watch, then silent
await reset();
await db.exec(`insert into price_history values ('LOWL', '2026-12-16', 0.90, 1.00)`);
out = await replay({ sym: 'LOWL', day: '2026-12-17', pc: 1.00, from: '09:30', to: '13:00',
  price: line('2026-12-17', [['09:30', 1.00], ['09:45', 1.60], ['10:10', 1.32], ['10:30', 1.34], ['11:45', 1.08], ['13:00', 1.07]]) });
ok(out.length === 2 && out[1].text === 'LOWL off watch — 3 lower lows in a row on 15-minute bars.', `3 lower lows: one off-watch line, nothing after it (${show(out)})`);
ok((await q(`select state from pb_watch where symbol = 'LOWL'`))[0].state === 'off' && (await events()).length === 0, 'off watch: state off, Telegram only');
// qualifies again only with a new high
out = await replay({ sym: 'LOWL', day: '2026-12-17', pc: 1.00, from: '13:01', to: '14:30', price: line('2026-12-17', [['13:01', 1.07], ['13:05', 1.90], ['13:30', 1.45], ['14:30', 1.46]]) });
ok(out.filter(x => x.text.startsWith('LOWL on watch: pulled back from +90%')).length === 1, `a new high and pullback: on watch again (${show(out)})`);
// below the previous day's low
await db.exec(`update price_history set low = 1.20 where symbol = 'LOWL'`);
out = await replay({ sym: 'LOWL', day: '2026-12-17', pc: 1.00, from: '14:31', to: '14:40', price: () => 1.15 });
ok(out.length === 1 && out[0].text === "LOWL off watch — broke below the previous day's low ($1.20).", `below the previous day's low: off (${show(out)})`);

// ---- not quick, not given back, too expensive
await reset();
out = await replay({ sym: 'SLOW', day: '2026-12-17', pc: 1.00, from: '09:30', to: '14:00', price: line('2026-12-17', [['09:30', 1.00], ['13:30', 1.50], ['13:50', 1.25], ['14:00', 1.26]]) });
ok(out.length === 0, `a climb that took more than an hour to reach +20%: never on watch (${show(out)})`);
await reset();
out = await replay({ sym: 'KEEP', day: '2026-12-17', pc: 1.00, from: '09:30', to: '11:30', price: line('2026-12-17', [['09:30', 1.00], ['09:50', 1.60], ['10:00', 1.50], ['11:30', 1.52]]) });
ok(out.length === 0, 'gave back less than a third: not on watch');
out = await replay({ sym: 'BIGP', day: '2026-12-17', pc: 12, from: '09:30', to: '11:00', price: line('2026-12-17', [['09:30', 12], ['09:45', 18], ['10:00', 15], ['11:00', 15]]) });
ok(out.length === 0, 'previous close above $10: not watched');

// ---- the next morning, then it ends at noon; a settings change takes effect
await reset();
await db.exec(`insert into price_history values ('NEXT', '2026-12-16', 0.90, 1.00)`);
await replay({ sym: 'NEXT', day: '2026-12-17', pc: 1.00, from: '09:30', to: '11:00', price: line('2026-12-17', [['09:30', 1.00], ['09:45', 1.60], ['10:00', 1.32], ['11:00', 1.33]]) });
await db.exec(`insert into price_history values ('NEXT', '2026-12-17', 1.00, 1.33)`);
out = await replay({ sym: 'NEXT', day: '2026-12-18', pc: 1.33, from: '04:00', to: '12:30', price: () => 1.34 });
let w = (await q(`select state, off_reason, next_d::text n from pb_watch where symbol = 'NEXT'`))[0];
ok(out.length === 0 && w.state === 'off' && w.off_reason === 'ended' && w.n === '2026-12-18', `carried from 4 AM into the next day, ends quietly at noon (${JSON.stringify(w)})`);
await db.exec(`update pb_settings set giveback_frac = 0.9`);
await reset();
out = await replay({ sym: 'SETT', day: '2026-12-17', pc: 1.00, from: '09:30', to: '11:00', price: line('2026-12-17', [['09:30', 1.00], ['09:45', 1.60], ['10:00', 1.32], ['11:00', 1.33]]) });
ok(out.length === 0, 'one SQL update to pb_settings changes the rule');
await db.exec(`update pb_settings set giveback_frac = 0.3333`);

// ---- volume surge: 1M+ per 10 minutes for 30 minutes, then nothing
await reset();
const surge = (from, to) => ms => ms > ET('2026-12-17', from) && ms <= ET('2026-12-17', to) ? 150_000 : 0;
out = await replay({ sym: 'SURG', day: '2026-12-17', pc: 5, from: '10:00', to: '11:15', price: () => 5.5, vol: surge('10:00', '10:30') });
ev = await events();
ok(out.length === 3 && ev.length === 3 && ev.every(e => e.say === 'Watch SURG — volume and price now.'), `voice 3 times, then silent (${show(out)})`);
ok(out.every((x, i) => !i || ET('2026-12-17', x.hm) - ET('2026-12-17', out[i - 1].hm) >= 600_000), 'at least 10 minutes between them');
ok(/^SURG volume surge: 1(\.\d)?M shares in 10 min, \$5\.50 \(\+10% vs yesterday\)\.$/.test(out[0]?.text || ''), `the Telegram text (${out[0]?.text})`);
await reset();
out = await replay({ sym: 'TOOH', day: '2026-12-17', pc: 25, from: '10:00', to: '10:30', price: () => 26, vol: surge('10:00', '10:30') });
out = out.concat(await replay({ sym: 'TINY', day: '2026-12-17', pc: 0.10, from: '10:00', to: '10:30', price: () => 0.15, vol: surge('10:00', '10:30') }));
await db.exec(`insert into tg_mute values ('MUTE')`);
out = out.concat(await replay({ sym: 'MUTE', day: '2026-12-17', pc: 2, from: '10:00', to: '10:30', price: () => 2.2, vol: surge('10:00', '10:30') }));
ok(out.length === 0 && (await events()).length === 0, `previous close over $20 or under $0.20, or muted: nothing (${show(out)})`);

// ---- feed down: pre-market never guesses
await reset();
await db.exec(`delete from pb_skip`);
out = await replay({ sym: 'DOWN', day: '2026-12-17', pc: 2, from: '07:00', to: '07:40', price: () => 3, vol: () => 150_000, known: () => false });
const skip = await q(`select sess, stocks from pb_skip`);
ok(out.length === 0 && (await events()).length === 0, 'feed down: no pre-market surge alert');
ok(skip.length === 1 && skip[0].sess === 'pre' && skip[0].stocks === 1, `...and the skip is logged (${JSON.stringify(skip)})`);
// the source comes back: the whole morning's total appearing at once is not a surge
const st = { total: 0 };
await reset();
out = await replay({ sym: 'BACK', day: '2026-12-17', pc: 2, from: '07:00', to: '07:40', price: () => 3, vol: () => 150_000, known: () => false, state: st });
out = await replay({ sym: 'BACK', day: '2026-12-17', pc: 2, from: '07:41', to: '07:44', price: () => 3, vol: () => 0, state: st });
ok(out.length === 0, `feed back with 6M+ already traded: no surge out of nothing (${show(out)})`);
// an old number carried forward through an outage is not a fresh one
await reset();
await db.exec(`insert into vol_accum_hist (symbol, d, at, today_vol, pre_vol, post_vol, px, pct, ext_at) values
  ('CARR', '2026-12-17', '2026-12-17T07:50:00-05:00', 100000, 100000, 0, 3, 50, '2026-12-17T07:00:00-05:00'),
  ('CARR', '2026-12-17', '2026-12-17T08:00:00-05:00', 9000000, 9000000, 0, 3, 50, '2026-12-17T08:00:00-05:00')`);
let r = (await q(`select public.pb_eval('2026-12-17T08:00:00-05:00') r`))[0].r;
ok(r.messages.length === 0, 'a stale carried-forward number is not used as the start of the 10 minutes');
// after-hours total that only just got its number
await db.exec(`insert into vol_accum_hist (symbol, d, at, today_vol, pre_vol, post_vol, px, pct, ext_at) values
  ('POST', '2026-12-17', '2026-12-17T16:02:00-05:00', 2000000, 0, null, 3, 50, null),
  ('POST', '2026-12-17', '2026-12-17T16:10:00-05:00', 9000000, 0, 7000000, 3, 50, '2026-12-17T16:10:00-05:00')`);
r = (await q(`select public.pb_eval('2026-12-17T16:10:00-05:00') r`))[0].r;
ok(r.messages.length === 0, 'after-hours number appearing for the first time is not a surge');

// ---- a watched stock that surges: ONE combined line
await reset();
await db.exec(`insert into price_history values ('WIMI', '2026-12-16', 0.48, 0.50)`);
out = await replay({ sym: 'WIMI', day: '2026-12-17', pc: 0.50, from: '09:30', to: '11:00', price: line('2026-12-17', [['09:30', 0.55], ['09:55', 3.50], ['10:25', 1.95], ['11:00', 1.96]]), vol: ms => ms > ET('2026-12-17', '10:40') ? 150_000 : 0 });
const comb = out.filter(x => x.text.includes('surg'));
ok(comb.length >= 1 && comb.every(x => x.text === 'WIMI on watch, volume surging — watch volume and price now.'), `watched + surging: the combined line only (${show(comb)})`);

// ---- snapshots, pinning, measuring order
await db.exec(`insert into vol_accum (symbol, d, today_vol, px, pct, updated_at) values ('SNAP', current_date, 100, 2, 5, now() - interval '5 minutes')`);
await db.exec(`update vol_accum set px = 2.1, updated_at = now() where symbol = 'SNAP'`);
const snap = await q(`select px, pct from vol_accum_hist where symbol = 'SNAP' order by at`);
ok(snap.length === 2 && Number(snap[1].px) === 2.1, 'every snapshot carries price and %, also when only the price moved');
await db.exec(`insert into vol_accum_hist (symbol, d, at, today_vol) values ('OLD1', current_date - 91, now() - interval '91 days', 1), ('OLD2', current_date - 89, now() - interval '89 days', 1)`);
await db.exec(`select public.vol_accum_hist_trim()`);
ok((await q(`select string_agg(symbol, ',') s from vol_accum_hist where symbol like 'OLD%'`))[0].s === 'OLD2', 'snapshots are kept 90 days');
await db.exec(`delete from pb_watch; insert into pb_watch (symbol, d, state, on_at, high) values ('HELD', current_date, 'on', now(), 2);
  insert into price_live values ('BIGM', 3, 40, null, null, 'REGULAR', now())`);
ok((await q(`select symbol from public.alarm_needed_symbols() x(symbol)`)).some(x => x.symbol === 'HELD'), 'a watched stock stays on the fast list');
const ml = (await q(`select symbol from public.vol_movers_list(48)`)).map(x => x.symbol);
ok(ml[0] === 'HELD' && ml.includes('BIGM'), `watched stocks are measured first (${ml})`);
// same-day pattern does not see the extra prices
await db.exec(`delete from intraday_px; insert into intraday_px (symbol, d, at, px, same) values ('TKLF', (now() at time zone 'America/New_York')::date, now(), 2, false)`);
ok((await q(`select * from public.intraday_series(array['TKLF'])`)).length === 0, 'the same-day pattern ignores the watch-only prices');

// ---- nobody else
for (const role of ['anon', 'authenticated']) {
  await db.exec(`set role ${role}`);
  const tries = await Promise.all([`select * from public.pb_settings`, `update public.pb_settings set surge_shares = 1`, `select public.pb_eval()`, `select public.pb_seed('X', 1, '[]'::jsonb)`, `insert into public.pb_watch (symbol, d, state, on_at, high) values ('X', current_date, 'on', now(), 1)`].map(s => db.query(s).then(() => false, () => true)));
  await db.exec('reset role');
  ok(tries.every(Boolean), `${role}: cannot read or change the settings, the watch, or run the rules`);
}
process.exit(fails ? 1 : 0);
