// STEP 258 item 4: an alarm's Telegram goes out in the SAME fast-scan run (same minute). The rows are queued by alarm_eval and sent by the telegram-outbox
// function straight after, before the slow parts of the run (volume measuring). Checked on the source: no Deno or Yahoo needed here.
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../../supabase/functions/fast-scan/index.ts', import.meta.url), 'utf8');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const at = s => src.indexOf(s);
const evalAt = at("rpc('alarm_eval')"), flushCall = src.indexOf('await flush()', evalAt), ticksAt = at("from('fast_ticks').insert"), volAt = src.indexOf('volAccum(', evalAt);
ok(evalAt > 0 && flushCall > evalAt, 'alarm_eval is followed by flush() in the same run');
ok(/Number\(queued\) > 0\) await flush\(\)/.test(src), 'flush() runs whenever alarm_eval queued at least one message');
ok(ticksAt > 0 && ticksAt < evalAt, 'the alarms are evaluated after this minute\'s prices are stored');
ok(volAt < 0 || flushCall < volAt, 'the Telegram goes out before the slow volume work of the run');
ok(/functions\/v1\/telegram-outbox/.test(src.slice(at('async function flush()'), at('async function flush()') + 400)), 'flush() calls the telegram-outbox function');
const flushBody = src.slice(at('async function flush()'), at('Deno.serve('));
ok(/AbortSignal\.timeout\(30_000\)/.test(flushBody) && /catch/.test(flushBody), 'a slow or failing send never stops the scan (30 s limit, errors swallowed)');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
