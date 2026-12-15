/** CPU checks of the mission page's protocol, state and wiring against a four-tick stand-in
 * for the mission. No physics, Worker, browser or GPU runs here; the real mission and the
 * built Worker bundle are compared with the frozen fixture by
 * scripts/verify_crossing_mission_page.mjs. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MAX_SAVE_BYTES, createMissionClient, sceneOf } from './client.mjs';
import { createMissionHost, missionResponder } from './host.mjs';
import { briefing } from './mission.mjs';
import { LIKELY_FIRST, ORDER_TEXT, eventLines, menuText, verdictText } from './orders.mjs';
import { createFakeDocument, descendants, textOf } from './page-fixture.mjs';
import { startMissionPage } from './page.mjs';
import { JOINT_COLORS, createScenePainter, jointState } from './scene.mjs';

const TURN = 4;
const LAYOUT = { floats: 16, max: 2048, shape: { box: 0, sphere: 1 } };
const turnOf = () => new Promise((resolve) => setImmediate(resolve));
async function until(condition, what = 'the expected state') {
  for (let turn = 0; turn < 400; turn++) {
    if (condition()) return;
    await turnOf();
  }
  assert.fail(`Timed out waiting for ${what}.`);
}

const body = (id, x, halfExtents = [0.1, 0.1, 0.1]) => ({
  id,
  material: id.startsWith('water') ? 'water' : 'ceramic',
  center: [x, 1, 0],
  orientation: [0, 0, 0, 1],
  halfExtents,
});
const stubWorld = () => ({
  rules: 'multiphysics-world-2',
  tick: 0,
  parcels: [
    body('abutment', -1.5, [0.5, 0.125, 0.4]),
    body('deck', 0, [1, 0.125, 0.4]),
    body('far-bank', 2, [1, 0.01, 0.4]),
    body('floor', 0, [2.5, 0.5, 2.5]),
    body('water-00', 0, [0.2, 0.2, 0.2]),
    body('engineer', -1.9),
    body('unit', -1.4),
  ],
  anchors: ['abutment', 'far-bank', 'floor'],
  bonds: [{ a: 'abutment', b: 'deck', strength: 135, restLength: 1.5 }],
});
/** The mission's interface and the shape of its rules, with four-tick turns and no physics.
 * Every tick takes two advances, as a tick that outruns one work budget does. */
function createStubMission(save, log) {
  if (
    save !== undefined &&
    (save?.schema !== 'crossing-mission-1' || save.world?.tick !== save.orders?.length * TURN)
  )
    throw Error('Expected a crossing mission save at a committed turn boundary.');
  let world = save ? structuredClone(save.world) : stubWorld();
  const history = save ? [...save.orders] : [];
  const at = (state, id) => state.parcels.find((p) => p.id === id);
  const outcome = (state) => {
    const turnsUsed = state.tick / TURN,
      budget = { turnsUsed, turnsRemaining: briefing.turnLimit - turnsUsed };
    if (at(state, 'unit').center[0] >= 1.5) return { status: 'won', reason: 'far-bank', ...budget };
    if (!state.bonds.length) return { status: 'lost', reason: 'deck-fractured', ...budget };
    if (turnsUsed === briefing.turnLimit) return { status: 'lost', reason: 'deadline', ...budget };
    return { status: 'active', reason: null, ...budget };
  };
  let current = outcome(world);
  const plans = new Map();
  return {
    state: () => ({ ...current }),
    save: () => ({
      schema: 'crossing-mission-1',
      orders: [...history],
      world: structuredClone(world),
    }),
    prepare(order) {
      if (current.status !== 'active') throw Error('Mission is over.');
      if (!briefing.orders.includes(order)) throw Error('Unknown mission order.');
      const inReach = at(world, 'engineer').center[0] > -1.6,
        approaches = ['move-engineer', 'advance-together'].includes(order),
        crosses = !['move-engineer', 'hold'].includes(order);
      if (order === 'reinforce-and-cross' && !inReach)
        throw Error('Engineer must stand within reach of the deck joint.');
      if (approaches && inReach)
        throw Error('Engineer must start from rest outside joint reach on the near bank.');
      const fork = structuredClone(world),
        start = fork.tick;
      let phase = 'running',
        half = false,
        arrival = null,
        fracture = null,
        braked = null,
        inRange = null,
        engineerBraked = null;
      const plan = {
        status: () => phase,
        advance(budget) {
          assert.equal(budget, 256);
          if (phase !== 'running') throw Error('Crossing preview is not running.');
          if (log.fail === order && fork.tick - start === 2) {
            phase = 'failed';
            throw Error('Stub physics failed.');
          }
          half = !half;
          if (half) return null;
          const step = ++fork.tick - start;
          if (order === 'reinforce-and-cross' && step === 1) fork.bonds[0].strength = 500;
          if (approaches) {
            at(fork, 'engineer').center[0] += 0.1;
            if (step === 2) inRange = fork.tick;
            if (step === 3) engineerBraked = fork.tick;
          }
          if (crosses && step < TURN) {
            if (step === 2 && fork.bonds[0]?.strength < 500) {
              fork.bonds = [];
              fracture = fork.tick;
            }
            // On an intact deck the unit advances; on a broken one it falls.
            at(fork, 'unit').center[fork.bonds.length ? 0 : 1] += fork.bonds.length ? 1 : -0.3;
            if (step === 3 && fork.bonds.length) {
              arrival = fork.tick;
              braked = fork.tick + 1;
            }
          }
          if (step === TURN) phase = 'ready';
          return { edits: [], result: { snapshot: structuredClone(fork), ticks: [{ work: 10 }] } };
        },
        cancel() {
          if (phase !== 'running' && phase !== 'ready') return false;
          phase = 'cancelled';
          plans.delete(plan);
          log.cancelled.push(order);
          return true;
        },
        result() {
          if (phase !== 'ready') throw Error('Crossing preview is not ready.');
          return {
            order,
            mission: outcome(fork),
            turn: {
              order,
              arrival,
              fracture,
              braked,
              ...(approaches ? { inRange, engineerBraked } : {}),
              snapshot: structuredClone(fork),
            },
          };
        },
      };
      plans.set(plan, () => (phase = 'committed'));
      return plan;
    },
    commit(plan) {
      if (!plans.has(plan)) throw Error('Foreign or consumed mission preview.');
      const result = plan.result();
      plans.get(plan)();
      plans.delete(plan);
      world = result.turn.snapshot;
      history.push(result.order);
      current = { ...result.mission };
      return result;
    },
  };
}

/** A host over the stand-in mission whose slices run only when the check says so. */
function manualHost(options = {}) {
  const tasks = [],
    posted = [],
    log = { cancelled: [], fail: null };
  const host = createMissionHost({
    createMission: (save) => createStubMission(save, log),
    briefing,
    ranking: LIKELY_FIRST,
    turnTicks: TURN,
    opening: { joint: 135 },
    fluid: (parcel) => parcel.material === 'water',
    post: (message) => posted.push(message),
    schedule(task) {
      tasks.push(task);
      return () => void tasks.splice(tasks.indexOf(task), 1);
    },
    // With no time passing and no slice length, a slice is exactly one advance.
    now: () => 0,
    sliceMs: 0,
    ...options,
  });
  const slice = () => {
    const task = tasks.shift();
    task?.();
    return !!task;
  };
  return {
    host,
    tasks,
    posted,
    log,
    slice,
    slices(count) {
      for (let i = 0; i < count; i++) assert.ok(slice(), `slice ${i + 1} of ${count}`);
    },
    drain() {
      let count = 0;
      while (slice()) count++;
      return count;
    },
  };
}
/** Run slices as they are scheduled until `promise` settles, then return it. */
async function drive(tasks, promise) {
  let settled = false;
  const done = () => (settled = true);
  promise.then(done, done);
  for (let turn = 0; turn < 400 && !settled; turn++) {
    while (tasks.length) tasks.shift()();
    await turnOf();
  }
  return promise;
}
const forecastOf = (bench, generation, order, requestId) =>
  bench.host.handle({ kind: 'forecast', generation, order, requestId });

/** Something shaped like the page's module Worker, with the host running in this thread.
 * Messages are structured-cloned each way and delivered in a later turn, as a Worker's are.
 * `broken` is the reason no mission can be opened in it. */
