import { readFileSync } from 'node:fs';
import { beforeAll, expect, test, vi } from 'vitest';
import { recordComparison } from '../../test-support/comparison.js';
import { createWorkerBus } from '../../test-support/worker-bus.js';
import { createMultiphysicsProfiles3D, type MultiphysicsProfiles3D } from './profiles.js';
import { seedThermalParcel3D } from './thermal.js';
import { createMultiphysicsSnapshot3D, type MultiphysicsSnapshot3D } from './model.js';
import { createMultiphysicsWorld3D, type MultiphysicsEdit3D } from './world.js';
import { createMultiphysicsDemonstration3D } from './demonstrations.js';
import { createMultiphysicsWorkerHost3D } from './worker-host.js';
import { createMultiphysicsWorkerClient3D } from './worker-client.js';
import { message, type MultiphysicsWorkerMessage3D } from './worker-wire.js';
let profiles: MultiphysicsProfiles3D;
beforeAll(async () => {
  profiles = await createMultiphysicsProfiles3D();
});
const spinningCopper = () =>
  createMultiphysicsSnapshot3D(profiles, {
    parcels: [
      seedThermalParcel3D(profiles, {
        id: 'a',
        material: 'copper',
        owner: 'start',
        center: [0, 2, 0],
        angularVelocity: [0, 1, 0],
      }),
    ],
  });
