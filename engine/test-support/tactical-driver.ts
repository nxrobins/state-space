/** Inert tactical drivers own their loaded state and expose the live clone to the session. */
import { deferred } from './async-fixture.js';
import { vi } from 'vitest';
import type { StructuralSnapshot3D } from '../experimental/structural/structural-world-core.js';
import type { TacticalSimulationFactory3D } from '../experimental/tactical/tactical-session-core.js';

type Hooks = {
  step?: (state: StructuralSnapshot3D) => void | Promise<void>;
  close?: () => void | Promise<void>;
};

export function inertDriver(input: StructuralSnapshot3D, hooks: Hooks = {}) {
  let state = structuredClone(input);
  return {
    load(value: StructuralSnapshot3D) {
      state = structuredClone(value);
    },
    step() {
      if (hooks.step) return hooks.step(state);
      state.tick++;
    },
    snapshot: () => state,
    close: () => hooks.close?.(),
  };
}

/** Both the local queue and the worker protocol wait for the hook before publishing a tick. */
export function previewDrivers(overrides: Hooks) {
  const made = vi.fn(),
    stepped = vi.fn(),
    closed = vi.fn();
  const factory: TacticalSimulationFactory3D = (input) => {
    made();
    return inertDriver(input, {
      async step(state) {
        stepped();
        await overrides.step?.(state);
        state.tick++;
      },
      async close() {
        closed();
        await overrides.close?.();
      },
    });
  };
  return { made, stepped, closed, factory };
}

// Signal entry synchronously and let the test decide when this tick may finish.
// Reservoir tests wait only on the selected domain.
export function pausedTick() {
  const entered = deferred(),
    gate = deferred();
  function wait() {
    entered.resolve();
    return gate.promise;
  }
  return {
    entered: entered.promise,
    release: gate.resolve,
    wait,
    async step(state: StructuralSnapshot3D) {
      await wait();
      state.tick++;
    },
  };
}
