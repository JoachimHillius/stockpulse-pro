// STEP 169: tier square on Telegram messages. 🟦 MAG 7+ · 🟫 large cap · small cap nothing. Fake tier lists, no database, no Telegram.
import { register } from 'node:module';
import fs from 'node:fs';
import { addTierToText, lineSymbol, MAG_SQUARE, LARGE_SQUARE } from '../../supabase/functions/_shared/tier.js';
import { TIERS, CASES, RULE_CASES, squareFor } from '../lib/tier-cases.mjs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

const squareOf = sym => TIERS[sym] || '';
for (const c of CASES) { const got = addTierToText(c.text, squareOf); ok(got === c.want, `tier rule: ${c.name}${got === c.want ? '' : ' → ' + JSON.stringify(got)}`); }
ok(MAG_SQUARE === '🟦' && LARGE_SQUARE === '🟫', 'the two squares are 🟦 (MAG 7+) and 🟫 (large cap)');
ok(lineSymbol('🔎 <b>TOMORROW\'S SCAN</b> · close of 12/9') === null && lineSymbol('📐 <b>NVDA</b> — A-B-C-D setup forming') === 'NVDA', 'symbol finder: a title is not a ticker, a bold ticker is');

for (const c of RULE_CASES) ok(squareFor(c) === c.want, `🟫 rule: ${c.name}`);
// ---- the helper edge functions call (asks the database function tg_tier for each ticker)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('npm:@supabase')) return { url: ${JSON.stringify(new URL('../lib/stub-supabase.mjs', import.meta.url).href)}, shortCircuit: true }; return n(s, c); }`));
const { DB } = await import('../lib/stub-supabase.mjs');
const { addTier } = await import('../../supabase/functions/_shared/tier.ts');
const asked = [];
DB.rpc = { tg_tier: ({ p_symbol }) => { asked.push(p_symbol); return squareOf(p_symbol); } };
const supa = (await import('npm:@supabase/supabase-js@2')).createClient();
ok(await addTier(supa, '⚡ TSLA +10% in 5 min · $420.10\nSTOP TSLA to mute') === '⚡ TSLA +10% in 5 min · $420.10  🟦\nSTOP TSLA to mute' && asked.join() === 'TSLA', 'helper: TSLA message gets 🟦 at the end of line 1 (one lookup)');
ok(await addTier(supa, '⚠ XOM float up') === '⚠ XOM float up  🟫' && await addTier(supa, '⚠ ABCD float up') === '⚠ ABCD float up', 'helper: one large cap → 🟫, one small cap → nothing');
asked.length = 0;
ok(await addTier(supa, '⚠ Fed decision today 2:00 PM — too risky to trade') === '⚠ Fed decision today 2:00 PM — too risky to trade' && !asked.length, 'helper: a message with no symbol is unchanged and costs no lookup');
ok(await addTier(supa, '📋 <b>POSITIONS</b>\n➡️ <b>TSLA</b> $1\n➡️ <b>KO</b> $2') === '📋 <b>POSITIONS</b>\n➡️ <b>TSLA</b> $1  🟦\n➡️ <b>KO</b> $2  🟫', 'helper: several symbols → a square on each symbol line');
DB.rpc = { tg_tier: () => 'not a square' };
ok(await addTier(supa, '⚠ XOM float up') === '⚠ XOM float up', 'helper: a strange answer from the database means no square, the message still goes');
supa.rpc = async () => { throw new Error('database down'); };
console.error = () => {};   // the helper logs the failure; not needed in the test output
ok(await addTier(supa, '⚠ XOM float up') === '⚠ XOM float up', 'helper: database down → the message goes out unchanged');

// ---- every Telegram sender uses the helper; the lists exist only in the SQL function
const fn = f => fs.readFileSync(new URL('../../supabase/functions/' + f, import.meta.url), 'utf8');
const senders = ['abcd-scan', 'float-sync', 'sp-alerts', 'fast-scan', 'rsi-scan', 'next-day', 'outlook35'];
ok(senders.every(s => /addTier\(supa, /.test(fn(s + '/index.ts')) && /_shared\/tier\.ts/.test(fn(s + '/index.ts'))), `senders using the shared helper: ${senders.join(', ')}`);
const everyOutboxInsert = fs.readdirSync(new URL('../../supabase/functions/', import.meta.url)).filter(d => !d.startsWith('_') && d !== 'telegram-outbox').flatMap(d => fn(d + '/index.ts').split('\n').filter(l => /from\('telegram_outbox'\)\.insert/.test(l)).map(l => d + ': ' + l));
const missing = everyOutboxInsert.filter(l => !/addTier/.test(l) && !l.startsWith('xsp-spx:') && !l.startsWith('schwab-auth:') && !/status: 'sent'/.test(l));   // rsi-scan's copy of a message it already tiered and sent
ok(missing.length === 0, `every edge-function insert into telegram_outbox goes through addTier (xsp-spx: market summaries have no symbol; schwab-auth: the re-login reminder has no ticker)${missing.length ? ' — missing: ' + missing.join(' | ').slice(0, 300) : ''}`);
const sql = fs.readFileSync(new URL('../../supabase/migrations/20261214_next_day_outlook.sql', import.meta.url), 'utf8');
ok(/function public\.tg_tier\(/.test(sql) && /function public\.tg_add_tier\(/.test(sql) && /before insert on public\.telegram_outbox/.test(sql) && /list = 'mag7'/.test(sql) && />= 10/.test(sql) && /limit 252/.test(sql) && /x\.hi <= 5 \* x\.cur/.test(sql) && /x\.cur >= 3/.test(sql) && /price_history where symbol = upper\(p_symbol\) order by trading_date desc limit 252/.test(sql), 'SQL: tg_tier, tg_add_tier and the before-insert trigger on telegram_outbox exist (lists: sp_compare mag7, price >= 10)');
ok(!/'TSLA'.*🟦|🟦.*'TSLA'/.test(fn('_shared/tier.js')) && !/\bTSLA\b/.test(fn('_shared/tier.js').replace(/\/\/.*$/gm, '')), 'no ticker list is copied into the TypeScript helper');

console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
