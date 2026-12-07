import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const max = Number(process.env.ACCEPTANCE_PASSES || 3);
if (!Number.isSafeInteger(max) || max < 1 || max > 10) throw Error('Use 1–10 acceptance passes');
fs.mkdirSync('work/acceptance', { recursive: true });
const rounds = [];
function run(args, filename) {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 180000 });
  fs.writeFileSync('work/acceptance/' + filename, (result.stdout || '') + (result.stderr || ''));
  return { command: args.join(' '), passed: result.status === 0, exitCode: result.status, error: result.error?.message };
}
// Rebuild once, then repeat stateful tests with independent temporary stores and fault injection.
const build = run(['scripts/build-all.mjs'], 'build.txt');
if (!build.passed) { console.error('Build failed; see work/acceptance/build.txt'); process.exit(1); }
for (let i = 1; i <= max; i++) {
  const tests = fs.readdirSync('test').filter(n => n.endsWith('.test.mjs')).map(n => 'test/' + n);
  const result = run(['--test', ...tests], `pass-${i}.txt`); rounds.push({ pass: i, ...result });
  console.log(`Acceptance pass ${i}/${max}: ${result.passed ? 'PASS' : 'FAIL'}`);
  if (!result.passed) break;
}
const report = { version: JSON.parse(fs.readFileSync('package.json')).version, at: new Date().toISOString(), build, rounds, passed: rounds.length === max && rounds.every(r => r.passed), limitations: ['No desktop/browser UI automation or screenshots; physical iOS/Android touch and PWA installation are not verified.'] };
fs.writeFileSync('work/acceptance/report.json', JSON.stringify(report, null, 2));
process.exitCode = report.passed ? 0 : 1;
