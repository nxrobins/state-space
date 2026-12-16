import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guardNode } from '../verification_guard.mjs';
import { baseline } from './baseline.mjs';

await guardNode('cpu', 120);
const folder = process.argv[2];
const read = (name) => readFileSync(join(folder, name + '.json'), 'utf8');
const result = baseline(JSON.parse(read('plan')), read('inputs'), JSON.parse(read('observations')));
writeFileSync(join(folder, 'baseline.json'), JSON.stringify(result, null, 2) + '\n', {
  flag: 'wx',
});
const rows = [
  [
    'Mode',
    'Start tick',
    'Order',
    'Under 100 ms',
    'Attempts',
    'Median ms',
    'P95 ms',
    'Max ms',
    'Worker median ms',
    'Round trip median ms',
    'Draw median ms',
    'Render median ms',
    'Frame completion median ms',
    'Load median ms',
  ],
];
for (const item of result.cases) {
  const { mode, tick, order, under100, count, p50, p95, max, timings: t } = item;
  rows.push([
    mode,
    tick,
    order,
    under100,
    count,
    p50,
    p95,
    max,
    t.workerMs.p50,
    t.transportPreviewMs.p50,
    t.drawMs.p50,
    t.renderMs.p50,
    t.frameCompletionMs.p50,
    t.loadToReadyMs?.p50,
  ]);
}
writeFileSync(join(folder, 'baseline.csv'), rows.map((row) => row.join(',')).join('\n') + '\n', {
  flag: 'wx',
});
console.log(
  'Complete baseline',
  result.observations,
  'observations',
  result.exactTicks,
  'ticks',
  result.cases.filter((item) => item.passed).length,
  'of 53 decisions met the target',
);
