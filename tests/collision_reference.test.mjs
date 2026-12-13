// Synthetic tooling tests only: no engine bridge, material profile or MuJoCo import.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  captureExact,
  compareExact,
  decodeExact,
} from '../scripts/collision-reference/exact-state.mjs';
import { checkWorldReplay, drivePreview } from '../scripts/collision-reference/replay.mjs';
import {
  PROTOCOL,
  fixtures,
  ticksFor,
  statistics,
  evaluate,
} from '../scripts/collision-reference/protocol.mjs';
import { assembleReport, endDifference } from '../scripts/collision-reference/report.mjs';
import {
  ROOT,
  preparePacket,
  readPacket,
  holdRecord,
  hash,
} from '../scripts/collision-reference/packet.mjs';

function factory(defect = '') {
  return (input) => {
    let state = structuredClone(input),
      revision = 0;
    const previews = new Map();
    const world = {
      snapshot: () => structuredClone(state),
      revision: () => revision,
      prepare(edits = [], count = 1) {
        let status = 'running',
          work = 0,
          last = 0;
        const candidate = structuredClone(state),
          ticks = [];
        candidate.counter += edits.length;
        const progress = () => ({
          status,
          work,
          lastAdvanceWork: last,
          completedTicks: ticks.length,
        });
        const job = {
          progress,
          advance(budget) {
            last = 0;
            if (defect === 'stall') return progress();
            while (ticks.length < count && last < budget) {
              candidate.tick++;
              candidate.counter += 2;
              work++;
              last++;
              ticks.push({ tick: candidate.tick, work: 1 });
            }
            if (defect === 'isolation') state.counter++;
            if (ticks.length === count) status = 'ready';
            return progress();
          },
          cancel() {
            status = 'cancelled';
            if (defect === 'cleanup') throw Error('cleanup broke');
            return true;
          },
          result() {
            if (status !== 'ready') throw Error('not ready');
            return structuredClone({ snapshot: candidate, edits: { count: edits.length }, ticks });
          },
        };
        previews.set(job, revision);
        return job;
      },
      commit(job) {
        if (previews.get(job) !== revision) throw Error('stale/foreign');
        const result = job.result();
        state = structuredClone(result.snapshot);
        if (defect === 'commit') state.counter++;
        previews.delete(job);
        job.cancel();
        revision++;
        return { revision, result };
      },
      restore(save) {
        state = structuredClone(save);
        revision++;
        if (defect === 'restore') state.counter++;
      },
    };
    return world;
  };
}

test('full synthetic preview/commit, both restarts and all work budgets agree', () => {
  const initial = { tick: 0, counter: 0, store: '9007199254740993', spin: [0, 1, 0] };
  const results = PROTOCOL.budgets.map((budget) => checkWorldReplay(factory(), initial, budget));
  for (const result of results) assert.ok(compareExact(results[0], result).equal);
  assert.equal(results[0].continuation.result.snapshot.tick, 3);
  assert.equal(initial.tick, 0);
});

for (const defect of ['stall', 'isolation', 'commit', 'restore', 'cleanup'])
  test(`negative control detects ${defect}`, () => {
    assert.throws(() => checkWorldReplay(factory(defect), { tick: 0, counter: 0 }, 7));
  });

test('Float64 bits, signed zero, key order and large integer strings survive only lossless encoding', () => {
  const source = { minus: -0, precise: 1 + Number.EPSILON, large: '9007199254740993' };
  const capture = captureExact(source);
  assert.ok(compareExact(decodeExact(capture.encoding, capture.sha256), source).equal);
  assert.equal(compareExact(source, { ...source, minus: 0 }).equal, false);
  assert.equal(compareExact(source, { ...source, precise: 1 }).equal, false);
  assert.equal(compareExact({ a: 1, b: 2 }, { b: 2, a: 1 }).equal, false);
  assert.throws(() => decodeExact(capture.encoding, 'bad'));
  assert.throws(
    () => checkWorldReplay(factory(), { tick: 0, counter: 0, minus: -0 }, 7),
    /JSON restore/,
  );
});

test('hostile portable data is rejected without reading accessors', () => {
  let invoked = false;
  const value = Object.defineProperty({}, 'danger', {
    enumerable: true,
    get() {
      invoked = true;
      return 1;
    },
  });
  assert.throws(() => captureExact(value));
  assert.equal(invoked, false);
  for (const invalid of [new Proxy({}, {}), [, 1], { n: Infinity }, { n: NaN }])
    assert.throws(() => captureExact(invalid));
});

