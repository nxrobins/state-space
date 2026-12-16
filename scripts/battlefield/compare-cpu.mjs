// Synchronous SDK work in a separate CPU job. No rendering, message yields or tracing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as candidate from 'state-space-engine/experimental/3d/multiphysics';
import { runCrossing } from '../crossing_checkpoint.mjs';
import { hash } from '../liquid_contact_engine.mjs';
import { firstDifference } from './slice.mjs';
import { forecast } from './rigid-comparison.mjs';
import { frozen, frozenRows, verifyControl } from './frozen-forecasts.mjs';

const digest = (path) => hash(readFileSync(path));
async function engine(api) {
  return { api, profiles: await api.createMultiphysicsProfiles3D() };
}

function measure(build, input, expected) {
  const copy = structuredClone(input);
  let timing;
  const finish = () => {
    const elapsedMs = performance.now() - start;
    const cpu = process.threadCpuUsage(before);
    timing = { elapsedMs, threadCpuMs: (cpu.user + cpu.system) / 1000 };
  };
  const before = process.threadCpuUsage(),
    start = performance.now();
  const frames = forecast(
    build,
    copy,
    typeof copy.command === 'string',
    { record() {} },
    { advance: (plan) => plan.advance(256) },
    finish,
  );
  assert.deepEqual(firstDifference(expected, frames), null);
  assert.ok(timing);
  return timing;
}

await runCrossing(
  'forecast-cpu-pairs',
  (header) => ({ ...header, status: 'started', frozen, rounds: [] }),
  async ({ summary, save }) => {
    assert.equal(process.argv.length, 4, 'Expected the control capture and SDK');
    const hosted = JSON.parse(readFileSync(resolve(process.argv[2], 'windows.json'), 'utf8'));
    verifyControl(hosted);
    const inputs = frozenRows('inputs'),
      expected = frozenRows('expected');
    const original = pathToFileURL(process.argv[3]);
    const current = new URL(import.meta.resolve('state-space-engine/experimental/3d/multiphysics'));
    summary.original = digest(original);
    assert.equal(summary.original, hosted.sdkSHA256, 'Control SDK differs from the hosted build');
    summary.candidate = digest(current);
    assert.notEqual(summary.candidate, summary.original);
    const engines = {
      original: await engine(await import(original.href)),
      candidate: await engine(candidate),
    };
    for (let attempt = 1; attempt <= 20; attempt++) {
      const order = attempt % 2 ? ['original', 'candidate'] : ['candidate', 'original'];
      const rows = [];
      summary.rounds.push({ attempt, order, rows });
      for (const [i, input] of inputs.entries()) {
        const row = { index: i };
        for (const label of order) row[label] = measure(engines[label], input, expected[i]);
        rows.push(row);
        if ((i + 1) % 12 === 0) console.log('Paired CPU', attempt, i + 1);
      }
      save();
      console.log('Exact CPU pairs', attempt, rows.length, order[0], 'first');
    }
    assert.equal(digest(original), summary.original);
    assert.equal(digest(current), summary.candidate);
  },
  { saveStart: true },
);
