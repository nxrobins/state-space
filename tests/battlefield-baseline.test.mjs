import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyControl } from '../scripts/battlefield/frozen-forecasts.mjs';
import { baseline } from '../scripts/battlefield/baseline.mjs';
import { effect, verifyOrder } from '../scripts/battlefield/paired-forecasts.mjs';
import { advanceOnly, countCorners } from '../scripts/battlefield/rigid-probes.mjs';
import { pack } from '../scripts/battlefield/forecast-data.mjs';
import { restoreSession } from '../scripts/battlefield/restore-session.mjs';
import { measureRestores } from '../scripts/battlefield/restore-pass.mjs';

const orders = ['move-engineer', 'advance-together', 'reinforce-and-cross', 'cross', 'hold'];
const inputs = Array.from({ length: 53 }, (_, i) =>
  i < 48
    ? { state: { tick: 92 + 4 * (i % 24) }, command: [[], [], [], []] }
    : { state: { world: { tick: i < 50 ? 0 : 250 } }, command: orders[i - 48] },
);
const bytes = pack(inputs);
const pin = 'b'.repeat(64);
const plan = {
  trace: false,
  attempts: 20,
  pin,
  hosted: { inputsSHA256: createHash('sha256').update(bytes).digest('hex') },
};
function series() {
  return Array.from({ length: 60 }, (_, i) => {
    const offset = (i % 3) * 24,
      mode = ['continuous', 'checkpoint', 'mission'][i % 3];
    const samples = inputs.slice(offset, offset + 24).map(({ state }, index) => {
      const tick = (state.world ?? state).tick;
      return {
        tick,
        index,
        path: 'fresh',
        marker: tick + 4,
        exactTicks: 4,
        loadToReadyMs: 500,
        ticksAtReady: 0,
        firstTickAt: 1,
        receivedAt: 1,
        outcome: mode === 'mission' ? 'cancelled' : 'committed',
        predictionVisibleMs: i < 6 && offset === 48 && index === 2 ? 100 : 99,
        workerMs: 60,
        transportPreviewMs: 65,
        drawMs: 4,
        renderMs: 3,
        frameCompletionMs: 6,
      };
    });
    return {
      mode,
      attempt: Math.floor(i / 3) + 1,
      job: i.toString(16).padStart(32, '0'),
      pin,
      exactTicks: samples.length * 4,
      configuration: ['fixed'],
      samples,
    };
  });
}

test('paired CPU and visible measurements require the same verified control', () => {
  const url = new URL('../scripts/battlefield/paired-control.json', import.meta.url);
  const control = JSON.parse(readFileSync(url, 'utf8'));
  verifyControl(control);
  assert.throws(() => verifyControl({ ...control, tree: '0'.repeat(40) }), /control tree/);
  assert.throws(() => verifyControl({ ...control, sdkSHA256: '0'.repeat(64) }), /control SDK/);
});

test('paired timing rejects order effects, baseline noise and missing samples', () => {
  const original = Array.from({ length: 20 }, (_, i) => (i % 2 ? 95 : 105));
  const result = (delta) =>
    effect(
      original,
      original.map((t, i) => t - delta[i % 2]),
    ).verdict;
  assert.equal(result([6, 7]), 'faster');
  assert.equal(result([-6, -7]), 'slower');
  for (const delta of [
    [9, 5],
    [5, 9],
    [-7, 7],
    [0, 0],
  ])
    assert.equal(result(delta), 'unproven');
  assert.throws(() => effect(original, original.slice(1)));
});

test('each paired browser launch and CPU case must occupy its scheduled slot', () => {
  const builds = { original: { stages: series() }, candidate: { stages: series() } };
  const sequence = [];
  const rounds = Array.from({ length: 20 }, (_, i) => {
    const order = i % 2 === 0 ? ['original', 'candidate'] : ['candidate', 'original'];
    for (let j = 0; j < 3; j++)
      for (const label of order) {
        const stage = builds[label].stages[3 * i + j];
        stage.job = label + stage.job;
        sequence.push(stage.job);
      }
    return { order, attempt: i + 1, rows: inputs.map((_, index) => ({ index })) };
  });
  verifyOrder(rounds, builds, sequence);
  assert.throws(() => verifyOrder(rounds, builds, sequence.toReversed()));
  assert.throws(() => verifyOrder(rounds, builds, sequence.slice(1)));
  rounds[1].order.reverse();
  assert.throws(() => verifyOrder(rounds, builds, sequence));
  rounds[1].order.reverse();
  rounds[2].rows[0].index++;
  assert.throws(() => verifyOrder(rounds, builds, sequence));
});

