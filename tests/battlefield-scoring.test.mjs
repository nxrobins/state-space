import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { forecastTimings } from '../scripts/battlefield/choice-client.mjs';
import {
  forecastCase,
  scoreForecasts,
  scoreFreshCrossing,
} from '../scripts/battlefield/score-forecasts.mjs';
import { pack } from '../scripts/battlefield/slice.mjs';

const build = 'a'.repeat(64);
const decision = {
  mode: 'checkpoint',
  tick: 104,
  stateSHA256: 'b'.repeat(64),
  commandSHA256: 'c'.repeat(64),
};
const cases = [
  decision,
  { ...decision, mode: 'continuous' },
  { ...decision, stateSHA256: 'd'.repeat(64) },
  { ...decision, commandSHA256: 'e'.repeat(64) },
  { ...decision, tick: 112 },
];
const development = { phase: 'development', build, cases };

test('reference identities preserve command order, signed zero and same-tick mission saves', () => {
  const brake = { impulse: [-1, 0, -0] },
    lateral = { impulse: [0, 0, -0.001] };
  const checkpoint = (edits) => forecastCase('checkpoint', 104, { tick: 104 }, [edits, [], [], []]);
  const original = checkpoint([brake, lateral]);
  assert.notEqual(original.commandSHA256, checkpoint([lateral, brake]).commandSHA256);
  assert.notEqual(
    original.commandSHA256,
    checkpoint([{ impulse: [-1, 0, 0] }, lateral]).commandSHA256,
  );
  const loaded = (order) =>
    forecastCase('mission', 250, { world: { tick: 250 }, orders: [order] }, 'hold');
  assert.notEqual(loaded('move-engineer').stateSHA256, loaded('advance-together').stateSHA256);
});

function series(attempts = 20) {
  return cases.flatMap((item) =>
    Array.from({ length: attempts }, (_, i) => ({
      ...item,
      build,
      attempt: i + 1,
      exact: true,
      path: 'fresh',
      predictionVisibleMs: 99.999,
    })),
  );
}

for (const [phase, attempts, quota] of [
  ['development', 20, 19],
  ['acceptance', 100, 95],
]) {
  test(phase + ' scores strict visible latency independently for every decision', () => {
    const plan = { phase, build, cases };
    const rows = series(attempts);
    for (let i = quota; i < attempts; i++) rows[i].predictionVisibleMs = 100;
    const pass = scoreForecasts(plan, rows.toReversed());
    assert.equal(pass.passed, true);
    assert.equal(pass.required, quota);
    assert.equal(pass.cases[0].under100, quota);
    assert.equal(pass.cases[0].p95, 99.999);
    assert.equal(pass.cases[0].max, 100);
    rows[0].predictionVisibleMs = 100;
    // The old inclusive, pooled diagnostic still passes. The first decision fails.
    assert.equal(forecastTimings(rows, 'predictionVisibleMs').all.meets100, true);
    const fail = scoreForecasts(plan, rows);
    assert.equal(fail.passed, false);
    assert.equal(fail.cases[0].under100, quota - 1);
    assert.equal(fail.cases[0].p95, 100);
    assert.deepEqual(
      fail.cases.map((c) => c.passed),
      [false, true, true, true, true],
    );
  });
}

test('the roster and phase are fixed before observations arrive', () => {
  const rows = series();
  const score = (changes, data = rows) => scoreForecasts({ ...development, ...changes }, data);
  assert.throws(() => score({ cases: [] }), /series/);
  assert.throws(() => score({ cases: [decision, decision] }), /Duplicate/);
  assert.throws(() => score({ phase: 'partial' }), /series/);
  assert.throws(() => score({ phase: 'acceptance' }), /Incomplete/);
  assert.throws(() => score({}, rows.slice(1)), /Incomplete/);
  assert.throws(() => score({}, rows.slice(20)), /Incomplete/);
  assert.throws(() => score({ cases: [decision] }), /Unexpected/);
});

test('invalid evidence cannot use up an allowed timing miss', () => {
  const rows = series();
  const replace = (patch) =>
    scoreForecasts(development, [{ ...rows[0], ...patch }, ...rows.slice(1)]);
  for (const attempt of [0, 2, 1.5, 21, '1']) assert.throws(() => replace({ attempt }), /attempt/);
  for (const predictionVisibleMs of [NaN, Infinity, -1, null, '3', undefined])
    assert.throws(() => replace({ predictionVisibleMs, workerMs: 1 }), /latency/);
  for (const path of ['prepared', 'in-flight', undefined])
    assert.throws(() => replace({ path }), /fresh/);
  for (const exact of [false, 1, undefined]) assert.throws(() => replace({ exact }), /exact/);
  assert.throws(() => replace({ build: 'f'.repeat(64) }), /build/);
  assert.throws(() => replace({ stateSHA256: '' }), /case/);
  assert.throws(() => replace({ commandSHA256: build }), /Unexpected/);
});