function fakeWorker({ manual = false, broken = null } = {}) {
  const log = { cancelled: [], fail: null },
    tasks = [];
  let terminated = false;
  const worker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(message) {
      const copy = structuredClone(message);
      setImmediate(() => !terminated && respond(copy));
    },
    terminate() {
      terminated = true;
      host.close();
    },
  };
  const deliver = (message) => {
    const data = structuredClone(message);
    setImmediate(() => !terminated && worker.onmessage?.({ data }));
  };
  const host = createMissionHost({
    createMission(save) {
      if (broken) throw Error(broken);
      return createStubMission(save, log);
    },
    briefing,
    ranking: LIKELY_FIRST,
    turnTicks: TURN,
    opening: { joint: 135 },
    fluid: (parcel) => parcel.material === 'water',
    post: deliver,
    schedule(task) {
      if (manual) {
        tasks.push(task);
        return () => void tasks.splice(tasks.indexOf(task), 1);
      }
      const timer = setImmediate(task);
      return () => clearImmediate(timer);
    },
    now: () => 0,
    ...(manual ? { sliceMs: 0 } : {}),
  });
  const respond = missionResponder(host, deliver);
  return { worker, log, tasks, terminated: () => terminated };
}
function clientOver(options) {
  const fake = fakeWorker(options);
  const { worker } = fake;
  const client = createMissionClient({
    post: (message) => worker.postMessage(message),
    listen(receive, failed) {
      worker.onmessage = ({ data }) => receive(data);
      worker.onerror = failed;
      return () => (worker.onmessage = worker.onerror = null);
    },
    close: () => worker.terminate(),
  });
  return { client, ...fake };
}

test('the page describes exactly the orders the mission offers', () => {
  assert.deepEqual(Object.keys(ORDER_TEXT), [...briefing.orders]);
  assert.deepEqual([...LIKELY_FIRST].sort(), [...briefing.orders].sort());
});

test('an order card promises a background forecast only while those are on', () => {
  const likely = { order: 'move-engineer', legal: true, likely: true, ticks: 0, state: 'idle' };
  assert.equal(menuText(likely, TURN), 'Queued for a background forecast');
  assert.equal(menuText(likely, TURN, false), 'Forecast on request');
  assert.equal(menuText({ ...likely, likely: false }, TURN), 'Forecast on request');
  // What a forecast has already done is said either way.
  assert.equal(menuText({ ...likely, ticks: 4, state: 'ready' }, TURN, false), 'Forecast ready');
  assert.equal(
    menuText({ ...likely, ticks: 2, state: 'paused' }, TURN, false),
    'Stopped at tick 2 of 4; choose it to resume',
  );
});

test('a turn boundary lists every order with the rule that forbids it', () => {
  const bench = manualHost();
  const boundary = bench.host.handle({ kind: 'open' });
  assert.equal(boundary.generation, 1);
  assert.equal(boundary.turnTicks, TURN);
  assert.equal(boundary.prepare, true);
  assert.deepEqual(boundary.opening, { joint: 135 });
  assert.deepEqual(boundary.briefing, {
    objective: briefing.objective,
    turnLimit: 2,
    orders: [...briefing.orders],
  });
  assert.deepEqual(boundary.mission, {
    status: 'active',
    reason: null,
    turnsUsed: 0,
    turnsRemaining: 2,
  });
  assert.deepEqual(boundary.save, { schema: 'crossing-mission-1', orders: [], world: stubWorld() });
  assert.deepEqual(boundary.fluids, ['water-00']);
  assert.deepEqual(boundary.menu, [
    { order: 'move-engineer', legal: true, likely: true },
    { order: 'advance-together', legal: true, likely: true },
    {
      order: 'reinforce-and-cross',
      legal: false,
      reason: 'Engineer must stand within reach of the deck joint.',
    },
    { order: 'cross', legal: true, likely: false },
    { order: 'hold', legal: true, likely: false },
  ]);
  // Nothing in a boundary is tied to the Worker's memory.
  assert.deepEqual(structuredClone(boundary), boundary);
});

test('the likely orders are forecast in turn while the player decides', () => {
  const bench = manualHost();
  const { generation } = bench.host.handle({ kind: 'open' });
  assert.equal(bench.tasks.length, 1);
  // Two orders, four ticks each, two advances a tick.
  assert.equal(bench.drain(), 16);
  assert.deepEqual(
    bench.posted.map((p) => [p.order, p.ticks, p.state]),
    [1, 2, 3, 4].flatMap((ticks) =>
      ['move-engineer', 'advance-together'].map((order) => [
        order,
        ticks,
        ticks === TURN ? 'ready' : 'running',
      ]),
    ),
  );
  assert.ok(bench.posted.every((p) => p.event === 'progress' && p.generation === generation));
  assert.ok(bench.posted.every((p) => p.total === TURN && !('frame' in p)));

  const idle = manualHost();
  idle.host.handle({ kind: 'open', prepare: false });
  assert.equal(idle.tasks.length, 0);
  assert.deepEqual(idle.host.handle({ kind: 'prepare', generation: 1, prepare: true }), {
    prepare: true,
    standing: [],
  });
  assert.equal(idle.tasks.length, 1);
  assert.throws(
    () => idle.host.handle({ kind: 'prepare', generation: 1, prepare: 1 }),
    /Invalid preparation/,
  );
});

test('the preparation setting says where the part-done likely forecasts stand', async () => {
  const bench = manualHost();
  bench.host.handle({ kind: 'open' });
  // A tick of the approach. The rush has started and has no tick to show yet.
  bench.slices(3);
  assert.deepEqual(bench.host.handle({ kind: 'prepare', generation: 1, prepare: false }), {
    prepare: false,
    standing: [{ order: 'move-engineer', ticks: 1, state: 'paused' }],
  });
  // The slice that was already scheduled finds nothing to do, and none follows it.
  const posts = bench.posted.length;
  assert.equal(bench.drain(), 1);
  assert.equal(bench.posted.length, posts, 'a stopped forecast does no further work');
  // Switched back on, both go on from where they stopped.
  assert.deepEqual(bench.host.handle({ kind: 'prepare', generation: 1, prepare: true }), {
    prepare: true,
    standing: [{ order: 'move-engineer', ticks: 1, state: 'running' }],
  });
  assert.equal(bench.drain(), 13);
  assert.deepEqual(
    bench.posted.slice(-2).map((p) => [p.order, p.ticks, p.state]),
    [
      ['move-engineer', TURN, 'ready'],
      ['advance-together', TURN, 'ready'],
    ],
  );
  assert.deepEqual(bench.host.handle({ kind: 'prepare', generation: 1, prepare: false }), {
    prepare: false,
    standing: [],
  });

  // The setting moves neither the chosen order's forecast nor one the player stopped.
  const other = manualHost();
  other.host.handle({ kind: 'open' });
  other.slices(4);
  const chosen = forecastOf(other, 1, 'advance-together', 1);
  const approach = { order: 'move-engineer', ticks: 1 };
  assert.deepEqual(other.host.handle({ kind: 'prepare', generation: 1, prepare: false }), {
    prepare: false,
    standing: [{ ...approach, state: 'paused' }],
  });
  assert.deepEqual(other.host.handle({ kind: 'cancel', generation: 1, requestId: 1 }), {
    order: 'advance-together',
    ticks: 1,
    state: 'paused',
  });
  assert.equal((await chosen).status, 'cancelled');
  assert.deepEqual(other.host.handle({ kind: 'prepare', generation: 1, prepare: true }), {
    prepare: true,
    standing: [{ ...approach, state: 'running' }],
  });
  // Only the approach goes on in the background; the stopped rush waits to be chosen.
  assert.equal(other.drain(), 6);
  const last = other.posted.at(-1);
  assert.deepEqual([last.order, last.ticks, last.state], ['move-engineer', TURN, 'ready']);
  assert.ok(other.posted.every((p) => p.order !== 'advance-together' || p.ticks === 1));
});

test('a forecast is answered from what is prepared, in flight or computed on request', async () => {
  const prepared = manualHost();
  prepared.host.handle({ kind: 'open' });
  prepared.drain();
  const ready = await forecastOf(prepared, 1, 'move-engineer', 1);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.path, 'prepared');
  assert.equal(ready.requestId, 1);
  assert.equal(ready.order, 'move-engineer');
  assert.equal(ready.work, 40);
  assert.deepEqual(ready.verdict, {
    status: 'active',
    reason: null,
    turnsUsed: 1,
    turnsRemaining: 1,
  });
  assert.deepEqual(ready.events, {
    arrival: null,
    fracture: null,
    braked: null,
    inRange: 2,
    engineerBraked: 3,
  });
  assert.deepEqual(
    ready.frames.map((frame) => frame.tick),
    [1, 2, 3, 4],
  );
  assert.deepEqual(ready.frames[0], {
    tick: 1,
    intact: true,
    joint: 135,
    bodies: [
      { id: 'deck', center: [0, 1, 0], orientation: [0, 0, 0, 1] },
      { id: 'water-00', center: [0, 1, 0], orientation: [0, 0, 0, 1] },
      { id: 'engineer', center: [-1.9 + 0.1, 1, 0], orientation: [0, 0, 0, 1] },
      { id: 'unit', center: [-1.4, 1, 0], orientation: [0, 0, 0, 1] },
    ],
  });
  assert.equal(prepared.tasks.length, 0);

  const flying = manualHost();
  flying.host.handle({ kind: 'open' });
  flying.slices(3);
  const joined = forecastOf(flying, 1, 'move-engineer', 1);
  flying.posted.length = 0;
  // The chosen order now takes every slice, and its progress carries the frame to show.
  flying.slices(6);
  assert.equal(flying.tasks.length, 1, 'the other likely order resumes afterwards');
  assert.deepEqual(
    flying.posted.map((p) => [p.order, p.ticks, p.frame?.tick]),
    [2, 3, 4].map((ticks) => ['move-engineer', ticks, ticks]),
  );
  assert.equal((await joined).path, 'in-flight');

  const fresh = manualHost();
  fresh.host.handle({ kind: 'open', prepare: false });
  const asked = forecastOf(fresh, 1, 'hold', 1);
  assert.equal(fresh.drain(), 8);
  const reply = await asked;
  assert.equal(reply.path, 'fresh');
  assert.deepEqual(reply.events, {
    arrival: null,
    fracture: null,
    braked: null,
    inRange: null,
    engineerBraked: null,
  });
  assert.deepEqual(await forecastOf(fresh, 1, 'reinforce-and-cross', 2), {
    status: 'rejected',
    requestId: 2,
    order: 'reinforce-and-cross',
    reason: 'Engineer must stand within reach of the deck joint.',
  });
  assert.throws(() => forecastOf(fresh, 1, 'hold', 2), /Invalid mission forecast/);
  assert.throws(() => forecastOf(fresh, 1, 'retreat', 3), /Unknown mission order/);
  assert.throws(() => forecastOf(fresh, 2, 'hold', 3), /Stale mission request/);
  assert.throws(
    () => fresh.host.handle({ kind: 'dance', generation: 1 }),
    /Unknown mission request/,
  );
});