let closed = 0;
function setup(work = 7, source?: MultiphysicsSnapshot3D) {
  const initial = source ?? spinningCopper();
  const bus = createWorkerBus<MultiphysicsWorkerMessage3D>(10000);
  const host = createMultiphysicsWorkerHost3D(bus.ports[1], profiles, initial, {
    work,
    schedule: bus.schedule,
  });
  const client = createMultiphysicsWorkerClient3D(bus.ports[0], profiles, { timeoutMs: 1000 });
  return {
    initial,
    bus,
    host,
    client,
    close() {
      client.close();
      host.close();
      recordComparison(`scene-worker-${++closed}`, [
        initial,
        work,
        bus.sent,
        bus.closed,
        bus.removed,
      ]);
    },
  };
}
test('restoring a v1 save into a v2 Worker continues the original trajectory', async () => {
  const save = JSON.parse(
    readFileSync(
      new URL('../../test-support/fixtures/combined-v1-tick24.json', import.meta.url),
      'utf8',
    ),
  );
  const h = setup(256);
  try {
    await h.bus.settle(h.client.ready);
    expect(h.initial.rules).toBe('multiphysics-world-2');
    const restored = await h.bus.settle(h.client.restore(save));
    expect(restored.snapshot).toEqual(save);
    const direct = createMultiphysicsWorld3D(profiles, save);
    // Tick 29 is the first changed heat payment in this trajectory.
    for (let tick = 24; tick < 30; tick += 2) {
      const candidate = direct.prepare([], 2);
      while (candidate.progress().status === 'running') candidate.advance(1);
      const preview = await h.bus.settle(h.client.preview([], 2));
      const committed = await h.bus.settle(h.client.commit(preview));
      expect(committed.result).toEqual(direct.commit(candidate).result);
      expect(committed.result.snapshot.rules).toBe('multiphysics-world-1');
    }
  } finally {
    h.close();
  }
});
test.each([
  'freefall',
  'fluid-switch',
  'wax-valve',
  'rotating-contact',
  'falling-battery',
  'combined-failure',
] as const)(
  '%s Worker preview, commit, and JSON restart exactly match direct execution across work budgets',
  async (scene) => {
    for (const work of [1, 256]) {
      const h = setup(
        work,
        scene === 'freefall' ? undefined : createMultiphysicsDemonstration3D(profiles, scene),
      );
      try {
        await h.bus.settle(h.client.ready);
        const direct = createMultiphysicsWorld3D(profiles, h.initial),
          edits = [{ kind: 'heat' as const, id: h.initial.parcels[0].id, energyQ: 3 }];
        const expected = direct.prepare(edits, 2);
        while (expected.progress().status === 'running') expected.advance(31);
        const expectedResult = expected.result(),
          preview = await h.bus.settle(h.client.preview(edits, 2));
        expect(preview.result).toEqual(expectedResult);
        preview.result.snapshot.parcels[0].mass = 999; // presentation cannot rewrite host candidate
        const committed = await h.bus.settle(h.client.commit(preview));
        expect(committed.result).toEqual(expectedResult);
        await expect(h.client.commit(preview)).rejects.toThrow(/stale/);
        const saved = JSON.parse(JSON.stringify(committed.result.snapshot));
        expect((await h.bus.settle(h.client.restore(saved))).snapshot).toEqual(saved);
        const restarted = await h.bus.settle(h.client.preview([], 1));
        const next = createMultiphysicsWorld3D(profiles, saved).prepare([], 1);
        while (next.progress().status === 'running') next.advance(256);
        expect(restarted.result).toEqual(next.result());
        expect(h.bus.maximum()).toBe(1);
      } finally {
        h.close();
      }
    }
  },
);
test('cancel during work and cancel after ready both preserve live state and reject stale tokens', async () => {
  const h = setup();
  try {
    await h.bus.settle(h.client.ready);
    const pending = h.client.preview([], 2),
      rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await h.bus.until(() => h.bus.tasks.some((t) => t.kind === 'slice'));
    const cancel = h.client.cancel();
    await h.bus.settle(cancel);
    await rejected;
    expect((await h.bus.settle(h.client.snapshot())).snapshot).toEqual(h.initial);
    const old = await h.bus.settle(h.client.preview([], 0));
    await h.bus.settle(h.client.cancel());
    const fresh = await h.bus.settle(h.client.preview([], 0));
    await expect(h.client.commit(old)).rejects.toThrow(/stale/);
    expect((await h.bus.settle(h.client.commit(fresh))).revision).toBe(1);
    expect(h.bus.maximum()).toBeLessThanOrEqual(2);
  } finally {
    h.close();
  }
});
test('cancellation wins a ready reply already queued for delivery', async () => {
  const h = setup(256);
  try {
    await h.bus.settle(h.client.ready);
    h.bus.config.hold = (m, side) => side === 1 && m.kind === 'preview';
    const pending = h.client.preview([], 0),
      rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await h.bus.until(() => h.bus.held.length === 1);
    const cancel = h.client.cancel();
    h.bus.releaseHeld();
    await h.bus.settle(cancel);
    await rejected;
    expect((await h.bus.settle(h.client.snapshot())).snapshot).toEqual(h.initial);
  } finally {
    h.close();
  }
});
test('a cancel that crosses a failed preview is acknowledged and leaves the Worker usable', async () => {
  // The page sends cancel while the preview's error reply is still on its way.
  const crossing = async (
    h: ReturnType<typeof setup>,
    edits: readonly MultiphysicsEdit3D[],
    reason: RegExp,
  ) => {
    await h.bus.settle(h.client.ready);
    h.bus.config.hold = (m, side) => side === 1 && m.kind === 'error';
    const rejected = expect(h.client.preview(edits, 1)).rejects.toThrow(reason);
    let sliced = false;
    await h.bus.until(() => {
      sliced ||= h.bus.tasks.some((t) => t.kind === 'slice');
      return h.bus.held.length === 1;
    });
    const cancel = h.client.cancel();
    h.bus.config.hold = () => false;
    h.bus.config.scheduleFailure = false;
    h.bus.releaseHeld();
    await h.bus.settle(cancel);
    await rejected;
    expect(h.bus.closed).toEqual([false, false]);
    expect((await h.bus.settle(h.client.snapshot())).snapshot).toEqual(h.initial);
    return sliced;
  };
  // Rejected in the request itself, before any slice of work is scheduled.
  const unscheduled = setup();
  try {
    unscheduled.bus.config.scheduleFailure = true;
    expect(await crossing(unscheduled, [], /Scheduler/)).toBe(false);
    const fresh = await unscheduled.bus.settle(unscheduled.client.preview([], 0));
    expect((await unscheduled.bus.settle(unscheduled.client.commit(fresh))).revision).toBe(1);
  } finally {
    unscheduled.close();
  }
  const edited = setup();
  try {
    await crossing(edited, [{ kind: 'remove', ids: ['absent'] }], /absent/);
    const fresh = await edited.bus.settle(edited.client.preview([], 0));
    expect((await edited.bus.settle(edited.client.commit(fresh))).revision).toBe(1);
  } finally {
    edited.close();
  }
  // Rejected inside a later slice: two solids that already overlap pass admission and fail
  // their first tick.
  const overlapping = setup(
    7,
    createMultiphysicsSnapshot3D(profiles, {
      parcels: ['a', 'b'].map((id, i) =>
        seedThermalParcel3D(profiles, {
          id,
          material: 'ice',
          owner: 'start',
          center: [0.9 * i, 3, 0],
          temperature: 10,
        }),
      ),
      settings: { gravity: [0, 0, 0], dt: 0.001 },
    }),
  );
  try {
    expect(await crossing(overlapping, [], /penetration/)).toBe(true);
  } finally {
    overlapping.close();
  }
});
test('the host acknowledges one crossed cancel and still rejects every other stale cancel', async () => {
  const bus = createWorkerBus<MultiphysicsWorkerMessage3D>(10000);
  const host = createMultiphysicsWorkerHost3D(bus.ports[1], profiles, spinningCopper(), {
    work: 7,
    schedule: bus.schedule,
  });
  let seq = 0;
  const ask = async (kind: string, payload: unknown) => {
    const from = bus.sent[1].length;
    bus.ports[0].send(message(++seq, kind, payload));
    await bus.until(() => bus.sent[1].length > from);
    return bus.sent[1].slice(from).map((m) => [m.seq, m.kind, m.payload]);
  };
  const failedPreview = async () => {
    bus.config.scheduleFailure = true;
    const replies = await ask('preview', { base: 0, edits: [], ticks: 1 });
    bus.config.scheduleFailure = false;
    expect(replies).toEqual([[seq, 'error', { message: expect.stringMatching(/Scheduler/) }]]);
    return seq;
  };
  const stale = [expect.any(Number), 'error', { message: 'Stale Worker cancellation.' }];
  try {
    await ask('hello', null);
    const first = await failedPreview();
    // Acknowledged on its own: the failed preview has already had its reply.
    expect(await ask('cancel', { target: first })).toEqual([[seq, 'cancel', null]]);
    expect(await ask('cancel', { target: first })).toEqual([stale]);
    const second = await failedPreview();
    await ask('snapshot', null);
    expect(await ask('cancel', { target: second })).toEqual([stale]);
    const third = await failedPreview();
    expect(await ask('cancel', { target: third - 1 })).toEqual([stale]);
    expect(bus.closed[1]).toBe(false);
  } finally {
    host.close();
  }
});
test('bad edits reject atomically; busy operations do not create a request queue', async () => {
  const h = setup();
  try {
    await h.bus.settle(h.client.ready);
    await expect(
      h.bus.settle(h.client.preview([{ kind: 'remove', ids: ['absent'] }], 1)),
    ).rejects.toThrow(/absent/);
    const pending = h.client.preview([], 2);
    await expect(h.client.preview([], 1)).rejects.toThrow(/idle/);
    await expect(h.client.restore(h.initial)).rejects.toThrow(/idle/);
    const preview = await h.bus.settle(pending);
    await h.bus.settle(h.client.cancel());
    await expect(h.client.commit(preview)).rejects.toThrow(/stale/);
    expect((await h.bus.settle(h.client.snapshot())).snapshot).toEqual(h.initial);
    expect(h.bus.maximum()).toBe(1);
  } finally {
    h.close();
  }
});
test('invalid revision replies and transport failures terminate all pending work', async () => {
  const h = setup();
  try {
    await h.bus.settle(h.client.ready);
    h.bus.config.mapReply = (m) =>
      m.kind === 'snapshot' ? { ...m, payload: { ...(m.payload as object), revision: 100 } } : m;
    await expect(h.bus.settle(h.client.snapshot())).rejects.toThrow(/revision/);
    expect(h.bus.closed[0]).toBe(true);
    await expect(h.client.preview()).rejects.toThrow();
  } finally {
    h.close();
  }
  const b = setup();
  try {
    await b.bus.settle(b.client.ready);
    const pending = b.client.preview();
    const rejected = expect(pending).rejects.toThrow(/broken/);
    b.bus.errors[0](Error('broken'));
    await rejected;
    expect(b.bus.removed[0]).toBe(true);
  } finally {
    b.close();
  }
});
test('lost replies have a finite timeout and cannot leave a client operation pending', async () => {
  vi.useFakeTimers();
  const h = setup();
  try {
    await h.bus.settle(h.client.ready);
    h.bus.config.mapReply = () => null;
    const pending = h.client.preview(),
      rejected = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(1001);
    await rejected;
    expect(h.bus.closed[0]).toBe(true);
  } finally {
    h.close();
    vi.useRealTimers();
  }
});
test('scheduler failure and malformed host envelopes never publish a candidate', async () => {
  const h = setup();
  try {
    await h.bus.settle(h.client.ready);
    h.bus.config.scheduleFailure = true;
    await expect(h.bus.settle(h.client.preview())).rejects.toThrow(/Scheduler/);
    expect((await h.bus.settle(h.client.snapshot())).snapshot).toEqual(h.initial);
    let reads = 0;
    h.bus.receive[1]({
      get protocol() {
        reads++;
        return 'bad';
      },
    });
    expect(reads).toBe(0);
    expect(h.bus.closed[1]).toBe(true);
  } finally {
    h.close();
  }
});

