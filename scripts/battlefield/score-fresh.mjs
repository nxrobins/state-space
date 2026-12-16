// After build:sdk, pass the hosted native bundle directory followed by one
// supervised report.json per attempt, in collection order. Never rerun missing data.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { guardNode } from '../verification_guard.mjs';
import { unpack } from './slice.mjs';
import { scoreFreshCrossing } from './score-forecasts.mjs';

await guardNode('cpu', 120);
const [phase, bundle, ...paths] = process.argv.slice(2);
if (!bundle || !paths.length)
  throw Error('Usage: score-fresh.mjs development|acceptance BUNDLE REPORT.json ...');
const read = (path) => readFileSync(path, 'utf8');
function* reports() {
  for (const path of paths) yield JSON.parse(read(path));
}
const score = scoreFreshCrossing(
  phase,
  JSON.parse(read(join(bundle, 'manifest.json'))),
  unpack(read(join(bundle, 'choices.json'))),
  reports(),
);
console.log(JSON.stringify(score, null, 2));
if (!score.passed) process.exitCode = 1;
