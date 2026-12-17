// Hosted, untimed differential gate. Never load these bundles in a scored run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { runCrossing } from '../crossing_checkpoint.mjs';
import { frozen, frozenRows } from './frozen-forecasts.mjs';
import { countCorners, probeEngine } from './rigid-probes.mjs';
import { exercise, replay, requireDetection } from './rigid-comparison.mjs';

const original = '6e8814e1ae11cc2cabb00ec96e02c9e359b50ef2';
const schedules = [[1], [256], [1, 17, 256, 3, 64]];

function counts(events) {
  const result = {};
  for (const [name] of events) result[name] = (result[name] ?? 0) + 1;
  return result;
}

async function controls(reference, candidate, root, folder, summary) {
  const cases = {};
  for (const scenario of ['rod', 'fall', 'failure']) {
    const events = exercise(reference, scenario);
    exercise(candidate, scenario, events);
    cases[scenario] = events;
    summary.controls[scenario] = counts(events);
  }
  const { rod, fall, failure } = summary.controls;
  assert.ok(rod.rotating > 0 && rod.fixed >= rod.rotating && rod.accept > 0);
  assert.ok(fall.reject > 0 && fall.rollback === fall.reject && fall.accept > 0);
  assert.equal(failure.failure, 2);
  assert.deepEqual(
    cases.fall.find(([kind]) => kind === 'rollback')[1].gravityLinearImpulse,
    [0, 0, 0],
  );

  // Require the precise differing field, not just an exception in the same trial.
  for (const [fault, scenario, site, actual, path] of [
    ['stale', 'rod', 'fixed', 'fixed', '$.7'], // certified interval
    ['skip', 'rod', 'rotating', 'bound', '$'], // entire second check absent
    ['rollback', 'fall', 'rollback', 'rollback', '$.1.gravityLinearImpulse.1'],
  ]) {
    const mutant = await probeEngine(root, folder, fault, fault);
    const receipt = requireDetection(mutant, scenario, cases[scenario], site, actual);
    assert.equal(receipt.difference.path, path);
    assert.ok(Number.isSafeInteger(receipt.event) && receipt.event >= 0);
    summary.detected[fault] = receipt;
    console.log(
      'Detected',
      fault,
      'on',
      scenario,
      'at',
      site,
      receipt.event,
      receipt.difference.path,
    );
  }
}

function compare(reference, candidate, input, frames) {
  let canonical;
  const advances = [];
  for (const budgets of schedules) {
    const { events, yields } = replay(reference, input, frames, budgets, canonical);
    canonical ??= events;
    replay(candidate, input, frames, budgets, events, yields);
    advances.push(yields.length);
  }
  const totals = counts(canonical);
  assert.ok(totals.work > 0 && advances.every((n) => n > 0));
  assert.ok(totals.accept > 0 && totals.impact > 0);
  assert.equal(totals.bound, totals.fixed);
  assert.ok((totals.rotating ?? 0) <= totals.fixed);
  assert.equal(totals.rollback ?? 0, totals.reject ?? 0);
  return { totals, advances };
}

await runCrossing(
  'rigid-comparison',
  (header) => ({
    ...header,
    status: 'started',
    original,
    frozen,
    schedules,
    controls: {},
    detected: {},
    cases: [],
  }),
  async ({ folder, summary, save }) => {
    assert.equal(process.argv.length, 3, 'Expected one supervised forecast reference directory');
    const inputs = frozenRows('inputs'),
      expected = frozenRows('expected');
    const root = realpathSync(resolve('dist/rigid-reference'));
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    assert.equal(git('rev-parse', 'HEAD'), original);
    assert.equal(git('status', '--porcelain', '--', 'engine'), '', 'Dirty original engine');

    const reference = await probeEngine(root, folder, 'reference');
    const candidate = await probeEngine(process.cwd(), folder, 'candidate');
    const counted = await probeEngine(process.cwd(), folder, 'corners');
    assert.equal(counted.rigidSHA256, candidate.rigidSHA256);
    for (const [key, { rigidSHA256, bundleSHA256 }] of Object.entries({ reference, candidate }))
      summary[key] = { rigidSHA256, bundleSHA256 };

    await controls(reference, candidate, root, folder, summary);
    assert.equal(inputs[3].state.tick, 104);
    for (const budgets of schedules) {
      const { events, yields } = replay(reference, inputs[3], null, budgets);
      replay(candidate, inputs[3], null, budgets, events, yields);
      assert.equal(counts(events).cancel, 1);
      (summary.cancellations ??= []).push({
        budgets,
        advances: yields.length,
        totals: counts(events),
      });
    }
    console.log(
      'Verified cancellation at the first yield after entering sweep and both failure paths',
    );
    save();
    for (const [i, input] of inputs.entries()) {
      const mode = i < 24 ? 'continuous' : i < 48 ? 'checkpoint' : 'mission';
      const tick = mode === 'mission' ? input.state.world.tick : input.state.tick;
      const row = { mode, tick, ...(mode === 'mission' ? { order: input.command } : {}) };
      try {
        Object.assign(row, compare(reference, candidate, input, expected[i]));
        const { events } = replay(counted, input, expected[i], [256]);
        row.corners = countCorners(events, counted.rigidSHA256);
        assert.equal(row.corners.boxes.fixed + row.corners.particles.fixed, row.totals.fixed);
        assert.equal(
          row.corners.boxes.rotating + row.corners.particles.rotating,
          row.totals.rotating ?? 0,
        );
      } catch (error) {
        summary.failedCase = row;
        throw error;
      }
      summary.cases.push(row);
      console.log(
        'Exact rigid comparison',
        mode,
        tick,
        row.order ?? '',
        row.totals.work,
        'work units',
      );
    }
    const totals = { sets: 0, calls: 0, visits: 0 };
    for (const { corners } of summary.cases) {
      totals.sets += corners.sets;
      totals.calls += corners.boxes.calls + corners.particles.calls;
      totals.visits += corners.boxes.visits + corners.particles.visits;
    }
    // Frozen 53-decision pilot. Every corner pair still participates in both requested frames.
    assert.deepEqual(totals, { sets: 18140, calls: 145120, visits: 1968048 });
    summary.cornerTotals = totals;
    console.log('Sweep corner totals', totals);
    console.log(
      'Verified rigid comparisons',
      summary.cases.length,
      'decisions across',
      schedules.length,
      'schedules',
    );
  },
  { saveStart: true },
);