test('failed or wrong-horizon jobs cannot appear ready', () => {
  assert.throws(() => drivePreview({ progress: () => ({ status: 'failed' }) }, 7, 2));
  assert.throws(() =>
    drivePreview({ progress: () => ({ status: 'ready', completedTicks: 1 }) }, 7, 2),
  );
});

test('equal-duration refinements remain bounded and cannot widen the horizon', () => {
  for (const dt of PROTOCOL.timesteps) assert.equal(ticksFor(dt) * dt, PROTOCOL.duration);
  assert.throws(() => ticksFor(1));
  assert.equal(PROTOCOL.acceptance.r1, false);
  assert.equal(PROTOCOL.acceptance.performance, false);
});

test('incomplete, zero and nonfinite timings reject rather than drop samples', () => {
  const samples = [1, 2, 3, 4, 5, 6, 7];
  assert.equal(statistics(samples).p95Ms, 7);
  for (const bad of [samples.slice(1), [0, ...samples.slice(1)], [NaN, ...samples.slice(1)]])
    assert.throws(() => statistics(bad));
});

function frame(scene, time, offset = 0, contacts = 0) {
  return {
    time,
    contacts,
    bodies: scene.bodies.map((b) => ({
      ...b,
      center: b.center.map((v, i) => v + b.velocity[i] * time + (i === 0 ? offset : 0)),
    })),
  };
}
test('physical diagnostics reject tunneling, false contact and no-op motion', () => {
  const all = fixtures(),
    drift = all.find((f) => f.id === 'free-drift');
  assert.equal(evaluate(drift, [frame(drift, PROTOCOL.duration)]).passed, true);
  const stopped = frame(drift, 0);
  stopped.time = PROTOCOL.duration;
  assert.equal(evaluate(drift, [stopped]).passed, false);
  const thin = all.find((f) => f.id === 'thin-wall');
  assert.equal(evaluate(thin, [frame(thin, PROTOCOL.duration)]).passed, false);
  const grazing = all.find((f) => f.id === 'grazing-clearance');
  assert.equal(evaluate(grazing, [frame(grazing, PROTOCOL.duration, 0.01, 1)]).passed, false);
  assert.equal(evaluate(grazing, [frame(grazing, PROTOCOL.duration, 0, 1)]).passed, false);
});

test('comparison separates missing/failed rows and never asserts cross-engine exactness', () => {
  const packet = { fixtures: fixtures() };
  const report = assembleReport(packet, [], [], { status: 'completed' });
  assert.equal(report.status, 'incomplete');
  assert.equal(report.missing.length, packet.fixtures.length * PROTOCOL.timesteps.length * 3);
  assert.equal(report.acceptance.runtime, false);
  const scene = packet.fixtures[0],
    a = { trajectory: [frame(scene, PROTOCOL.duration)] };
  const b = { trajectory: [frame(scene, PROTOCOL.duration, 0.1)] };
  assert.ok(Math.abs(endDifference(a, b)[0].positionL2 - 0.1) < 1e-14);
  b.trajectory[0].time = 1;
  assert.throws(() => endDifference(a, b));
});

test('complete synthetic comparison keeps diagnostics separate and rejects truncated rows', () => {
  const packet = { fixtures: fixtures() },
    rows = [];
  for (const scene of packet.fixtures)
    for (const dt of PROTOCOL.timesteps)
      for (const backend of ['state-space-rigid', 'mujoco-discrete', 'mujoco-speculative']) {
        rows.push({
          status: 'completed',
          scene: scene.id,
          dt,
          backend,
          duration: PROTOCOL.duration,
          ticks: ticksFor(dt),
          samplesMs: [1, 2, 3, 4, 5, 6, 7],
          trajectory: Array.from({ length: ticksFor(dt) }, (_, i) => ({
            ...frame(scene, (i + 1) * dt),
            mechanicalEnergy: 0,
          })),
        });
      }
  const report = assembleReport(packet, rows, [], { status: 'completed' });
  assert.equal(report.status, 'diagnostic-complete');
  assert.equal(report.comparisons.length, 21);
  assert.equal(report.refinement.length, 42);
  assert.ok(report.rows.some((row) => row.diagnostic.passed === false));
  assert.equal(report.acceptance.performance, false);
  assert.throws(
    () => assembleReport(packet, [...rows, rows[0]], [], { status: 'completed' }),
    /Duplicate/,
  );
  const partial = structuredClone(rows);
  partial[0].trajectory.pop();
  assert.throws(() => assembleReport(packet, partial, [], { status: 'completed' }), /Incomplete/);
  const staleTiming = structuredClone(rows);
  staleTiming[0].samplesMs[0] = -1;
  assert.throws(() => assembleReport(packet, staleTiming, [], { status: 'completed' }), /timing/);
});