function crossing() {
  const slices = Array.from({ length: 24 }, (_, i) => {
    const tick = 92 + 4 * i;
    const edits = [[{ impulse: [i, -0, 1] }], [], [], []];
    const results = Array.from({ length: 4 }, (_, j) => ({ snapshot: { tick: tick + j + 1 } }));
    return { tick, edits, results };
  });
  const packet = { schema: 'battlefield-crossing-1', initial: { tick: 92 }, slices };
  const packetSHA256 = createHash('sha256').update(pack(packet)).digest('hex');
  const manifest = {
    revision: 'a'.repeat(40),
    files: {
      'app.js': build,
      'choice-worker.js': build,
      'index.html': build,
      'choices.json': packetSHA256,
    },
  };
  const reports = Array.from({ length: 20 }, (_, i) => ({
    supervisorJob: 'job-' + i,
    stage: 'battlefield-fresh-visible',
    passed: true,
    sourceUnchanged: true,
    battlefieldManifest: structuredClone(manifest),
    result: {
      revision: manifest.revision,
      packetSHA256,
      passed: true,
      done: true,
      initialDifference: null,
      finalDifference: null,
      exactTicks: 96,
      passes: {
        live: {
          comparison: {
            exactHostedSlices: 24,
            exactPreviewCommits: 24,
            firstHostedDifference: null,
            firstCommitDifference: null,
          },
          frames: slices.flatMap(({ tick }) => [
            { tick, forecastTick: null },
            { tick, forecastTick: tick + 4, completed: tick * 100 },
          ]),
          queries: slices.map(({ tick }) => ({
            tick,
            path: 'fresh',
            workerMs: 1,
            transportPreviewMs: 2,
            predictionVisibleMs: tick === 104 ? 180 : 70,
          })),
        },
      },
    },
  }));
  return {
    packet,
    manifest,
    reports,
    score: () => scoreFreshCrossing('development', manifest, packet, reports),
  };
}

test('a slow brake fails despite fast replies and 23 fast decisions', () => {
  const { reports, score, packet } = crossing();
  const result = score();
  const start = packet.slices[2].results.at(-1).snapshot;
  const brake = forecastCase('continuous', 104, start, packet.slices[3].edits);
  for (const [name, value] of Object.entries(brake)) assert.equal(result.cases[3][name], value);
  assert.equal(result.passed, false);
  assert.equal(result.cases.length, 24);
  assert.deepEqual(
    result.cases.filter((c) => !c.passed).map((c) => c.tick),
    [104],
  );
  for (const report of reports) report.result.passes.live.queries[3].predictionVisibleMs = 99;
  assert.equal(score().passed, true);
});

test('only complete, distinct, exact live reports from the pinned bundle can be scored', () => {
  for (const corrupt of [
    (r) => (r.supervisorJob = 'job-1'),
    (r) => (r.stage = 'battlefield-prepared-visible'),
    (r) => (r.battlefieldManifest.files['app.js'] = 'd'.repeat(64)),
    (r) => (r.passed = false),
    (r) => (r.sourceUnchanged = false),
    (r) => (r.result.packetSHA256 = build),
    (r) => (r.result.initialDifference = { path: 'tick' }),
    (r) => (r.result.exactTicks = 95),
    (r) => (r.result.passes.live.comparison.exactPreviewCommits = 23),
    (r) => (r.result.passes.live.queries[0].tick = 96),
    (r) => (r.result.passes.live.queries[0].path = 'in-flight'),
    (r) => (r.result.passes.live.queries[0].predictionVisibleMs = 1),
    (r) => (r.result.passes.live.frames[1].forecastTick = 93),
    (r) => (r.result.passes.live.frames[1].completed = NaN),
    (r) => r.result.passes.live.frames.pop(),
  ]) {
    const { reports, score } = crossing();
    corrupt(reports[0]);
    assert.throws(score, /supervisor job|fresh|live/);
  }
  const { packet, score } = crossing();
  packet.slices[0].edits[0][0].impulse[1] = 0;
  assert.throws(score, /packet/);
});
