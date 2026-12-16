// One CPU-only diagnostic, distinct from the scored browser comparison.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { resolve } from 'node:path';
import * as api from 'state-space-engine/experimental/3d/multiphysics';
import { runCrossing } from '../crossing_checkpoint.mjs';
import { hash } from '../liquid_contact_engine.mjs';
import { firstDifference } from './slice.mjs';
import { forecast, replay } from './rigid-comparison.mjs';
import { probeEngine } from './rigid-probes.mjs';
import { frozen, frozenRows } from './frozen-forecasts.mjs';

function count(events) {
  const boxes = { fixed: 0, rotating: 0, visits: 0, calls: 0 };
  const particles = { ...boxes };
  for (const [kind, particle, rotating, visits, calls] of events) {
    if (kind !== 'corners') continue;
    const row = particle ? particles : boxes;
    row[rotating ? 'rotating' : 'fixed']++;
    row.visits += visits;
    row.calls += calls;
    assert.equal(visits, particle ? 8 : 64);
    assert.equal(calls, particle ? 8 : 128);
  }
  assert.equal(boxes.fixed + particles.fixed, events.filter((e) => e[0] === 'fixed').length);
  assert.equal(
    boxes.rotating + particles.rotating,
    events.filter((e) => e[0] === 'rotating').length,
  );
  return { boxes, particles };
}

// Count inclusive V8 samples. Ignore unrelated pointVelocity uses outside
// the two interval checks. Inlining and sampling resolution can hide frames.
function samples({ nodes, samples }) {
  const parents = new Map(),
    names = new Map();
  for (const node of nodes) {
    names.set(node.id, node.callFrame.functionName);
    for (const id of node.children ?? []) parents.set(id, node.id);
  }
  let intervals = 0,
    velocity = 0,
    rigid = 0;
  for (let id of samples) {
    const path = [];
    while (id !== undefined) {
      path.push(names.get(id));
      id = parents.get(id);
    }
    if (path.includes('nextImpact')) rigid++;
    if (!path.includes('certifiedInterval')) continue;
    intervals++;
    if (path.includes('pointVelocity')) velocity++;
  }
  return { total: samples.length, nextImpact: rigid, intervals, velocity };
}

await runCrossing(
  'corner-profile',
  (header) => ({ ...header, status: 'started', frozen, cases: [] }),
  async ({ folder, summary, save }) => {
    assert.equal(process.argv.length, 3);
    const inputs = frozenRows('inputs'),
      expected = frozenRows('expected');
    const counted = await probeEngine(process.cwd(), folder, 'corners');
    summary.rigidSHA256 = counted.rigidSHA256;
    summary.sdkSHA256 = hash(
      readFileSync(new URL(import.meta.resolve('state-space-engine/experimental/3d/multiphysics'))),
    );
    for (const [index, input] of inputs.entries()) {
      const { events } = replay(counted, input, expected[index], [256]);
      const row = { index, tick: input.state.tick ?? input.state.world.tick, ...count(events) };
      summary.cases.push(row);
      console.log('Exact count', index, row.tick, row.boxes.calls, row.particles.calls);
    }
    save();
    const engine = { api, profiles: await api.createMultiphysicsProfiles3D() };
    const session = new Session();
    session.connect();
    try {
      await session.post('Profiler.enable');
      await session.post('Profiler.setSamplingInterval', { interval: 250 });
      await session.post('Profiler.start');
      for (const [i, input] of inputs.entries()) {
        const copy = structuredClone(input);
        const previous = process.threadCpuUsage(),
          start = performance.now();
        const actual = forecast(
          engine,
          copy,
          i >= 48,
          { record() {} },
          { advance: (plan) => plan.advance(256) },
        );
        const elapsedMs = performance.now() - start,
          cpu = process.threadCpuUsage(previous);
        assert.deepEqual(firstDifference(expected[i], actual), null);
        Object.assign(summary.cases[i], { elapsedMs, threadCpuMs: (cpu.user + cpu.system) / 1000 });
        if (i % 5 === 0) console.log('Exact sampled forecast', i);
      }
      const { profile } = await session.post('Profiler.stop');
      writeFileSync(resolve(folder, 'forecast.cpuprofile'), JSON.stringify(profile));
      summary.samples = samples(profile);
      console.log('Corner profile', JSON.stringify(summary.samples));
    } finally {
      session.disconnect();
    }
  },
  { saveStart: true },
);