test('a cancelled forecast keeps its ticks and resumes when chosen again', async () => {
  const bench = manualHost();
  bench.host.handle({ kind: 'open', prepare: false });
  const first = forecastOf(bench, 1, 'cross', 1);
  bench.slices(3);
  assert.throws(
    () => bench.host.handle({ kind: 'cancel', generation: 1, requestId: 2 }),
    /Stale forecast selection/,
  );
  assert.deepEqual(bench.host.handle({ kind: 'cancel', generation: 1, requestId: 1 }), {
    order: 'cross',
    ticks: 1,
    state: 'paused',
  });
  assert.deepEqual(await first, { requestId: 1, order: 'cross', status: 'cancelled' });
  const posts = bench.posted.length;
  bench.drain();
  assert.equal(bench.posted.length, posts, 'a stopped forecast does no further work');
  assert.deepEqual(bench.host.handle({ kind: 'cancel', generation: 1, requestId: 1 }), {
    state: 'gone',
  });
  const second = forecastOf(bench, 1, 'cross', 2);
  assert.equal(bench.drain(), 5);
  const reply = await second;
  assert.equal(reply.path, 'in-flight');
  assert.deepEqual(
    reply.frames.map((frame) => [frame.tick, frame.intact, frame.joint]),
    [
      [1, true, 135],
      [2, false, null],
      [3, false, null],
      [4, false, null],
    ],
  );
  assert.deepEqual(reply.verdict, {
    status: 'lost',
    reason: 'deck-fractured',
    turnsUsed: 1,
    turnsRemaining: 1,
  });
  assert.equal(reply.events.fracture, 2);
  // Putting a ready forecast aside keeps it for the next time it is chosen.
  assert.deepEqual(bench.host.handle({ kind: 'cancel', generation: 1, requestId: 2 }), {
    order: 'cross',
    ticks: 4,
    state: 'ready',
  });
  assert.equal((await forecastOf(bench, 1, 'cross', 3)).path, 'prepared');

  // A likely order that the player stopped is not picked up again in the background.
  const likely = manualHost();
  likely.host.handle({ kind: 'open' });
  const stopped = forecastOf(likely, 1, 'move-engineer', 1);
  likely.slices(2);
  likely.host.handle({ kind: 'cancel', generation: 1, requestId: 1 });
  assert.equal((await stopped).status, 'cancelled');
  likely.posted.length = 0;
  likely.drain();
  assert.deepEqual([...new Set(likely.posted.map((p) => p.order))], ['advance-together']);
});

test('a newer choice supersedes the one before it', async () => {
  const bench = manualHost();
  bench.host.handle({ kind: 'open', prepare: false });
  const first = forecastOf(bench, 1, 'cross', 1);
  bench.slices(2);
  const second = forecastOf(bench, 1, 'hold', 2);
  assert.deepEqual(await first, {
    requestId: 1,
    order: 'cross',
    status: 'superseded',
    state: 'paused',
  });
  bench.drain();
  assert.equal((await second).status, 'ready');
  assert.deepEqual(
    bench.posted.filter((p) => p.order === 'cross').map((p) => p.ticks),
    [1],
    'the superseded forecast stops where it was',
  );

  // A likely order left behind goes on in the background while those are being prepared.
  const prepared = manualHost();
  prepared.host.handle({ kind: 'open' });
  const approach = forecastOf(prepared, 1, 'move-engineer', 1);
  prepared.slices(2);
  const crossing = forecastOf(prepared, 1, 'cross', 2);
  assert.deepEqual(await approach, {
    requestId: 1,
    order: 'move-engineer',
    status: 'superseded',
    state: 'running',
  });
  prepared.drain();
  assert.equal((await crossing).status, 'ready');
  assert.deepEqual(
    prepared.posted.filter((p) => p.state === 'ready').map((p) => p.order),
    ['cross', 'move-engineer', 'advance-together'],
    'the chosen order first, then the likely ones in the background',
  );
  // With preparation off it waits to be chosen again, as any other order does.
  const idle = manualHost();
  idle.host.handle({ kind: 'open', prepare: false });
  const waiting = forecastOf(idle, 1, 'move-engineer', 1);
  idle.slices(2);
  forecastOf(idle, 1, 'cross', 2);
  assert.equal((await waiting).state, 'paused');
});

test('commit publishes the chosen forecast and retires the rest', async () => {
  const bench = manualHost();
  bench.host.handle({ kind: 'open' });
  const asked = forecastOf(bench, 1, 'move-engineer', 1);
  bench.slices(2);
  assert.throws(
    () => bench.host.handle({ kind: 'commit', generation: 1, requestId: 1 }),
    /Forecast is not ready/,
  );
  bench.drain();
  const forecast = await asked;
  assert.throws(
    () => bench.host.handle({ kind: 'commit', generation: 1, requestId: 7 }),
    /Stale forecast selection/,
  );
  const { receipt, boundary } = bench.host.handle({ kind: 'commit', generation: 1, requestId: 1 });
  assert.deepEqual(receipt, {
    order: 'move-engineer',
    verdict: forecast.verdict,
    events: forecast.events,
    ticks: TURN,
    work: 40,
  });
  assert.equal(boundary.generation, 2);
  assert.deepEqual(boundary.mission, forecast.verdict);
  assert.deepEqual(boundary.save.orders, ['move-engineer']);
  assert.equal(boundary.save.world.tick, TURN);
  assert.deepEqual(
    boundary.menu.map((item) => [item.order, item.legal, item.likely ?? item.reason]),
    [
      [
        'move-engineer',
        false,
        'Engineer must start from rest outside joint reach on the near bank.',
      ],
      [
        'advance-together',
        false,
        'Engineer must start from rest outside joint reach on the near bank.',
      ],
      ['reinforce-and-cross', true, true],
      ['cross', true, true],
      ['hold', true, false],
    ],
  );
  // Every other forecast of the old boundary is released, and its requests are refused.
  assert.deepEqual(bench.log.cancelled.sort(), ['advance-together', 'cross', 'hold']);
  assert.throws(() => forecastOf(bench, 1, 'hold', 2), /Stale mission request/);
  assert.throws(
    () => bench.host.handle({ kind: 'commit', generation: 2, requestId: 1 }),
    /Stale forecast selection/,
  );

  // Request ids start again at each boundary; an ended mission offers nothing.
  const win = forecastOf(bench, 2, 'reinforce-and-cross', 1);
  bench.drain();
  assert.deepEqual((await win).events, {
    arrival: 7,
    fracture: null,
    braked: 8,
    inRange: null,
    engineerBraked: null,
  });
  const end = bench.host.handle({ kind: 'commit', generation: 2, requestId: 1 });
  assert.deepEqual(end.boundary.mission, {
    status: 'won',
    reason: 'far-bank',
    turnsUsed: 2,
    turnsRemaining: 0,
  });
  assert.deepEqual(end.boundary.menu, []);
  assert.equal(bench.tasks.length, 0);
  assert.throws(() => forecastOf(bench, 3, 'hold', 1), /Mission is over/);
});

