// One hosted restore. Only the public save and one player order cross this boundary.
import assert from 'node:assert/strict';
import { parentPort, workerData } from 'node:worker_threads';
import * as api from 'state-space-engine/experimental/3d/multiphysics';
import { createCrossingMission } from '../../examples/crossing-mission/mission.mjs';
import { sliceTicks } from './slice.mjs';

const { state, command } = workerData;
const mission = createCrossingMission(api, await api.createMultiphysicsProfiles3D(), state);
const before = mission.state();
assert.equal(before.status, 'active');
const plan = mission.prepare(command);
const frames = [];
while (frames.length < sliceTicks) {
  const frame = plan.advance(256);
  if (frame) frames.push(frame);
}
assert.equal(plan.status(), 'running');
assert.deepEqual(mission.save(), state);
assert.equal(plan.cancel(), true);
assert.throws(() => mission.commit(plan), /consumed|stale/);
assert.deepEqual(mission.save(), state);
assert.deepEqual(mission.state(), before);
parentPort.postMessage(frames);