test('static packet binds the actual source graph, refuses overwrite and detects tampering', async () => {
  mkdirSync(join(ROOT, 'dist/verification'), { recursive: true });
  const parent = mkdtempSync(join(ROOT, 'dist/verification/collision-static-check-'));
  const path = join(parent, 'packet'),
    before = holdRecord();
  const prepared = await preparePacket(path);
  assert.ok(prepared.files.some((r) => r.path === 'engine/experimental/multiphysics/rigid.ts'));
  assert.ok(prepared.files.some((r) => r.path === 'engine/experimental/multiphysics/world.ts'));
  assert.equal(prepared.state, 'prepared-unexecuted');
  assert.equal(readPacket(path).packet.bundleSha256, prepared.bundleSha256);
  await assert.rejects(() => preparePacket(path), /exist/i);
  const packetPath = join(path, 'packet.json'),
    original = readFileSync(packetPath);
  writeFileSync(packetPath, '{}');
  assert.throws(() => readPacket(path), /digest/);
  writeFileSync(packetPath, original);
  const bundlePath = join(path, 'engine.mjs'),
    bundle = readFileSync(bundlePath);
  writeFileSync(bundlePath, 'throw Error("should never be evaluated");');
  assert.throws(() => readPacket(path), /Bundle drift/);
  writeFileSync(bundlePath, bundle);
  // Even a re-sealed metadata change cannot widen the fixed horizon or omit a harness source.
  const reseal = (packet) => {
    writeFileSync(packetPath, JSON.stringify(packet));
    writeFileSync(join(path, 'packet.sha256'), hash(readFileSync(packetPath)));
  };
  const changed = JSON.parse(original);
  changed.protocol.maxTicks++;
  reseal(changed);
  assert.throws(() => readPacket(path), /protocol/);
  const omitted = JSON.parse(original);
  omitted.files = omitted.files.filter((r) => !r.path.endsWith('/replay.mjs'));
  reseal(omitted);
  assert.throws(() => readPacket(path), /Missing source/);
  writeFileSync(packetPath, original);
  writeFileSync(join(path, 'packet.sha256'), hash(original));
  readPacket(path);
  assert.deepEqual(holdRecord(), before);
});

test('active hard hold rejects execution before packet access or physics import', (context) => {
  const hold = holdRecord();
  if (!hold.present) return context.skip('No incident hold on this host');
  if (JSON.parse(readFileSync(hold.path, 'utf8')).blockRecovery !== true)
    return context.skip('This check targets the hard block only');
  const directory = mkdtempSync(join(ROOT, 'dist/verification/collision-held-check-'));
  const child = spawnSync(
    process.execPath,
    [
      'scripts/benchmark_collision_reference.mjs',
      'run',
      '--packet',
      directory,
      '--python',
      'nonexistent-python',
    ],
    { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 10000 },
  );
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /Runtime verification remains blocked/);
  assert.deepEqual(readdirSync(directory), []);
  assert.deepEqual(holdRecord(), hold);
});

