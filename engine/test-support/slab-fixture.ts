import { beforeEach, expect, test } from 'vitest';
import { createSlabController } from '../../examples/tactical-slab/controller.js';
import { createSlabInitial, createSlabPolicy } from '../../examples/tactical-slab/scenario.js';
import { CpuStructuralWorld3D } from '../experimental/structural/structural-world-core.js';
import { createTacticalSessionCore3D } from '../experimental/tactical/tactical-session-core.js';
import type { motionDrivers } from './motion-driver.js';
import { recordComparison } from './comparison.js';

// Each case can own multiple sessions. Compare their final states in creation
// order after cleanup, including driver lifetimes and any ordered UI messages.
let observations: (() => unknown)[];
beforeEach(({ task, onTestFinished }) => {
  observations = [];
  onTestFinished(() => {
    if (observations.length)
      recordComparison(
        `slab-${encodeURIComponent(task.name)}`,
        observations.map((read) => read()),
      );
  });
});

export function traceSlab(read: () => unknown) {
  observations.push(read);
}

/** Each suite supplies its own inert stepping policy. */
export function slabSession(
  initial: ReturnType<typeof createSlabInitial>,
  { factory, counts }: ReturnType<typeof motionDrivers>,
) {
  const session = createTacticalSessionCore3D(initial, factory, createSlabPolicy(), async () => {});
  return { session, counts, steps: () => counts().steps };
}

export function slabController(...args: Parameters<typeof slabSession>) {
  const fixture = slabSession(...args);
  const controller = createSlabController(fixture.session);
  traceSlab(() => [fixture.session.snapshot(), fixture.counts()]);
  return {
    ...fixture,
    controller,
    async close() {
      await controller.close();
      const { closed, made } = fixture.counts();
      expect(closed).toBe(made);
    },
  };
}

export function editInitial(edit: (w: CpuStructuralWorld3D) => void) {
  const initial = createSlabInitial(),
    w = new CpuStructuralWorld3D({ width: 8, height: 8, depth: 8, chunkSize: 4 });
  w.restore(initial.terrain);
  edit(w);
  initial.terrain = w.snapshot();
  return initial;
}

/** Default cases request f. Loops, paired controllers and early closes stay explicit. */
export function slabTests<F extends { close(): Promise<void> }>(create: () => F | Promise<F>) {
  return test.extend<{ f: F }>({
    f: async ({}, use) => {
      const instance = await create();
      try {
        await use(instance);
      } finally {
        await instance.close();
      }
    },
  });
}
