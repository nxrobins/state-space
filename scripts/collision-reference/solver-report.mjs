/** Data-only collection of the fixed solver profiling recipes. Never imports the engine. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, json } from './packet.mjs';
import {
  artifact,
  read,
  openStackReview,
  collectStackStages,
  checkStackRow,
} from './stack-evidence.mjs';
import { analyzeSolverProfile, decodeSolverCoverage } from './solver-profile-data.mjs';
import { same } from './replay.mjs';

function cachedCoverage(functions, bundle, config) {
  const earlier = read(join(ROOT, config.coverageBaseline));
  const scripts = earlier.result.filter((s) => s.url.endsWith('/engine.mjs'));
  assert.equal(scripts.length, 1);
  const previous = decodeSolverCoverage(earlier, bundle, scripts[0].url);
  const count = (list, name) => {
    const found = list.filter(
      (f) => f.source === 'engine/experimental/multiphysics/rigid.ts' && f.function === name,
    );
    assert.equal(found.length, 1, name);
    return found[0].callCount;
  };
  assert.equal(count(functions, 'effective'), 8544);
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
    'effective',
  ])
    assert.equal(count(functions, name), count(previous, name), name + ' changed count');

  return {
    baseline: artifact(join(ROOT, config.coverageBaseline)),
    selectedCountsMatchCachedBaseline: true,
  };
}

function sumCounts(items) {
  const out = {
    samples: 0,
    kernelSamples: 0,
    solverSamples: 0,
    buckets: {},
    inclusive: {},
    solverBreakdown: {},
  };
  for (const item of items) {
    for (const key of ['samples', 'kernelSamples', 'solverSamples']) out[key] += item[key];
    for (const key of ['buckets', 'inclusive', 'solverBreakdown'])
      for (const [name, n] of Object.entries(item[key])) out[key][name] = (out[key][name] ?? 0) + n;
  }
  return out;
}

export function collectSolverProfile(recipe) {
  const cached = recipe.key === 'cacheSolver';
  const context = openStackReview({
    ...recipe,
    files: [
      'baseline',
      'baselinePacket',
      'regressionBaseline',
      ...(cached ? ['originalBundle', 'priorProfile', 'coverageBaseline'] : []),
    ],
  });
  const { directory, review, config, packet, reviewArtifact } = context;
  const bundlePath = join(review.benchmark.directory, 'engine.mjs'),
    bundle = readFileSync(bundlePath, 'utf8');
  const rows = [];
  let coverage = null;
  const measurements = [
    'ss-stack-solver-profile-1',
    'ss-stack-solver-profile-2',
    'ss-stack-solver-profile-3',
    'ss-stack-solver-counts',
  ];
  const { complete, evidence } = collectStackStages(
    context,
    'solver',
    cached,
    measurements,
    ({ name, stage, result }) => {
      const counts = name === 'ss-stack-solver-counts',
        dts = counts ? [config.coverageDt] : packet.protocol.timesteps;
      same(
        result.rows.map((r) => r.dt),
        dts,
        'fixed row order',
      );
      for (const stored of result.rows) {
        const rowPath = join(stage, 'row-' + stored.dt + '.json'),
          row = read(rowPath);
        same(row, stored, 'stored solver row');

        checkStackRow(row, context.baseline);
        assert.equal(row.profiling.mode, counts ? 'precise-coverage' : 'sampling');
        assert.equal(
          row.profiling.artifact,
          (counts ? 'coverage-' : 'profile-') + row.dt + (counts ? '.json' : '.cpuprofile'),
        );
        const clocks = row.profiling.clocks,
          ticks = Math.round(0.048 / row.dt);
        for (const key of [
          'wallMs',
          'kernelWallMs',
          'threadUserMs',
          'threadSystemMs',
          'processUserMs',
          'processSystemMs',
        ])
          assert(Number.isFinite(clocks[key]) && clocks[key] >= 0);
        same(clocks.metrics.create.calls, 15 * ticks - 3, 'solver creates');
        same(clocks.metrics.completed, 15 * ticks - 4, 'solver completions');
        same(clocks.metrics.close.calls, 15 * ticks - 3, 'solver closes');
        const rawPath = join(stage, row.profiling.artifact),
          raw = read(rawPath);
        let analysis = null;
        if (counts) {
          const functions = decodeSolverCoverage(raw, bundle, pathToFileURL(bundlePath).href);
          const create = functions.filter(
            (f) =>
              f.source === 'engine/experimental/multiphysics/rigid.ts' &&
              f.function === 'createRigidStep3D',
          );
          assert.equal(create.length, 1);
          assert.equal(create[0].callCount, 15 * ticks - 3);

          coverage = {
            artifact: artifact(rawPath),
            functions,
            ...(cached ? cachedCoverage(functions, bundle, config) : {}),
            interpretation:
              'Exact instrumented execution counts for the full 2 ms replay/warmup/measurement workload. Precise coverage disables optimization; its timings are not performance evidence. Generator entry counts are not automatically solver/contact iteration counts.',
          };
        } else analysis = analyzeSolverProfile(raw, bundle);
        rows.push({
          case: name,
          dt: row.dt,
          mode: row.profiling.mode,
          row: artifact(rowPath),
          artifact: artifact(rawPath),
          exactSha256: row.exact.sha256,
          phaseWork: row.phaseWork,
          work: row.work,
          timing: row.timing,
          clocks,
          analysis,
        });
      }
    },
  );
  const { stages } = evidence;
  const sampled = rows.filter((r) => r.mode === 'sampling');
  const summary = {
    schema: recipe.schema,
    status: complete && sampled.length === 9 && coverage ? 'diagnostic-complete' : 'incomplete',
    review: reviewArtifact,
    benchmark: artifact(join(review.benchmark.directory, 'packet.json')),
    engineBundleSha256: packet.bundleSha256,
    historicalComparison: artifact(join(ROOT, config.baseline)),
    ...evidence,
    rows,
    coverage,
    ...(cached
      ? {
          preCacheProfile: {
            artifact: artifact(join(ROOT, config.priorProfile)),
            aggregate: read(join(ROOT, config.priorProfile)).aggregate,
            interpretation:
              'Historical sample shares are descriptive. Different profile sample counts and JIT/inlining prevent interpreting their difference as a measured speedup.',
          },
        }
      : {}),
    aggregate: {
      all: sumCounts(sampled.map((r) => r.analysis.all)),
      shortIntervals: sumCounts(sampled.map((r) => r.analysis.shortIntervals)),
    },
    byDt: packet.protocol.timesteps.map((dt) => ({
      dt,
      all: sumCounts(sampled.filter((r) => r.dt === dt).map((r) => r.analysis.all)),
      shortIntervals: sumCounts(
        sampled.filter((r) => r.dt === dt).map((r) => r.analysis.shortIntervals),
      ),
    })),
    counts: {
      passedStages: stages.filter((s) => s.passed).length,
      rows: rows.length,
      profiles: sampled.length,
      measuredSamples: rows.reduce((n, r) => n + r.timing.samplesMs.length, 0),
    },
    hold: review.hold,
    limits: review.limits,
    qualification: packet.protocol.acceptance,
    interpretation: [
      'Samples are counts, not CPU percentages or benchmark speedups; long elapsed gaps are never charged to the sampled function.',
      'Inclusive categories overlap. Source positions may refer to inlined helpers; unresolved solver samples remain explicit.',
      'Three fixed sampling jobs cover 16/8/2 ms; a separate fixed 2 ms coverage job measures calls with optimization disabled.',
      'No engine, TOI, replay, deterministic work or qualification change. No GPU/browser workload or inspector listener.',
    ],
  };
  json(join(directory, 'solver-profile-summary.json'), summary);
  console.log(
    JSON.stringify({
      status: summary.status,
      counts: summary.counts,
      aggregate: summary.aggregate,
      byDt: summary.byDt,
    }),
  );
}
