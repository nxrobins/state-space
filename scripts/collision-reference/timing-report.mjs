/** Data-only verification/summary of the fixed resting-stack timing investigations. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, hash, json } from './packet.mjs';
import {
  artifact,
  read,
  openStackReview,
  collectStackStages,
  checkStackRow,
} from './stack-evidence.mjs';
import { annotateTiming } from './timing-data.mjs';
import { same } from './replay.mjs';
import { verifyClockRecords } from './cache-timing-data.mjs';
import { summarizeTimingRows } from './offset-timing-data.mjs';

export function collectTiming(recipe) {
  const context = openStackReview({
    ...recipe,
    files: ['baseline', 'baselinePacket', 'originalBundle', 'regressionBaseline'],
  });
  const { directory, review, config, packet } = context;
  const cached = recipe.key !== 'timing',
    offset = recipe.key === 'offsetTiming';
  const rows = [],
    longSteps = [];
  const measurements = [
    'ss-stack-plain',
    'ss-stack-clock-ab-1',
    'ss-stack-clock-ba-1',
    'ss-stack-clock-ab-2',
    'ss-stack-clock-ba-2',
  ];
  const { complete, evidence } = collectStackStages(
    context,
    'timing',
    cached,
    measurements,
    ({ name, stage, resultPath, result }) => {
      if (cached)
        same(
          result.recipe,
          {
            clocks: name !== 'ss-stack-plain',
            reverse: name.startsWith('ss-stack-clock-ba-'),
          },
          'fixed clock recipe',
        );
      assert.equal(result.rows.length, 6);
      assert.equal(result.totalSteps, result.recipe.clocks ? 972 : 0);
      assert(result.gc.length <= config.maxGcEvents && !result.gcOverflow);
      assert(
        result.gc.every(
          (g) =>
            [g.startMs, g.endMs, g.durationMs, g.kind, g.flags].every(Number.isFinite) &&
            g.endMs >= g.startMs &&
            g.durationMs >= 0,
        ),
      );
      const keys = new Set();
      for (const item of result.rows) {
        const key = item.version + '/' + item.dt;
        assert(!keys.has(key));
        keys.add(key);
        assert(
          ['baseline', 'optimized'].includes(item.version) &&
            packet.protocol.timesteps.includes(item.dt),
        );
        const rowPath = join(stage, item.rowFile);
        assert.equal(hash(readFileSync(rowPath)), item.rowSha256);
        const row = read(rowPath);

        if (cached) {
          assert.equal(row.dt, item.dt);
          assert.equal(row.scene, 'resting-stack');
          assert.equal(row.backend, 'state-space-rigid');
          assert.equal(item.rowFile, item.version + '-row-' + item.dt + '.json');
        }
        checkStackRow(row, context.baseline);
        same(item.timing, row.timing, 'stored diagnostic samples');
        assert.equal(item.exactSha256, row.exact.sha256);
        if (result.recipe.clocks) {
          if (cached) verifyClockRecords(item.measurements.steps, result.gc);
          same(
            annotateTiming(item.measurements.steps, row, result.gc),
            item.measurements,
            'timing attribution',
          );
          for (const step of item.measurements.steps.filter((s) => s.wallMs >= 50))
            longSteps.push({
              case: name,
              version: item.version,
              dt: item.dt,
              ...step,
              epochStartMs: result.timeOriginMs + step.startMs,
              largeWallCpuGap:
                step.wallMinusThreadCpuMs >= 50 && step.threadCpuMs <= step.wallMs * 0.25,
            });
        }
        rows.push({
          case: name,
          version: item.version,
          dt: item.dt,
          order: item.order,
          instrumented: result.recipe.clocks,
          timing: item.timing,
          samples: item.measurements?.samples ?? null,
          result: artifact(resultPath),
          row: artifact(rowPath),
        });
      }
    },
  );
  const { stages } = evidence;
  const median = (values) => {
    const v = [...values].sort((a, b) => a - b);
    return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  };
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  const summary = {
    schema: recipe.schema,
    status: complete && rows.length === 30 ? 'diagnostic-complete' : 'incomplete',
    review: artifact(join(directory, 'review.json')),
    benchmark: artifact(join(review.benchmark.directory, 'packet.json')),
    engineBundleSha256: packet.bundleSha256,
    originalBundleSha256: config.originalBundleSha256,
    historicalComparison: artifact(join(ROOT, config.baseline)),
    ...evidence,
    rows,
    ...(offset ? { cohorts: summarizeTimingRows(rows) } : {}),
    longSteps,
    counts: {
      passedStages: stages.filter((s) => s.passed).length,
      rows: rows.length,
      measuredSamples: rows.reduce((n, r) => n + r.timing.samplesMs.length, 0),
      observedSteps: rows.reduce(
        (n, r) => n + (r.instrumented ? 15 * Math.round(0.048 / r.dt) - 3 : 0),
        0,
      ),
    },
    twoMillisecondCohorts: rows
      .filter((r) => r.dt === 0.002)
      .map((r) => ({
        case: r.case,
        version: r.version,
        instrumented: r.instrumented,
        medianWallMs: r.timing.medianMs,
        meanWallMs: mean(r.timing.samplesMs),
        maximumWallMs: Math.max(...r.timing.samplesMs),
        medianThreadCpuMs: r.samples ? median(r.samples.map((s) => s.threadCpuMs)) : null,
        medianProcessCpuMs: r.samples ? median(r.samples.map((s) => s.processCpuMs)) : null,
      })),
    measuredLongSteps: longSteps.filter((s) => s.phase === 'measured'),
    hold: review.hold,
    limits: review.limits,
    qualification: packet.protocol.acceptance,
    interpretation: [
      'Original ' +
        recipe.originalMs +
        ' ms sample has no per-sample CPU/GC clocks; its exact cause cannot be retrospectively assigned.',
      ...(offset
        ? [
            'The original 8 ms median regression is retained. New same-order and reverse-order cohorts test whether it repeats; short coarsely accounted CPU intervals do not establish precise engine CPU savings or regressions.',
          ]
        : []),
      'Instrumented clocks identify elapsed time versus accounted current-main-thread/process CPU. They do not identify a particular scheduler, quota event or wait reason.',
      'Per-step CPU deltas are coarsely accounted by the OS. Raw negative wall-minus-CPU differences remain; small intervals do not support precise CPU fractions.',
      'GC overlap is elapsed time, may include off-CPU delay, and cannot be treated as exclusive GC CPU cost.',
      ...(cached
        ? [
            'Thread CPU includes engine, wrapper and runtime work, including GC/JIT. CPU and GC elapsed intervals are overlapping measures and must not be added or subtracted as disjoint costs.',
          ]
        : []),
      'One plain cohort and four fixed alternating-order instrumented cohorts; no forced GC, inspector, priority/affinity/quota change or sample replacement.',
      'Exact states and per-step deterministic work remain pinned. These diagnostics do not grant performance, runtime, Worker, GPU or R1 acceptance.',
    ],
  };
  json(join(directory, 'timing-summary.json'), summary);
  console.log(
    JSON.stringify({
      ...summary,
      rows: undefined,
      cohorts: undefined,
      longSteps: undefined,
      stages: undefined,
      measuredLongSteps: undefined,
    }),
  );
}
