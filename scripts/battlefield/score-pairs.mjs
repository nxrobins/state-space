import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { guardNode } from '../verification_guard.mjs';
import { paired } from './paired-forecasts.mjs';

await guardNode('cpu', 120);
const [folder, cpu] = process.argv.slice(2);
const read = (...parts) => readFileSync(resolve(folder, ...parts), 'utf8');
const builds = {};
for (const label of ['original', 'candidate']) {
  builds[label] = {
    bytes: read(label, 'inputs.json'),
    plan: JSON.parse(read(label, 'plan.json')),
    stages: JSON.parse(read(label, 'observations.json')),
  };
}
const result = paired(
  builds,
  JSON.parse(read('sequence.json')),
  JSON.parse(readFileSync(cpu, 'utf8')),
);
const rows = result.cases.map(({ original, candidate, metrics }) => {
  const row = { mode: original.mode, tick: original.tick, order: original.order ?? '' };
  for (const [build, c] of Object.entries({ original, candidate }))
    for (const key of ['under100', 'p50', 'p95', 'max']) row[build + '_' + key] = c[key];
  for (const [metric, data] of Object.entries(metrics))
    for (const [key, value] of Object.entries(data)) row[metric + '_' + key] = value;
  return row;
});
const header = Object.keys(rows[0]);
writeFileSync(resolve(folder, 'comparison.json'), JSON.stringify(result, null, 2) + '\n', {
  flag: 'wx',
});
writeFileSync(
  resolve(folder, 'comparison.csv'),
  [header, ...rows.map(Object.values)].map((row) => row.join(',')).join('\n') + '\n',
  { flag: 'wx' },
);
console.log('Verified', rows.length, 'decisions with 20 pairs each');