test('reuse preserves every visit, both checks and the particle path', () => {
  const rows = [
    ['corners', false, false, 64, 16],
    ['fixed'],
    ['corners', false, true, 64, 0],
    ['rotating'],
    ['corners', true, false, 8, 8],
    ['fixed'],
  ];
  assert.equal(countCorners(rows, advanceOnly).boxes.calls, 16);
  for (const [i, key, value] of [
    [0, 3, 63],
    [0, 4, 17],
    [2, 4, 1],
    [4, 4, 7],
  ]) {
    const bad = structuredClone(rows);
    bad[i][key] = value;
    assert.throws(() => countCorners(bad, advanceOnly));
  }
});

test('sweep corners survive pair reversal and frame changes but expire on the next sweep', () => {
  const rows = [
    ['built', 'a'],
    ['corners', true, false, 8, 8],
    ['fixed', 'drop', 'a', 1, true, false],
    ['built', 'b'],
    ['corners', false, false, 64, 8],
    ['fixed', 'a', 'b', 1, false, false],
    ['corners', false, true, 64, 0],
    ['rotating', 'a', 'b', 1, false, false],
    ['corners', true, false, 8, 0],
    ['fixed', 'b', 'drop', 1, false, true],
    ['impact'],
    ['built', 'a'],
    ['corners', true, false, 8, 8],
    ['fixed', 'drop', 'a', 0.5, true, false],
    ['impact'],
  ];
  const result = countCorners(rows, 'candidate');
  assert.equal(result.sets, 3);
  assert.equal(result.boxes.calls + result.particles.calls, 24);
  for (const corrupt of [
    (r) => r.splice(10, 1),
    (r) => r.splice(11, 1),
    (r) => r.splice(8, 0, ['built', 'b']),
    (r) => (r[0][1] = 'drop'),
    (r) => (r[4][4] = 16),
    (r) => (r[6][4] = 8),
    (r) => (r[8][3] = 7),
    (r) => (r[12][4] = 0),
  ]) {
    const bad = structuredClone(rows);
    corrupt(bad);
    assert.throws(() => countCorners(bad, 'candidate'));
  }
});

test('all 1060 visible observations are scored independently including slow restored orders', () => {
  const r = baseline(plan, bytes, series());
  assert.equal(r.observations, 1060);
  assert.equal(r.exactTicks, 4240);
  assert.equal(r.cases.length, 53);
  assert.deepEqual(
    r.cases.filter((c) => !c.passed).map((c) => c.order),
    ['reinforce-and-cross'],
  );
  assert.equal(r.cases[50].under100, 18);
  assert.equal(r.cases[50].timings.loadToReadyMs.p50, 500);
  assert.equal(r.cases[50].p95, 100);
});

test('missing, repeated, mixed, precomputed and partial evidence cannot qualify', () => {
  for (const corrupt of [
    (rows) => rows.pop(),
    (rows) => rows[1].samples.pop(),
    (rows) => (rows[1].job = rows[0].job),
    (rows) => (rows[2].attempt = 2),
    (rows) => (rows[3].pin = 'x'),
    (rows) => (rows[4].configuration = ['other']),
    (rows) => (rows[5].samples[3].outcome = 'committed'),
    (rows) => rows[5].samples.reverse(),
    (rows) => (rows[1].samples[2].ticksAtReady = 1),
    (rows) => (rows[1].samples[0].firstTickAt = 0),
    (rows) => (rows[1].samples[0].path = 'prepared'),
    (rows) => rows[1].samples[0].marker++,
    (rows) => rows[2].samples[0].exactTicks--,
    (rows) => (rows[3].samples[2].drawMs = NaN),
  ]) {
    const rows = series();
    corrupt(rows);
    assert.throws(() => baseline(plan, bytes, rows));
  }
  assert.throws(() => baseline(plan, bytes + ' ', series()));
  assert.throws(() => baseline({ ...plan, trace: true }, bytes, series()));
});

test('immediate submit precedes the first display callback and invalid readiness closes the worker', async () => {
  await assert.rejects(restoreSession()({ kind: 'preview' }), /Unexpected/);
  await assert.rejects(restoreSession()({ kind: 'load', command: 'hold' }), /Premature/);
  for (const ticks of [0, 1]) {
    const events = [];
    const args = {
      mode: 'mission',
      inputs: orders.map((command) => ({
        command,
        state: { world: { tick: 0, parcels: [], bonds: [] } },
      })),
      expected: orders,
      counts: { frames: 2 },
      clock: () => 0,
      open: () => ({
        request: async ({ kind }) => {
          events.push(kind);
          return { tick: 0, ticks };
        },
        close: () => events.push('close'),
      }),
      boundary: async () => {
        events.push('frame');
        throw Error('stop');
      },
    };
    await assert.rejects(measureRestores(args), ticks ? /load boundary/ : /stop/);
    assert.deepEqual(events, ticks ? ['load', 'close'] : ['load', 'preview', 'frame', 'close']);
  }
});