test('a failed forecast is reported and starts again when chosen again', async () => {
  const bench = manualHost();
  bench.host.handle({ kind: 'open', prepare: false });
  bench.log.fail = 'cross';
  const first = forecastOf(bench, 1, 'cross', 1);
  bench.drain();
  assert.deepEqual(await first, {
    requestId: 1,
    order: 'cross',
    status: 'failed',
    reason: 'Stub physics failed.',
  });
  assert.deepEqual(
    bench.posted.map((p) => [p.ticks, p.state]),
    [
      [1, 'running'],
      [2, 'running'],
      [2, 'failed'],
    ],
  );
  bench.log.fail = null;
  const second = forecastOf(bench, 1, 'cross', 2);
  bench.drain();
  const reply = await second;
  assert.equal(reply.status, 'ready');
  assert.equal(reply.path, 'fresh');
  assert.equal(reply.frames.length, TURN);
});

test('a rejected save leaves the mission and its forecasts as they were', async () => {
  const bench = manualHost();
  const opened = bench.host.handle({ kind: 'open', prepare: false });
  const asked = forecastOf(bench, 1, 'hold', 1);
  bench.slices(2);
  for (const save of [
    { ...opened.save, schema: 'other' },
    { ...opened.save, orders: ['hold'] },
  ])
    assert.throws(() => bench.host.handle({ kind: 'open', save }), /committed turn boundary/);
  assert.throws(() => bench.host.handle({ kind: 'open', prepare: 'yes' }), /Invalid mission start/);
  bench.drain();
  assert.equal((await asked).status, 'ready');
  assert.deepEqual(bench.log.cancelled, []);
  const { boundary } = bench.host.handle({ kind: 'commit', generation: 1, requestId: 1 });
  // A save is plain JSON: it reopens at the same boundary with the same history.
  const reopened = bench.host.handle({
    kind: 'open',
    save: JSON.parse(JSON.stringify(boundary.save)),
  });
  assert.equal(reopened.generation, 3);
  assert.deepEqual(reopened.save, boundary.save);
  assert.deepEqual(reopened.mission, boundary.mission);
  bench.host.close();
  assert.throws(() => bench.host.handle({ kind: 'open' }), /closed/);
});

test('the responder answers each request under its own sequence', async () => {
  const bench = manualHost();
  const replies = [];
  const respond = missionResponder(bench.host, (reply) => replies.push(reply));
  await respond({ kind: 'open', sequence: 4, prepare: false });
  await respond({ kind: 'forecast', sequence: 5, generation: 9, order: 'hold', requestId: 1 });
  const waiting = respond({
    kind: 'forecast',
    sequence: 6,
    generation: 1,
    order: 'hold',
    requestId: 1,
  });
  await respond({ kind: 'cancel', sequence: 7, generation: 1, requestId: 1 });
  await waiting;
  assert.deepEqual(
    replies.map((reply) => [reply.sequence, reply.error ?? reply.value.status ?? 'value']),
    [
      [4, 'value'],
      [5, 'Stale mission request.'],
      [7, 'value'],
      [6, 'cancelled'],
    ],
  );
});

test('the client plays each order sequence to the mission verdict', async () => {
  const sequences = {
    victory: [['move-engineer', 'reinforce-and-cross'], 'won', 'far-bank'],
    earlyCollapse: [['advance-together'], 'lost', 'deck-fractured'],
    delayedCollapse: [['move-engineer', 'cross'], 'lost', 'deck-fractured'],
    deadline: [['move-engineer', 'hold'], 'lost', 'deadline'],
  };
  for (const [name, [orders, status, reason]] of Object.entries(sequences)) {
    const { client } = clientOver();
    const seen = [];
    client.subscribe((state) => seen.push(state.phase));
    assert.equal(client.state.phase, 'starting');
    await client.start();
    assert.equal(client.state.phase, 'choosing');
    assert.deepEqual(client.state.scene, sceneOf(stubWorld(), ['water-00']));
    for (const [index, order] of orders.entries()) {
      const reply = await client.choose(order);
      assert.equal(reply.status, 'ready', name);
      assert.equal(client.state.phase, 'ready');
      const { selected } = client.state;
      assert.equal(selected.order, order);
      assert.deepEqual(selected.forecast.frames, reply.frames);
      assert.deepEqual(selected.frame, reply.frames.at(-1));
      assert.equal(selected.ticks, TURN);
      const from = client.state.scene;
      const turn = await client.commit();
      assert.deepEqual(turn, {
        order,
        verdict: reply.verdict,
        events: reply.events,
        ticks: TURN,
        work: 40,
        frames: reply.frames,
        from,
      });
      assert.equal(client.state.turns[index], turn);
      assert.equal(client.state.tick, (index + 1) * TURN);
      assert.equal(client.state.selected, null);
    }
    assert.equal(client.state.phase, 'over', name);
    assert.deepEqual(client.state.orders, orders);
    assert.equal(client.state.mission.status, status);
    assert.equal(client.state.mission.reason, reason);
    assert.deepEqual(client.state.menu, []);
    await assert.rejects(client.choose('hold'), /not waiting for an order/);
    assert.ok(seen.includes('forecasting') && seen.includes('committing'));

    // The exported text alone reopens the ended mission, here in a new Worker.
    const saved = client.exportSave();
    const other = clientOver();
    await other.client.load(saved);
    assert.equal(other.client.state.phase, 'over');
    assert.deepEqual(other.client.state.mission, client.state.mission);
    assert.deepEqual(other.client.state.scene, client.state.scene);
    assert.deepEqual(
      other.client.state.turns,
      orders.map((order) => ({ order })),
    );
    assert.equal(other.client.exportSave(), saved);
    client.close();
    other.client.close();
  }
});

test('the client tracks progress, cancellation and competing choices', async () => {
  const { client, tasks } = clientOver({ manual: true });
  const run = async (count) => {
    for (let i = 0; i < count; i++) tasks.shift()();
    for (let i = 0; i < 4; i++) await turnOf();
  };
  await client.start({ prepare: false });
  assert.equal(client.state.prepare, false);
  assert.deepEqual(await client.choose('reinforce-and-cross'), {
    status: 'rejected',
    order: 'reinforce-and-cross',
    reason: 'Engineer must stand within reach of the deck joint.',
  });
  await assert.rejects(client.choose('retreat'), /Unknown mission order/);
  await assert.rejects(client.cancel(), /No forecast to cancel/);
  await assert.rejects(client.commit(), /No ready forecast/);

  const first = client.choose('cross');
  assert.equal(client.state.phase, 'forecasting');
  await until(() => tasks.length === 1, 'the forecast to be scheduled');
  await run(4);
  const item = (order) => client.state.menu.find((entry) => entry.order === order);
  assert.deepEqual(item('cross'), {
    order: 'cross',
    legal: true,
    likely: false,
    ticks: 2,
    state: 'running',
  });
  assert.equal(client.state.selected.ticks, 2);
  assert.equal(client.state.selected.frame.tick, 2);
  assert.equal(menuText(item('cross'), TURN), 'Forecasting: tick 2 of 4');

  const cancelled = await client.cancel();
  assert.deepEqual(cancelled, { order: 'cross', ticks: 2, state: 'paused' });
  assert.deepEqual(await first, { requestId: 1, order: 'cross', status: 'cancelled' });
  assert.equal(client.state.phase, 'choosing');
  assert.equal(client.state.selected, null);
  assert.equal(item('cross').state, 'paused');
  assert.equal(menuText(item('cross'), TURN), 'Stopped at tick 2 of 4; choose it to resume');

  // A second choice while the first still runs: the first reply says so and changes nothing.
  const resumed = client.choose('cross');
  const other = client.choose('hold');
  assert.equal((await resumed).status, 'superseded');
  assert.equal(client.state.selected.order, 'hold');
  assert.equal(item('cross').state, 'paused');
  const reply = await drive(tasks, other);
  assert.equal(reply.status, 'ready');
  assert.equal(reply.path, 'fresh');
  assert.equal(client.state.phase, 'ready');
  assert.equal(client.state.selected.path, 'fresh');
  assert.ok(Number.isFinite(client.state.selected.replyMs));
  assert.equal(item('hold').state, 'ready');

  assert.equal(await client.setPrepare(true), true);
  assert.equal(client.state.prepare, true);
  client.close();
  await assert.rejects(client.start(), /closed/);
});

test('a cancelled forecast stands where the Worker says it stopped', async () => {
  const { client, tasks } = clientOver({ manual: true });
  const cross = () => client.state.menu.find((entry) => entry.order === 'cross');
  const stopped = { order: 'cross', legal: true, likely: false, ticks: 2, state: 'paused' };
  await client.start({ prepare: false });
  const asked = client.choose('cross');
  await until(() => tasks.length === 1, 'the forecast to be scheduled');
  // Two ticks are computed and posted, but not yet delivered, when the player cancels.
  for (let i = 0; i < 4; i++) tasks.shift()();
  assert.equal(client.state.selected.ticks, 0);
  const stopping = client.cancel();
  // The choice is put down at once. The card waits for the Worker to say where it stopped.
  assert.equal(client.state.phase, 'choosing');
  assert.equal(client.state.selected, null);
  assert.deepEqual(cross(), { ...stopped, ticks: 0, state: 'running' });
  assert.deepEqual(await stopping, { order: 'cross', ticks: 2, state: 'paused' });
  // The answer follows that progress and comes before the forecast's own reply.
  assert.deepEqual(cross(), stopped);
  assert.equal((await asked).status, 'cancelled');
  for (let i = 0; i < 4; i++) await turnOf();
  assert.deepEqual(cross(), stopped);
  client.close();
});

