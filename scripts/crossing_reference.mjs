import assert from 'node:assert/strict';
export { at, crossingSolid, crossingWater } from './moving_crossing_scene.mjs';
export function direct(api, profiles, state) {
  const job = api.createMultiphysicsTickJob3D(profiles, state);
  while (job.progress().status === 'running') job.advance(256);
  return job.result();
}
export function replay(api, profiles, initial, results, checkpoints) {
  const world = api.createMultiphysicsWorld3D(profiles, initial);
  for (const [i, expected] of results.entries()) {
    if (checkpoints.includes(i)) {
      const save = JSON.parse(JSON.stringify(world.snapshot()));
      world.restore(save);
    }
    const preview = world.prepare([], 1);
    while (preview.progress().status === 'running') preview.advance(1);
    const { result } = world.commit(preview);
    assert.deepEqual(
      { snapshot: result.snapshot, report: result.ticks[0] },
      expected,
      'restored replay at tick ' + (i + 1),
    );
    assert.deepEqual(world.snapshot(), expected.snapshot, 'published state at tick ' + (i + 1));
  }
  return checkpoints;
}
