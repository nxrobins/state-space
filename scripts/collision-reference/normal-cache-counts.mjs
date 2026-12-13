import assert from 'node:assert/strict';
import { measureCache } from './measure-cache.mjs';

export async function countNormalCache(api, packet, config, baseline, attempt, bundleDirectory) {
  return measureCache(compare, api, packet, config, baseline, attempt, bundleDirectory);
}

function compare(previous, current, count) {
  const before = count(previous, 'effective'),
    after = count(current, 'effective');
  assert.equal(before, 122464);
  assert.equal(after, 8544);
  for (const name of [
    'createRigidStep3D',
    'relative',
    'impulse',
    'apply',
    'record',
    'pointVelocity',
    'omega',
    'contactGeometry',
    'manifold',
    'solve3',
    'project',
    'nextImpact',
    'diskSolution',
  ])
    assert.equal(count(current, name), count(previous, name), name + ' execution count changed');

  return {
    before,
    after,
    interpretation:
      'Precise coverage disables optimization; these timings are not performance evidence. Counts and complete replay are checked against the frozen pre-cache workload.',
  };
}