test('the likely cards follow the Worker when preparation is switched off and on', async () => {
  const { client, tasks } = clientOver({ manual: true });
  const item = (order) => client.state.menu.find((entry) => entry.order === order);
  const label = (order) => menuText(item(order), TURN, client.state.prepare);
  await client.start();
  assert.equal(client.state.prepare, true);
  // A tick of the approach reaches the client. The rush has started and has no tick yet.
  for (let i = 0; i < 3; i++) tasks.shift()();
  for (let i = 0; i < 4; i++) await turnOf();
  assert.equal(label('move-engineer'), 'Forecasting: tick 1 of 4');
  assert.equal(label('advance-together'), 'Queued for a background forecast');

  assert.equal(await client.setPrepare(false), false);
  assert.deepEqual(item('move-engineer'), {
    order: 'move-engineer',
    legal: true,
    likely: true,
    ticks: 1,
    state: 'paused',
  });
  assert.equal(label('move-engineer'), 'Stopped at tick 1 of 4; choose it to resume');
  assert.equal(label('advance-together'), 'Forecast on request');

  assert.equal(await client.setPrepare(true), true);
  assert.equal(label('move-engineer'), 'Forecasting: tick 1 of 4');
  assert.equal(label('advance-together'), 'Queued for a background forecast');

  // An order chosen while the setting is on its way to the Worker keeps its own card.
  const switching = client.setPrepare(false);
  const asked = client.choose('move-engineer');
  assert.equal(await switching, false);
  assert.equal(client.state.selected.order, 'move-engineer');
  assert.equal(item('move-engineer').state, 'running');
  const reply = await drive(tasks, asked);
  assert.equal(reply.status, 'ready');
  assert.equal(reply.path, 'in-flight');
  assert.equal(item('move-engineer').state, 'ready');
  assert.equal(label('advance-together'), 'Forecast on request');
  client.close();
});

test('a likely order left for another choice goes on in the background', async () => {
  const { client, tasks } = clientOver({ manual: true });
  const item = (order) => client.state.menu.find((entry) => entry.order === order);
  const label = (order) => menuText(item(order), TURN, client.state.prepare);
  await client.start();
  const first = client.choose('move-engineer');
  // The Worker has the choice before any slice runs, so the first tick is the approach's.
  for (let i = 0; i < 4; i++) await turnOf();
  for (let i = 0; i < 2; i++) tasks.shift()();
  for (let i = 0; i < 4; i++) await turnOf();
  assert.equal(client.state.selected.ticks, 1);
  assert.equal(label('move-engineer'), 'Forecasting: tick 1 of 4');

  const second = client.choose('cross');
  assert.equal((await first).status, 'superseded');
  // Nothing has run since, and the card does not ask to be chosen again: it is being prepared.
  assert.equal(client.state.selected.order, 'cross');
  assert.deepEqual(item('move-engineer'), {
    order: 'move-engineer',
    legal: true,
    likely: true,
    ticks: 1,
    state: 'running',
  });
  assert.equal(label('move-engineer'), 'Forecasting: tick 1 of 4');
  assert.equal((await drive(tasks, second)).status, 'ready');
  await until(() => item('move-engineer').state === 'ready', 'the approach to finish by itself');
  assert.equal(label('move-engineer'), 'Forecast ready');
  client.close();
});

test('a late reply from an earlier boundary cannot clear a new choice', async () => {
  const { client, tasks } = clientOver({ manual: true });
  await client.start({ prepare: false });
  const saved = client.exportSave();
  const stale = client.choose('cross');
  await until(() => tasks.length === 1, 'the first forecast');
  // Loading resolves before the superseded reply of the old boundary is delivered.
  await client.load(saved);
  const next = client.choose('hold');
  assert.equal((await stale).status, 'superseded');
  assert.equal(client.state.selected?.order, 'hold');
  assert.equal(client.state.phase, 'forecasting');
  assert.equal((await drive(tasks, next)).status, 'ready');
  assert.equal(client.state.phase, 'ready');
  client.close();
});

test('a save that is too large, malformed or invalid leaves the mission untouched', async () => {
  const { client } = clientOver();
  await client.start({ prepare: false });
  await client.choose('move-engineer');
  await client.commit();
  const before = client.state;
  const saved = client.exportSave();
  await assert.rejects(client.load('x'.repeat(MAX_SAVE_BYTES + 1)), /too large/);
  await assert.rejects(client.load(7), /not text/);
  await assert.rejects(client.load('{'), /not valid JSON/);
  await assert.rejects(client.load('null'), /committed turn boundary/);
  await assert.rejects(
    client.load(JSON.stringify({ ...JSON.parse(saved), orders: [] })),
    /committed turn boundary/,
  );
  assert.equal(client.state.busy, false);
  assert.equal(client.state.phase, 'choosing');
  assert.equal(client.state.scene, before.scene);
  assert.equal(client.state.turns, before.turns);
  assert.equal(client.exportSave(), saved);
  assert.equal((await client.choose('hold')).status, 'ready');
  client.close();
});

test('a Worker failure ends the session and rejects what was waiting', async () => {
  const { client, worker } = clientOver({ manual: true });
  await client.start({ prepare: false });
  const waiting = client.choose('hold');
  worker.onerror(Error('Worker script failed.'));
  await assert.rejects(waiting, /Worker script failed/);
  assert.equal(client.state.phase, 'failed');
  assert.equal(client.state.error, 'Worker script failed.');
  await assert.rejects(client.start(), /busy/);
  client.close();
});

test('page text names verdicts and events from the mission data', () => {
  const state = (status, reason = null, turnsRemaining = 0) => ({ status, reason, turnsRemaining });
  assert.equal(
    verdictText(state('won', 'far-bank'), { arrival: 491 }),
    'Mission won: the heavy unit stands on the far bank from tick 491.',
  );
  assert.equal(
    verdictText(state('lost', 'deck-fractured'), { fracture: 95 }),
    'Mission lost: the deck fractured under the heavy unit on tick 95.',
  );
  assert.match(verdictText(state('lost', 'deck-fractured')), /deck has fractured/);
  assert.match(verdictText(state('lost', 'deadline')), /deadline/);
  assert.equal(verdictText(state('active', null, 1)), 'The mission continues with 1 turn left.');
  assert.equal(verdictText(state('active', null, 2)), 'The mission continues with 2 turns left.');
  assert.deepEqual(
    eventLines(
      { arrival: 7, fracture: null, braked: 8, inRange: null, engineerBraked: null },
      { joint: 135, frames: [{ tick: 5, joint: 500 }] },
    ),
    [
      'Tick 5: the engineer reinforces the joint to strength 500.',
      'Tick 7: the heavy unit reaches the far bank.',
      'Tick 8: the heavy unit brakes.',
    ],
  );
  assert.deepEqual(
    eventLines({ arrival: null, fracture: 2, braked: null, inRange: 2, engineerBraked: 3 }),
    [
      'Tick 2: the engineer is within reach of the joint.',
      'Tick 2: the deck fractures.',
      'Tick 3: the engineer brakes.',
    ],
  );
});

