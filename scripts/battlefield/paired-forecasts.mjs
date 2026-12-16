import assert from 'node:assert/strict';
import { baseline } from './baseline.mjs';
import { frozen, verifyControl } from './frozen-forecasts.mjs';

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}

// Positive savings mean the candidate took less time. Require both orders
// to beat a full median absolute deviation of the fresh baseline.
export function effect(original, candidate) {
  for (const times of [original, candidate]) {
    assert.equal(times.length, 20);
    assert.ok(times.every((t) => Number.isFinite(t) && t >= 0));
  }
  const center = median(original);
  const noise = median(original.map((t) => Math.abs(t - center)));
  const savings = original.map((t, i) => t - candidate[i]);
  const originalFirst = median(savings.filter((_, i) => i % 2 === 0));
  const candidateFirst = median(savings.filter((_, i) => i % 2 === 1));
  const verdict =
    Math.min(originalFirst, candidateFirst) > noise
      ? 'faster'
      : Math.max(originalFirst, candidateFirst) < -noise
        ? 'slower'
        : 'unproven';
  return { noise, originalFirst, candidateFirst, verdict };
}

export function verifyOrder(rounds, builds, sequence) {
  const labels = ['original', 'candidate'];
  assert.equal(rounds.length, 20);
  const jobs = [];
  for (const [i, round] of rounds.entries()) {
    const order = i % 2 === 0 ? labels : ['candidate', 'original'];
    assert.equal(round.attempt, i + 1);
    assert.deepEqual(round.order, order);
    assert.equal(round.rows.length, 53);
    for (const [j, row] of round.rows.entries()) assert.equal(row.index, j);
    for (let k = 0; k < 3; k++)
      for (const label of order) jobs.push(builds[label].stages[3 * i + k].job);
  }
  assert.equal(new Set(jobs).size, 120);
  assert.deepEqual(sequence, jobs);
}

export function paired(builds, sequence, cpu) {
  const labels = ['original', 'candidate'];
  assert.equal(cpu.status, 'complete');
  assert.deepEqual(cpu.frozen, frozen);
  verifyControl(builds.original.plan.hosted);
  assert.equal(cpu.revision, builds.candidate.plan.source.revision);
  assert.notEqual(cpu.original, cpu.candidate);
  const scores = {};
  for (const label of labels) {
    const { plan, bytes, stages } = builds[label];
    assert.equal(plan.source.tree, plan.hosted.tree, 'Capture differs from checkout');
    assert.equal(plan.hosted.sdkSHA256, cpu[label]);
    assert.equal(plan.hosted.inputsSHA256, frozen.inputs);
    assert.equal(plan.hosted.expectedSHA256, frozen.expected);
    scores[label] = baseline(plan, bytes, stages);
  }
  assert.deepEqual(
    builds.original.stages[0].configuration,
    builds.candidate.stages[0].configuration,
  );
  verifyOrder(cpu.rounds, builds, sequence);
  const cases = scores.original.cases.map((item, i) => {
    const metrics = {};
    for (const key of [
      'threadCpuMs',
      'elapsedMs',
      'workerMs',
      'transportPreviewMs',
      'predictionVisibleMs',
    ]) {
      const values = labels.map((label) =>
        cpu.rounds.map(({ rows }, round) =>
          key === 'threadCpuMs' || key === 'elapsedMs'
            ? rows[i][label][key]
            : builds[label].stages[round * 3 + Math.floor(i / 24)].samples[i % 24][key],
        ),
      );
      metrics[key] = effect(...values);
    }
    return { original: item, candidate: scores.candidate.cases[i], metrics };
  });
  return { original: cpu.original, candidate: cpu.candidate, cases };
}
