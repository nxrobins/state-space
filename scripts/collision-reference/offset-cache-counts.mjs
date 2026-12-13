import assert from 'node:assert/strict';
import { measureCache } from './measure-cache.mjs';

export async function countOffsetCache(api, packet, config, baseline, attempt, bundleDirectory) {
  return measureCache(compare, api, packet, config, baseline, attempt, bundleDirectory);
}

function compare(previous, current, count) {
  const scalarSubtractCount = (functions) => {
    const matches = functions.filter(
      (f) =>
        f.source === 'engine/experimental/multiphysics/math.ts' && f.function === 'subtractVec3',
    );
    assert.equal(matches.length, 1, 'vector subtraction function');
    return matches[0].callCount;
  };
  const totalSubtractBefore = scalarSubtractCount(previous),
    totalSubtractAfter = scalarSubtractCount(current);
  const before = 491280,
    after = 17088;
  assert.equal(totalSubtractBefore - totalSubtractAfter, before - after);
  assert.equal(count(previous, 'pointVelocity'), 315772);
  assert.equal(count(current, 'pointVelocity'), 25276);
  assert.equal(count(current, 'effective'), 8544);
  for (const name of [
    'createRigidStep3D',
    'relative',
    'impulse',
    'apply',
    'record',
    'omega',
    'contactGeometry',
    'manifold',
    'solve3',
    'project',
    'nextImpact',
    'diskSolution',
    'effective',
  ])
    assert.equal(count(current, name), count(previous, name), name + ' execution count changed');

  return {
    before,
    after,
    totalSubtractBefore,
    totalSubtractAfter,
    interpretation:
      'Precise coverage disables optimization; these timings are not performance evidence. Total vector subtraction calls confirm the targeted offset reduction; other selected helper counts and complete replay match the denominator-cache baseline.',
  };
}