test('coupled fluid fracture matches Worker previews and committed continuation across budgets', async () => {
  const seed = (id: string, material: string, center: readonly [number, number, number]) =>
    seedThermalParcel3D(profiles, { id, material, center, owner: 'authored', temperature: 20 });
  const initial = createMultiphysicsSnapshot3D(profiles, {
    parcels: [
      seed('gas', 'air', [0, 0, 0]),
      seed('lower', 'copper', [1, 0, 0]),
      seed('upper', 'copper', [1, 1, 0]),
    ],
    bonds: [{ a: 'lower', b: 'upper', strength: 0.0001, restLength: 1 }],
    settings: { dt: 0.001, gravity: [0, 0, 0] },
  });
  const direct = createMultiphysicsWorld3D(profiles, initial).prepare([], 2);
  while (direct.progress().status === 'running') direct.advance(17);
  const expected = direct.result();
  expect(expected.snapshot.bonds).toHaveLength(0);
  for (const work of [1, 256]) {
    const h = setup(work, initial);
    try {
      await h.bus.settle(h.client.ready);
      const preview = await h.bus.settle(h.client.preview([], 2));
      expect(preview.result).toEqual(expected);
      expect((await h.bus.settle(h.client.commit(preview))).result).toEqual(expected);
      expect((await h.bus.settle(h.client.snapshot())).snapshot).toEqual(expected.snapshot);
    } finally {
      h.close();
    }
  }
});