test('collision collectors keep their own schemas and reject modified evidence', async () => {
  // Give the CLIs a self-contained copy of the hashed sources and synthetic
  // receipts. No real incident path, hold or runtime engine is needed.
  mkdirSync(join(ROOT, 'dist/verification'), { recursive: true });
  const root = mkdtempSync(join(ROOT, 'dist/verification/collision-reports-'));
  const directory = join(root, 'packet');
  const packet = await preparePacket(directory);
  for (const { path } of packet.files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(ROOT, path), join(root, path));
  }
  const put = (path, value) => {
    const bytes = JSON.stringify(value);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    return hash(bytes);
  };
  const originalFailureSha256 = put(
    join(
      root,
      'dist/verification/browser-containment/d40b35fb88374a749ef87c71add94948/supervisor-loss/report.json',
    ),
    {},
  );
  const digest = put(join(root, 'control.json'), { aggregate: { samples: 0 } });
  const benchmark = { directory, packetSha256: hash(readFileSync(join(directory, 'packet.json'))) };
  const timing = ['plain', 'clock-ab-1', 'clock-ba-1', 'clock-ab-2', 'clock-ba-2'].map(
    (s) => 'ss-stack-' + s,
  );
  const solver = ['profile-1', 'profile-2', 'profile-3', 'counts'].map(
    (s) => 'ss-stack-solver-' + s,
  );
  for (const [command, key, kind, measurements] of [
    ['timing', 'timing', 'stack-timing', timing],
    ['cache-timing', 'cacheTiming', 'stack-cache-timing', timing],
    ['offset-timing', 'offsetTiming', 'stack-offset-timing', timing],
    ['solver-profile', 'solver', 'stack-solver-profile', solver],
    ['cache-solver-profile', 'cacheSolver', 'stack-cache-solver-profile', solver],
    ['optimized', 'normalCache', 'normal-cache'],
    ['offset-cache', 'offsetCache', 'offset-cache'],
    ['optimized', 'optimization', 'owned-optimization'],
    ['offset-cache', 'optimization', 'owned-optimization'],
  ]) {
    const cache = [
      'normalCache',
      'offsetCache',
      'cacheTiming',
      'offsetTiming',
      'cacheSolver',
    ].includes(key);
    const dir = join(root, command + '-' + key);
    const config = { kind: 'rigid-' + kind + '-v1', bundleSha256: packet.bundleSha256 };
    for (const file of [
      'baseline',
      'baselinePacket',
      'originalBundle',
      'regressionBaseline',
      'priorProfile',
      'coverageBaseline',
      'baselineBundle',
      'regressionManifest',
      'sourceBaseline',
    ]) {
      config[file] = 'control.json';
      config[file + 'Sha256'] = digest;
    }
    const cases = [
      'startup-close',
      'stalled-cpu',
      'supervisor-loss',
      'ss-owned-regression',
      ...(cache ? ['ss-normal-cache-regression'] : []),
      'world-reference',
      ...(measurements ?? packet.fixtures.flatMap((s) => ['ss-' + s.id, 'mj-' + s.id])),
      ...(!measurements && cache ? ['ss-' + kind + '-counts'] : []),
    ];
    const review = {
      benchmark,
      originalFailureSha256,
      hold: { sha256: null },
      sources: {},
      cases,
      [key]: config,
    };
    const run = () =>
      spawnSync(
        process.execPath,
        [join(root, 'scripts/collision-reference/collect-' + command + '.mjs'), dir],
        { encoding: 'utf8', windowsHide: true, timeout: 10000 },
      );
    const path = join(dir, 'review.json');
    const reviewSha256 = put(path, review);
    // One valid regression amid missing stages must be retained, never promoted
    // into a complete report. The collector does not execute a benchmark.
    const stage = 'ss-owned-regression';
    put(join(dir, stage, 'report.json'), {
      reviewSha256,
      passed: true,
      namedJobAbsent: true,
      holdUnchanged: true,
      sourcesUnchanged: true,
      protectedWorktreeUnchanged: true,
      originalFailureUnchanged: true,
      cleanupActiveProcesses: 0,
      runtimeAcceptance: false,
      performanceAcceptance: false,
      gpuAcceptance: false,
      workerAcceptance: false,
      r1Acceptance: false,
    });
    put(join(dir, 'quiet-' + stage + '.json'), {
      passed: true,
      elapsedSeconds: 30,
      observationElapsedSeconds: 30,
      samples: Array(30).fill({ hostCpuPercent: 10, freeMemoryMiB: 8192, gpu: null }),
    });
    const regressionSha = put(join(dir, stage, 'result.json'), {
      status: 'completed',
      packetSha256: benchmark.packetSha256,
      acceptance: packet.protocol.acceptance,
      count: 71,
      regression: { count: 71 },
    });
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const file =
      measurements === timing
        ? 'timing-summary'
        : measurements === solver
          ? 'solver-profile-summary'
          : 'comparison';
    const summary = JSON.parse(readFileSync(join(dir, file + '.json')));
    assert.equal(summary.status, 'incomplete');
    if (measurements) {
      assert.equal(summary.schema, 'collision-' + kind + '-results-v1');
      assert.equal(summary.regression.sha256, regressionSha);
      assert.equal(summary.counts.passedStages, 1);
      assert.equal('contactRegression' in summary, cache);
      assert.equal('cohorts' in summary, key === 'offsetTiming');
      assert.equal('preCacheProfile' in summary, key === 'cacheSolver');
      assert.deepEqual(
        summary.stages.map((s) => s.case),
        cases,
      );
    } else {
      assert.equal(summary.schema, 'collision-comparison-report-v1');
      assert.equal(summary.optimization.regression.count, 71);
      assert.equal('offsetCache' in summary, key === 'offsetCache');
      assert.equal('normalCache' in summary, key === 'normalCache');
    }
    config.baselineSha256 = 'bad-digest';
    put(path, review);
    const invalid = run();
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, measurements ? /bad-digest/ : /Changed optimization provenance/);
  }
});

test('private runner entry points require a fixed invocation before any engine work', () => {
  for (const runner of [
    'optimized',
    'offset-cache',
    'solver-profile',
    'cache-solver-profile',
    'timing',
    'cache-timing',
    'offset-timing',
  ]) {
    const result = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts/collision-reference', runner + '-runner.mjs')],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Private fixed .* invocation required/);
  }
});
