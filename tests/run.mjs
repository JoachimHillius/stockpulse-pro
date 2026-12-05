// Runs every suite in suites/. Prints one line (plus the failed check names); full logs go to output/.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url)), out = root + 'output/';
fs.mkdirSync(out, { recursive: true });
const only = process.argv.slice(2);
const suites = fs.readdirSync(root + 'suites').filter(f => f.endsWith('.mjs') && (!only.length || only.includes(f.slice(0, -4)))).sort();

const run = file => new Promise(done => {
  const name = file.slice(0, -4);
  const own = /^const NOW = '/m.test(fs.readFileSync(root + 'suites/' + file, 'utf8'));   // brings its own fixed day (see lib/freeze.mjs)
  const child = spawn(process.execPath, ['--import', root + 'lib/freeze.mjs', root + 'suites/' + file], { env: { ...process.env, ...(own ? { OWN_CLOCK: '1' } : {}) } });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 15 * 60e3);
  child.on('close', code => {
    clearTimeout(timer);
    fs.writeFileSync(out + name + '.log', log);
    const lines = log.split('\n'), failed = lines.filter(l => l.startsWith('FAIL')).map(l => `${name}: ${l.slice(5, 200)}`);
    const passed = lines.filter(l => l.startsWith('PASS')).length;
    if (!failed.length && (code !== 0 || !passed)) failed.push(`${name}: stopped before finishing (see output/${name}.log)`);
    done({ name, passed, failed });
  });
});

const queue = [...suites], results = [];
await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) results.push(await run(queue.shift())); }));
fs.writeFileSync(out + 'summary.txt', results.sort((a, b) => a.name.localeCompare(b.name)).map(r => `${r.name} passed=${r.passed} failed=${r.failed.length}`).join('\n') + '\n');
const failed = results.flatMap(r => r.failed);
if (!suites.length) failed.push('no suites found');
if (!failed.length) console.log('Release check: PASSED');
else {
  const broken = results.filter(r => r.failed.length).map(r => r.name);
  console.log(`Release check: FAILED — ${failed.length} check${failed.length > 1 ? 's' : ''} in ${broken.join(', ')}`);
  console.log([...new Set(failed)].slice(0, 40).join('\n'));
  process.exitCode = 1;
}