test('the painter lays frames over the committed scene in the view layout', () => {
  // The painter writes the multiphysics builder's instance layout; pin what it relies on.
  const builder = readFileSync(
    new URL('../multiphysics-builder/presentation.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    builder,
    /Per instance: center\.xyz \+ shape, quaternion, halfExtents\.xyz \+ pad, rgba\./,
  );
  assert.match(builder, /INSTANCE_FLOATS = 16;/);
  assert.match(builder, /SHAPE = \{ box: 0, sphere: 1 \} as const;/);

  const paint = createScenePainter(LAYOUT);
  const base = sceneOf(stubWorld(), ['water-00']);
  const still = paint(base, { openingJoint: 135 });
  const instance = (scene, index) => [...scene.instances.subarray(index * 16, index * 16 + 16)];
  const float = (values) => [...new Float32Array(values)];
  assert.equal(still.count, 8, 'seven bodies and the joint plate');
  assert.equal(still.instances.length, 8 * 16);
  assert.deepEqual(
    instance(still, 6).slice(0, 11),
    float([-1.4, 1, 0, 0, 0, 0, 0, 1, 0.1, 0.1, 0.1]),
  );
  assert.deepEqual(instance(still, 4).slice(0, 4), float([0, 1, 0, 1]), 'water is a sphere');
  assert.equal(instance(still, 4)[8], float([0.2])[0]);
  assert.deepEqual(instance(still, 7).slice(12, 15), float(JOINT_COLORS.intact));
  // The floor is drawn but does not set the camera's bounds.
  assert.ok(still.bounds.radius < 3.5);

  const frame = {
    tick: 2,
    intact: false,
    joint: null,
    bodies: [{ id: 'unit', center: [0.6, 0.4, 0], orientation: [0, 0, 0.6, 0.8] }],
  };
  const moved = paint(base, { frame, trail: [frame], openingJoint: 135 });
  assert.deepEqual(instance(moved, 6).slice(0, 8), float([0.6, 0.4, 0, 0, 0, 0, 0.6, 0.8]));
  assert.deepEqual(instance(moved, 7).slice(12, 15), float(JOINT_COLORS.broken));
  assert.equal(moved.count, 9, 'the fracture is marked where the unit stood');
  assert.deepEqual(moved.bounds, still.bounds, 'the camera holds still while a turn plays');
  assert.notEqual(moved.identity, still.identity);

  const trail = Array.from({ length: 10 }, (_, index) => ({
    tick: index + 1,
    intact: true,
    joint: 500,
    bodies: [
      { id: 'unit', center: [index, 1, 0], orientation: [0, 0, 0, 1] },
      { id: 'engineer', center: [-1.5, 1, 0], orientation: [0, 0, 0, 1] },
    ],
  }));
  const reinforced = paint(base, { frame: trail.at(-1), trail, openingJoint: 135 });
  assert.equal(reinforced.count, 8 + 4, 'a dot per body every fifth tick');
  assert.deepEqual(instance(reinforced, 7).slice(12, 15), float(JOINT_COLORS.reinforced));
  assert.equal(jointState(135, 135), 'intact');
  assert.equal(jointState(500, 135), 'reinforced');
  assert.equal(jointState(500), 'intact');
  assert.equal(jointState(null, 135), 'broken');
  assert.throws(
    () => createScenePainter({ ...LAYOUT, max: 3 })(base),
    /exceeds its instance bound/,
  );
});

/** Count the times `node`'s text is set from here on, whatever the words. */
function countWrites(node) {
  let content = node.textContent,
    count = 0;
  Object.defineProperty(node, 'textContent', {
    get: () => content,
    set(value) {
      content = value;
      count++;
    },
  });
  return () => count;
}

/** The page over the real markup, a stand-in Worker and a view that records what it is shown.
 * With `manual`, the Worker's slices run only when the check takes them from `workers[0].tasks`.
 * `broken` is the reason the Worker can open no mission. `view` is false where no view can
 * open, or a function that is handed `makeView` and returns the promise the page waits on. */
function openPage({ hold = null, view = true, manual = false, broken = null } = {}) {
  const document = createFakeDocument(
    readFileSync(new URL('./index.html', import.meta.url), 'utf8'),
  );
  const frames = [],
    presented = [],
    downloads = [],
    workers = [],
    views = [];
  const clock = { ms: 0 };
  const makeView = () => {
    const opened = {
      closed: false,
      present: (scene, camera) => presented.push({ scene, camera }),
      close: async () => void (opened.closed = true),
    };
    views.push(opened);
    return opened;
  };
  const app = startMissionPage({
    document,
    async checkHold() {
      if (hold) throw Error(hold);
    },
    createWorker() {
      const fake = fakeWorker({ manual, broken });
      workers.push(fake);
      return fake.worker;
    },
    async openView(canvas, options) {
      assert.equal(canvas, document.getElementById('world'));
      assert.equal(typeof options.onError, 'function');
      if (typeof view === 'function') return view(makeView);
      if (!view) throw Error('This browser has no WebGPU.');
      return makeView();
    },
    layout: LAYOUT,
    orbitCamera: (yaw, pitch, zoom, bounds) => ({ yaw, pitch, zoom, bounds }),
    requestFrame: (callback) => frames.push(callback),
    cancelFrame() {},
    download: (name, text) => downloads.push({ name, text }),
    now: () => clock.ms,
  });
  const at = (id) => document.getElementById(id);
  const draw = () => {
    for (const callback of frames.splice(0)) callback();
  };
  return {
    app,
    at,
    clock,
    draw,
    presented,
    downloads,
    workers,
    views,
    text: (id) => textOf(at(id)),
    order: (name) => at('orders').children.find((node) => node.dataset.order === name),
    /** Let the stand-in Worker answer, then draw as the next animation frame would. */
    async settle(condition, what) {
      if (condition) await until(condition, what);
      else for (let turn = 0; turn < 12; turn++) await turnOf();
      draw();
    },
  };
}

test('the page starts nothing while runtime work is held', async () => {
  const page = openPage({ hold: 'Runtime verification is held for incident review.' });
  assert.equal(await page.app.ready, false);
  assert.equal(page.workers.length, 0);
  assert.equal(page.app.client, null);
  assert.equal(page.app.view, null);
  assert.equal(page.text('status'), 'Unavailable');
  assert.equal(page.text('notice'), 'Runtime verification is held for incident review.');
  assert.equal(page.at('notice').className, 'notice rejected');
  assert.ok(page.at('commit').disabled && page.at('save').disabled && page.at('load').disabled);
  await page.app.close();
});

test('the page plays a mission through its controls', async () => {
  const page = openPage();
  assert.equal(await page.app.ready, true);
  const state = () => page.app.client.state;
  await page.settle();
  assert.equal(page.text('status'), 'Your move · turn 1 of 2');
  assert.equal(page.text('objective'), briefing.objective);
  assert.equal(page.text('turn'), 'Turn 1 of 2 · tick 0');
  assert.equal(page.at('verdict').hidden, true);
  assert.equal(page.text('view-label'), 'COMMITTED WORLD');
  assert.equal(page.text('tick-label'), 'TICK 0');
  assert.equal(page.text('joint'), 'Joint not reinforced · strength 135');
  assert.equal(page.at('joint').className, 'joint intact');
  assert.equal(page.at('view-key').hidden, false, 'the key to the 3D view is on show');
  assert.equal(page.text('log'), 'No orders committed yet.');
  assert.deepEqual(
    page.at('orders').children.map((node) => [node.dataset.order, node.disabled]),
    [
      ['move-engineer', false],
      ['advance-together', false],
      ['reinforce-and-cross', true],
      ['cross', false],
      ['hold', false],
    ],
  );
  assert.match(textOf(page.order('move-engineer')), /^Move engineer Engineer moves into reach/);
  assert.match(
    textOf(page.order('reinforce-and-cross')),
    /Engineer must stand within reach of the deck joint\.$/,
  );
  assert.equal(page.order('reinforce-and-cross').className, 'order illegal');
  assert.ok(page.at('commit').disabled && page.at('cancel').disabled && page.at('play').disabled);
  assert.ok(!page.at('save').disabled && !page.at('restart').disabled && !page.at('load').disabled);
  assert.equal(page.presented.length, 1, 'one presentation for the opening scene');
  assert.equal(page.presented[0].scene.count, 8);

  // The likely orders were forecast while nothing was chosen, so this one is ready at once.
  await page.settle(
    () => state().menu.every((item) => !item.likely || item.state === 'ready'),
    'the likely forecasts',
  );
  assert.match(textOf(page.order('move-engineer')), /Forecast ready$/);
  assert.equal(page.order('move-engineer').children[3].children[0].style.width, '100%');
  assert.match(textOf(page.order('hold')), /Forecast on request$/);
  page.order('move-engineer').click();
  await page.settle(() => state().phase === 'ready', 'the forecast');
  assert.equal(page.text('status'), 'Forecast ready · commit it or choose another order');
  assert.equal(page.text('forecast-title'), 'Forecast · Move engineer');
  assert.equal(
    page.text('forecast-verdict'),
    'If committed: The mission continues with 1 turn left.',
  );
  assert.equal(
    page.text('forecast-events'),
    'Tick 2: the engineer is within reach of the joint. Tick 3: the engineer brakes.',
  );
  assert.match(
    page.text('forecast-timing'),
    /^Answered in \d+ ms · prepared in the background · 40 work units$/,
  );
  assert.equal(page.at('progress').hidden, true);
  assert.equal(page.text('view-label'), 'FORECAST · NOT COMMITTED');
  assert.equal(page.order('move-engineer').className, 'order chosen');
  assert.equal(page.order('move-engineer').attributes['aria-pressed'], 'true');
  assert.equal(page.text('commit'), 'Commit: Move engineer');
  assert.equal(page.text('cancel'), 'Put aside');
  assert.ok(!page.at('commit').disabled && !page.at('cancel').disabled);
  assert.equal(state().orders.length, 0, 'a forecast spends no turn');

  // A prepared forecast plays from the start of the turn; the scrubber follows it.
  assert.equal(page.text('play'), 'Pause');
  assert.equal(page.text('tick-label'), 'TICK 0');
  assert.equal(page.at('scrub').max, TURN);
  page.clock.ms += 20;
  page.draw();
  assert.equal(page.text('tick-label'), 'TICK 2');
  assert.equal(page.at('scrub').value, 2);
  page.clock.ms += 1000;
  page.draw();
  assert.equal(page.text('tick-label'), 'TICK 4');
  assert.equal(page.text('play'), 'Replay');
  page.at('scrub').value = '1';
  page.at('scrub').dispatch('input');
  page.draw();
  assert.equal(page.text('tick-label'), 'TICK 1');
  assert.equal(page.text('play'), 'Play');
  const shown = page.presented.at(-1).scene;
  assert.equal(shown.count, 8, 'four ticks leave no fifth-tick dot');
  assert.ok(Math.abs(shown.instances[5 * 16] - -1.8) < 1e-6, 'the engineer at tick 1');

  // Another order replaces the forecast on show; the first stays ready behind it.
  page.order('cross').click();
  await page.settle(() => state().phase === 'ready' && state().selected.order === 'cross');
  assert.equal(
    page.text('forecast-verdict'),
    'If committed: Mission lost: the deck fractured under the heavy unit on tick 2.',
  );
  assert.equal(page.at('forecast-verdict').className, 'forecast-verdict lost');
  assert.match(page.text('forecast-timing'), /computed on request/);
  assert.equal(page.text('joint'), 'Joint broken');
  assert.equal(page.at('joint').className, 'joint broken');
  assert.match(textOf(page.order('move-engineer')), /Forecast ready$/);
  page.at('cancel').click();
  await page.settle(() => state().phase === 'choosing', 'the forecast to be put aside');
  assert.equal(page.text('view-label'), 'COMMITTED WORLD');
  assert.equal(
    page.text('forecast-title'),
    'Choose an order to see its forecast before you commit.',
  );
  assert.equal(page.text('forecast-events'), '');

  page.order('move-engineer').click();
  await page.settle(() => state().phase === 'ready', 'the first forecast again');
  page.at('commit').click();
  await page.settle(() => state().tick === TURN, 'the committed turn');
  assert.equal(page.text('status'), 'Your move · turn 2 of 2');
  assert.equal(page.text('turn'), 'Turn 2 of 2 · tick 4');
  assert.equal(page.text('view-label'), 'TURN 1 · COMMITTED');
  assert.match(page.text('log'), /^Turn 1 · Move engineer · mission continues Replay Tick 2:/);
  assert.deepEqual(
    page.at('orders').children.map((node) => node.disabled),
    [true, true, false, false, false],
  );
  assert.equal(
    page.text('forecast-title'),
    'Choose an order to see its forecast before you commit.',
  );
  page.clock.ms += 1000;
  page.draw();
  assert.equal(page.text('tick-label'), 'TICK 4');

  // The save on offer is the committed boundary, as the mission's own JSON.
  page.at('save').click();
  await page.settle();
  assert.equal(page.downloads.length, 1);
  assert.equal(page.downloads[0].name, 'crossing-mission-turn-1.json');
  const saved = JSON.parse(page.downloads[0].text);
  assert.deepEqual(Object.keys(saved), ['schema', 'orders', 'world']);
  assert.deepEqual(saved.orders, ['move-engineer']);
  assert.equal(saved.world.tick, TURN);

  page.order('reinforce-and-cross').click();
  await page.settle(() => state().phase === 'ready', 'the winning forecast');
  assert.equal(
    page.text('forecast-verdict'),
    'If committed: Mission won: the heavy unit stands on the far bank from tick 7.',
  );
  assert.equal(page.at('forecast-verdict').className, 'forecast-verdict won');
  assert.match(
    page.text('forecast-events'),
    /^Tick 5: the engineer reinforces the joint to strength 500\./,
  );
  page.at('commit').click();
  await page.settle(() => state().phase === 'over', 'the end of the mission');
  assert.equal(page.text('status'), 'Mission won');
  assert.equal(page.at('verdict').hidden, false);
  assert.equal(page.at('verdict').className, 'verdict won');
  assert.equal(
    page.text('verdict'),
    'Mission won: the heavy unit stands on the far bank from tick 7.',
  );
  assert.equal(page.text('turn'), 'Ended after turn 2 of 2 · tick 8');
  assert.equal(page.text('orders'), 'The mission is over. Start a new one or load a save.');
  assert.equal(page.text('forecast-title'), 'No further orders.');
  assert.equal(page.text('view-label'), 'TURN 2 · COMMITTED');
  page.clock.ms += 1000;
  page.draw();
  assert.equal(page.text('joint'), 'Joint reinforced · strength 500');
  assert.equal(page.at('joint').className, 'joint reinforced');
  assert.ok(page.at('commit').disabled && page.at('cancel').disabled);

  // An earlier turn can be watched again; it changes nothing that is committed.
  const replay = descendants(page.at('log')).find((node) => node.dataset.turn === '0');
  replay.click();
  await page.settle();
  assert.equal(page.text('view-label'), 'TURN 1 · COMMITTED');
  assert.equal(page.text('tick-label'), 'TICK 0');
  assert.equal(state().tick, 2 * TURN);

  // Loading the turn-one save resumes there; a rejected file changes nothing.
  const file = (text) => ({ size: text.length, text: async () => text });
  page.at('load').files = [file('{"schema":"crossing-mission-1","orders":["hold"]}')];
  page.at('load').dispatch('change');
  await page.settle();
  assert.equal(
    page.text('notice'),
    'Save rejected: Expected a crossing mission save at a committed turn boundary. ' +
      'The current mission is unchanged.',
  );
  assert.equal(page.at('notice').className, 'notice rejected');
  assert.equal(page.text('status'), 'Mission won');
  page.at('load').files = [{ size: MAX_SAVE_BYTES + 1, text: async () => assert.fail('read') }];
  page.at('load').dispatch('change');
  await page.settle();
  assert.equal(page.text('notice'), 'Save file is too large.');
  page.at('load').files = [file(page.downloads[0].text)];
  page.at('load').dispatch('change');
  await page.settle(() => state().phase === 'choosing', 'the loaded save');
  assert.equal(page.text('notice'), 'Loaded a save at tick 4.');
  assert.equal(page.at('notice').className, 'notice');
  assert.equal(page.text('status'), 'Your move · turn 2 of 2');
  assert.equal(page.text('view-label'), 'COMMITTED WORLD');
  assert.equal(page.at('verdict').hidden, true);
  assert.equal(page.text('log'), 'Turn 1 · Move engineer · restored from the save');
  assert.equal(page.at('load').value, '', 'the same file can be chosen again');

  page.at('prepare').checked = false;
  page.at('prepare').dispatch('change');
  await page.settle(() => state().prepare === false, 'preparation to stop');
  assert.equal(page.at('prepare').checked, false);
  page.at('restart').click();
  await page.settle(() => state().tick === 0, 'a new mission');
  assert.equal(page.text('turn'), 'Turn 1 of 2 · tick 0');
  assert.equal(page.text('log'), 'No orders committed yet.');
  assert.equal(state().prepare, false, 'a new mission keeps the preparation setting');
  assert.ok(state().menu.every((item) => item.ticks === 0));
  // With background forecasts off, no card promises one.
  for (const order of ['move-engineer', 'advance-together', 'cross', 'hold'])
    assert.match(textOf(page.order(order)), /Forecast on request$/);

  // The camera is presentation only, and a frame that changes no words rewrites none.
  const before = page.presented.length,
    statusWrites = countWrites(page.at('status')),
    turnWrites = countWrites(page.at('turn'));
  page.app.orbit(1.2);
  page.at('world').dispatch('wheel', { deltaY: -200 });
  page.draw();
  assert.equal(page.presented.length, before + 1);
  assert.equal(page.presented.at(-1).camera.yaw, 1.2);
  assert.ok(page.presented.at(-1).camera.zoom > page.presented[0].camera.zoom);
  assert.equal(page.presented.at(-1).scene, page.presented.at(-2).scene);
  assert.equal(statusWrites() + turnWrites(), 0);

  await page.app.close();
  assert.ok(page.workers.every((fake) => fake.terminated()));
});

test('the page plays as text when the view cannot open', async () => {
  const page = openPage({ view: false });
  assert.equal(await page.app.ready, true);
  await page.settle();
  assert.equal(page.at('world').hidden, true);
  assert.equal(page.at('view-key').hidden, true, 'no key or gestures for a view that is not there');
  assert.equal(
    page.text('notice'),
    'No 3D view: This browser has no WebGPU. The mission still plays as text.',
  );
  assert.equal(page.at('notice').className, 'notice');
  assert.equal(page.app.view, null);
  const reply = await page.app.choose('advance-together');
  assert.equal(reply.status, 'ready');
  page.draw();
  assert.equal(
    page.text('forecast-verdict'),
    'If committed: Mission lost: the deck fractured under the heavy unit on tick 2.',
  );
  await page.app.commit();
  page.draw();
  assert.equal(page.text('status'), 'Mission lost');
  assert.equal(
    page.text('verdict'),
    'Mission lost: the deck fractured under the heavy unit on tick 2.',
  );
  assert.equal(page.text('turn'), 'Ended after turn 1 of 2 · tick 4');
  assert.equal(page.presented.length, 0);
  await assert.rejects(page.app.choose('hold'), /not waiting for an order/);
  await assert.rejects(page.app.load('{'), /^Error: Save rejected: Save file is not valid JSON\./);
  await page.app.close();
});

test('a mission that cannot open releases what it started and keeps its reason', async (t) => {
  const reason = 'The mission could not be built.';
  const cases = [
    ['the view had opened', null],
    ['the view opens afterwards', 'opens'],
    ['the view gives up afterwards', 'fails'],
  ];
  for (const [name, late] of cases)
    await t.test(name, async () => {
      let settleView = () => {};
      const page = openPage({
        broken: reason,
        ...(late && {
          view: (makeView) =>
            new Promise((resolve, reject) => {
              settleView = () =>
                late === 'opens'
                  ? resolve(makeView())
                  : reject(Error('This browser has no WebGPU.'));
            }),
        }),
      });
      assert.equal(await page.app.ready, false);
      // A frame asked for while the mission was opening is still due.
      settleView();
      await page.settle();
      assert.equal(page.text('notice'), reason);
      assert.equal(page.at('notice').className, 'notice rejected');
      assert.equal(page.text('status'), 'Unavailable');
      assert.ok(page.workers[0].terminated(), 'the Worker is not left running');
      assert.equal(page.views.length, late === 'fails' ? 0 : 1);
      assert.ok(
        page.views.every((opened) => opened.closed),
        'no view is left open',
      );
      assert.equal(page.presented.length, 0);
      assert.ok(
        page.at('save').disabled && page.at('load').disabled && page.at('restart').disabled,
      );
      await page.app.close();
    });
});

test('a forecast that fails is reported while its order is the one chosen', async () => {
  const page = openPage({ manual: true });
  assert.equal(await page.app.ready, true);
  const state = () => page.app.client.state,
    { tasks, log } = page.workers[0];
  const slices = async (count) => {
    for (let i = 0; i < count; i++) {
      await until(() => tasks.length === 1, 'the next slice to be scheduled');
      tasks.shift()();
    }
    await page.settle();
  };
  const card = () => textOf(page.order('cross'));
  await page.settle();
  // The stand-in fails on the advance after its second tick: the fifth slice.
  log.fail = 'cross';
  page.order('cross').click();
  await page.settle();
  await slices(5);
  assert.equal(state().phase, 'choosing');
  assert.equal(page.text('notice'), 'The forecast failed: Stub physics failed.');
  assert.equal(page.at('notice').className, 'notice rejected');
  assert.match(card(), /Forecast failed; choose it to try again$/);

  // Chosen again, it starts over. This time the player chooses another order after the
  // forecast has failed in the Worker and before the page hears of it.
  page.order('cross').click();
  await page.settle();
  assert.equal(page.text('notice'), '');
  await slices(4);
  assert.match(card(), /Forecasting: tick 2 of 4$/);
  await until(() => tasks.length === 1, 'the failing slice to be scheduled');
  tasks.shift()();
  page.order('hold').click();
  await page.settle(
    () => state().menu.find((item) => item.order === 'cross').state === 'failed',
    'the failure to reach the page',
  );
  await page.settle();
  assert.equal(state().selected.order, 'hold');
  assert.equal(page.text('status'), 'Forecasting Hold…');
  assert.equal(page.text('notice'), '', 'the notice belongs to the order now chosen');
  assert.match(card(), /Forecast failed; choose it to try again$/);
  await page.app.close();
});

test('a drag past the pitch limit turns back at once', async () => {
  const page = openPage();
  assert.equal(await page.app.ready, true);
  await page.settle();
  const world = page.at('world');
  /** Move the pressed pointer to height `y`; the pitch the view is then shown at. */
  const dragTo = (y) => {
    world.dispatch('pointermove', { clientX: 0, clientY: y });
    page.draw();
    return page.presented.at(-1).camera.pitch;
  };
  const near = (value, expected) => Math.abs(value - expected) < 1e-9;
  world.dispatch('pointerdown', { clientX: 0, clientY: 0, pointerId: 1 });
  assert.equal(dragTo(1000), 1.35, 'the pitch stops at the limit');
  assert.ok(near(dragTo(990), 1.27), 'ten pixels back turn the view by ten pixels');
  assert.equal(dragTo(-2000), -1.35);
  assert.ok(near(dragTo(-1990), -1.27));
  world.dispatch('pointerup');
  await page.app.close();
});

test('the save picker stays within reach of the keyboard', () => {
  const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
  const input = /<input\b[^>]*\bid="load"[^>]*>/.exec(read('./index.html'))[0],
    css = read('./style.css'),
    rule = /\.file input\s*\{([^}]*)\}/.exec(css)[1];
  // An input that is not displayed, or is taken out of the tab order, cannot be focused.
  assert.doesNotMatch(input, /\bhidden\b|tabindex="-/);
  assert.doesNotMatch(rule, /display:\s*none|visibility:\s*hidden/);
  assert.match(
    css,
    /\.file:has\(input:focus-visible\)\s*\{[^}]*\boutline:/,
    'its label shows the focus',
  );
});

test('a running forecast counts its ticks outside the live regions', async () => {
  const page = openPage({ manual: true });
  assert.equal(await page.app.ready, true);
  const state = () => page.app.client.state,
    { tasks } = page.workers[0];
  /** Take `count` slices, then draw. A slice is one advance of the stand-in: half a tick. */
  const slices = async (count) => {
    for (let i = 0; i < count; i++) {
      await until(() => tasks.length === 1, 'the next slice to be scheduled');
      tasks.shift()();
    }
    await page.settle();
  };
  await page.settle();
  // Nothing has run yet: the likely orders wait their turn and the others wait to be asked.
  assert.match(textOf(page.order('move-engineer')), /Queued for a background forecast$/);
  assert.match(textOf(page.order('cross')), /Forecast on request$/);
  assert.equal(page.at('forecast-progress').hidden, true);

  page.order('cross').click();
  await page.settle();
  await slices(4);
  assert.equal(state().phase, 'forecasting');
  assert.equal(page.text('status'), 'Forecasting Cross…');
  assert.equal(page.at('progress').hidden, false);
  assert.equal(page.at('forecast-progress').hidden, false);
  assert.equal(page.text('forecast-progress'), 'Forecasting tick 2 of 4…');
  assert.equal(page.text('forecast-verdict'), '');
  assert.match(textOf(page.order('cross')), /Forecasting: tick 2 of 4$/);

  // Another tick moves the count and nothing that a screen reader announces.
  const statusWrites = countWrites(page.at('status')),
    verdictWrites = countWrites(page.at('forecast-verdict'));
  await slices(2);
  assert.equal(page.text('forecast-progress'), 'Forecasting tick 3 of 4…');
  assert.equal(statusWrites() + verdictWrites(), 0);

  // The verdict is written once, when the forecast is ready, and the count goes away.
  await slices(2);
  assert.equal(state().phase, 'ready');
  assert.equal(page.at('progress').hidden, true);
  assert.equal(page.at('forecast-progress').hidden, true);
  assert.equal(page.text('forecast-progress'), '');
  assert.equal(
    page.text('forecast-verdict'),
    'If committed: Mission lost: the deck fractured under the heavy unit on tick 2.',
  );
  assert.equal(verdictWrites(), 1);
  assert.equal(statusWrites(), 1);
  await page.app.close();
});

test('switching background forecasts off stops the likely cards where they are', async () => {
  const page = openPage({ manual: true });
  assert.equal(await page.app.ready, true);
  const { tasks } = page.workers[0],
    likely = ['move-engineer', 'advance-together'];
  const slices = async (count) => {
    for (let i = 0; i < count; i++) {
      await until(() => tasks.length === 1, 'the next slice to be scheduled');
      tasks.shift()();
    }
    await page.settle();
  };
  const switchTo = async (on) => {
    page.at('prepare').checked = on;
    page.at('prepare').dispatch('change');
    await page.settle();
    assert.equal(page.app.client.state.prepare, on);
  };
  await page.settle();
  // A tick of each likely order.
  await slices(4);
  for (const order of likely) assert.match(textOf(page.order(order)), /Forecasting: tick 1 of 4$/);

  await switchTo(false);
  for (const order of likely)
    assert.match(textOf(page.order(order)), /Stopped at tick 1 of 4; choose it to resume$/);
  assert.match(textOf(page.order('cross')), /Forecast on request$/);
  // The slice that was already scheduled does nothing, and the cards stay as they are.
  tasks.shift()();
  await page.settle();
  assert.equal(tasks.length, 0);
  for (const order of likely)
    assert.match(textOf(page.order(order)), /Stopped at tick 1 of 4; choose it to resume$/);

  // Switched back on, both go on from where they stopped.
  await switchTo(true);
  for (const order of likely) assert.match(textOf(page.order(order)), /Forecasting: tick 1 of 4$/);
  await slices(4);
  for (const order of likely) assert.match(textOf(page.order(order)), /Forecasting: tick 2 of 4$/);
  await page.app.close();
});
