import assert from 'node:assert/strict';
import { createCrossingMission } from '../../examples/crossing-mission/mission.mjs';
import { crossingSolid } from '../crossing_reference.mjs';
import { firstDifference } from './slice.mjs';

class Divergence extends Error {
  constructor(index, expected, actual, difference) {
    super(`Event ${index} (${expected?.[0]} vs ${actual?.[0]}) ${JSON.stringify(difference)}`);
    this.event = expected?.[0];
    this.actual = actual?.[0];
    this.index = index;
    this.difference = difference;
  }
}

// Hold at most one decision's reference. Compare the other run as each event
// happens, before a later convergence or an unrelated error can mask a fault.
function trace(api, expected) {
  const rows = expected ?? [];
  let index = 0,
    sweeping = false;
  function record(...event) {
    if (expected) {
      const difference = firstDifference(rows[index], event);
      if (difference) throw new Divergence(index, rows[index], event, difference);
    } else rows.push(event);
    if (event[0] === 'work' && event[1] === 'sweep') sweeping = true;
    index++;
  }
  api.watch(record);
  return {
    record,
    sweeping: () => sweeping,
    position: () => index,
    finish() {
      assert.equal(index, rows.length, 'Truncated collision trace');
      api.watch(undefined);
      return rows;
    },
  };
}

function failure(call, pattern) {
  try {
    call();
  } catch (error) {
    if (error instanceof Divergence) throw error;
    assert.match(error.message, pattern);
    return [error.name, error.message];
  }
  assert.fail('Expected rejection ' + pattern);
}

// Public yields are schedule-specific. Internal solver events are identical
// even across different partitions of the same work.
function driver(events, budgets, expected) {
  let i = 0;
  const yields = expected ?? [];
  return {
    advance(plan) {
      const budget = budgets[i % budgets.length];
      const value = plan.advance(budget);
      const row = [budget, events.position(), value?.result ? value.result.snapshot.tick : value];
      if (expected) {
        const diff = firstDifference(expected[i], row);
        if (diff) throw new Error('Advance ' + i + ' ' + JSON.stringify(diff));
      } else yields.push(row);
      i++;
      return value;
    },
    finish() {
      assert.equal(i, yields.length, 'Missing public yield');
      return yields;
    },
  };
}

export function forecast({ api, profiles }, { state, command }, mission, events, next, completed) {
  const frames = [];
  if (mission) {
    const session = createCrossingMission(api, profiles, state);
    const plan = session.prepare(command);
    while (frames.length < 4) {
      const frame = next.advance(plan);
      if (frame) frames.push(frame);
    }
    completed?.();
    assert.equal(plan.status(), 'running');
    assert.equal(plan.cancel(), true);
    events.record(
      'cancel',
      plan.status(),
      failure(() => session.commit(plan), /consumed|stale/),
    );
    assert.deepEqual(session.save(), state);
  } else {
    const world = api.createMultiphysicsWorld3D(profiles, state);
    for (const edits of command) {
      const plan = world.prepare(edits, 1);
      while (next.advance(plan).status === 'running') {
        /* bounded public preview */
      }
      frames.push({ edits, result: world.commit(plan).result });
    }
    completed?.();
    assert.deepEqual(world.snapshot(), frames.at(-1).result.snapshot);
  }
  return frames;
}

function cancelSweep({ api, profiles }, { state, command }, events, next) {
  const world = api.createMultiphysicsWorld3D(profiles, state);
  const plan = world.prepare(command[0], 1);
  do {
    assert.equal(next.advance(plan).status, 'running', 'Must cancel inside an active tick');
  } while (!events.sweeping());
  assert.equal(plan.cancel(), true);
  assert.equal(plan.cancel(), false);
  assert.equal(plan.progress().status, 'cancelled');
  events.record(
    'cancel',
    plan.progress(),
    failure(() => world.commit(plan), /stale|not ready/),
  );
  assert.deepEqual(world.snapshot(), state);
  assert.equal(world.revision(), 0);
}

export function replay(engine, input, frames, budgets, expected, publicYields) {
  const events = trace(engine.api, expected);
  const next = driver(events, budgets, publicYields);
  if (frames) {
    const actual = forecast(
      engine,
      structuredClone(input),
      typeof input.command === 'string',
      events,
      next,
    );
    assert.equal(actual.length, 4);
    assert.deepEqual(firstDifference(frames, actual), null, 'Frozen four-tick forecast');
  } else cancelSweep(engine, structuredClone(input), events, next);
  return { events: events.finish(), yields: next.finish() };
}

// Small independent probes guarantee that a real rotating pass, a rejected
// gravity trial, and errors before and after the first yield all occur.
export function exercise(engine, scenario, expected) {
  const { api, profiles } = engine;
  const events = trace(api, expected);
  const solid = (...args) => crossingSolid(api, profiles, ...args);
  const floor = solid('floor', [0, 0, 0], [4, 0.5, 4], 1);
  const rod = solid('rod', [0, 1.5, 0], [1.5, 0.1, 0.1], 1);
  rod.intrinsicAngularMomentum = [0, 0, -rod.principalInertia[2]];
  const falling = solid('falling', [0, 1.1125, 0], [0.5, 0.5, 0.5], 1, [0, -2, 0]);
  const rotating = scenario === 'rod';
  const parcels = [rotating ? rod : falling, floor];
  const before = structuredClone(parcels);
  const create = (extra) =>
    api.createRigidStep3D(parcels, [], ['floor'], {
      dt: rotating ? 0.9 : 0.1,
      friction: 0,
      maxEvents: 1024,
      ...(!rotating && { gravity: [0, -10, 0], restitution: 0.5 }),
      ...extra,
    });
  if (scenario === 'failure') {
    events.record(
      'failure',
      failure(() => create({ maxWork: 0 }), /Invalid rigid work bound/),
    );
    const job = create({ maxWork: 1 });
    assert.equal(job.next().done, false);
    events.record(
      'failure',
      failure(() => job.next(), /Rigid work limit exceeded/),
    );
    assert.deepEqual(job.next(), { done: true, value: undefined });
  } else {
    const job = create();
    let result = job.next();
    while (!result.done) result = job.next();
    events.record('result', result.value);
  }
  assert.deepEqual(parcels, before);
  return events.finish();
}

export function requireDetection(engine, scenario, expected, site, actualSite) {
  let receipt;
  assert.throws(
    () => exercise(engine, scenario, expected),
    (error) => {
      if (!(error instanceof Divergence) || error.event !== site || error.actual !== actualSite)
        return false;
      receipt = {
        scenario,
        event: error.index,
        expected: site,
        actual: actualSite,
        difference: error.difference,
      };
      return true;
    },
  );
  return receipt;
}
