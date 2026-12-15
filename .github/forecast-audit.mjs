// Diagnostic branch only. Compare all public progress records without timing the checks.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createMultiphysicsProfiles3D, createMultiphysicsWorld3D } from 'state-space-engine/experimental/3d/multiphysics';
import { guardNode } from '../verification_guard.mjs';
import { pack, unpack } from './slice.mjs';

await guardNode('cpu', 300);
const hash = (x) => createHash('sha256').update(x).digest('hex');
const bytes = await readFile(process.argv[2]);
const reference = '37e4cbe4321da8272db6bd049de241c32652e76172794c8ca6048fb816f5bf0c';
assert.equal(hash(bytes), reference);
const packet = unpack(bytes.toString('utf8'));
const profiles = await createMultiphysicsProfiles3D();
const world = createMultiphysicsWorld3D(profiles, packet.initial);
const report = { reference, checks: [], walks: [] };
assert.equal(packet.slices.length, 24);
function reject(label, operation, pattern) {
  const original = world.snapshot();
  const version = world.revision();
  assert.throws(operation, (e) => {
    assert.match(e.message, pattern);
    report.checks.push([original.tick, label, e.name, e.message]);
    return true;
  });
  assert.deepEqual(world.snapshot(), original);
  assert.equal(world.revision(), version);
}

function controls(edits) {
  const original = world.snapshot();
  reject('missing parcel', () => world.prepare([{ kind: 'heat', id: 'absent', energyQ: 1 }]), /absent matter/);
  reject('too many ticks', () => world.prepare(edits, 3), /zero, one or two/);
  const plan = world.prepare(edits, 1);
  reject('low budget', () => plan.advance(0), /Invalid preview budget/);
  reject('high budget', () => plan.advance(257), /Invalid preview budget/);
  assert.equal(plan.advance(1).status, 'running');
  reject('early publish', () => world.commit(plan), /not ready/);
  assert.equal(plan.cancel(), true);
  assert.equal(plan.cancel(), false);
  assert.equal(plan.advance(256).status, 'cancelled');
  reject('publish cancelled', () => world.commit(plan), /not ready/);
  assert.deepEqual(world.snapshot(), original);
  const stale = world.prepare([], 0);
  assert.equal(stale.advance(1).status, 'ready');
  world.restore(unpack(pack(original)));
  assert.deepEqual(world.snapshot(), original);
  reject('publish after restore', () => world.commit(stale), /stale/);
  const detached = world.snapshot();
  detached.tick++;
  assert.deepEqual(world.snapshot(), original);
}

for (const budgets of [[256], [1, 7, 128, 255, 64, 256]]) {
  world.restore(unpack(pack(packet.initial)));
  const rows = [];
  for (const slice of packet.slices) {
    assert.equal(slice.edits.length, 4);
    assert.equal(slice.results.length, 4);
    assert.equal(world.snapshot().tick, slice.tick);
    if ([104, 112].includes(slice.tick)) controls(slice.edits[0]);
    for (const [i, edits] of slice.edits.entries()) {
      const initial = world.snapshot();
      const version = world.revision();
      const p = world.prepare(edits, 1);
      const steps = [];
      let work = 0;
      while (true) {
        const budget = budgets[steps.length % budgets.length];
        const state = p.advance(budget);
        assert.deepEqual(state, p.progress());
        assert.ok(state.lastAdvanceWork >= 0 && state.lastAdvanceWork <= budget);
        work += state.lastAdvanceWork;
        assert.equal(state.work, work);
        steps.push([budget, state.status, state.completedTicks, state.lastAdvanceWork, state.work]);
        if (state.status === 'ready') break;
        assert.equal(state.status, 'running');
        assert.ok(state.lastAdvanceWork > 0);
      }
      assert.deepEqual(world.snapshot(), initial);
      assert.equal(world.revision(), version);
      const expected = slice.results[i];
      assert.deepEqual(p.result(), expected);
      const published = world.commit(p);
      assert.equal(published.revision, version + 1);
      assert.deepEqual(published.result, expected);
      assert.deepEqual(world.snapshot(), expected.snapshot);
      if ([104, 112].includes(slice.tick)) reject('double commit', () => world.commit(p), /stale/);
      rows.push({ tick: initial.tick, digest: hash(pack(published.result)), work, steps });
    }
    // A save/reload boundary between every four-tick command.
    world.restore(unpack(pack(world.snapshot())));
    assert.deepEqual(world.snapshot(), slice.results.at(-1).snapshot);
  }
  assert.equal(rows.length, 96);
  report.walks.push({ budgets, rows });
}
const compact = (walk) => walk.rows.map(({ tick, digest, work }) => [tick, digest, work]);
assert.deepEqual(compact(report.walks[0]), compact(report.walks[1]));
assert.equal(hash(pack(packet)), reference);
await writeFile('dist/verification/forecast-audit.json', pack(report) + '\n', { flag: 'wx' });
console.log('Exact forecast walks:', report.walks.length, report.checks.length, hash(pack(report)));
