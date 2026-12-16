import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { baseline } from '../scripts/battlefield/baseline.mjs';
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
