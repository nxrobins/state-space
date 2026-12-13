/** Count attempts across a fixture's drivers, including failed and paused steps. */
import type { StructuralSnapshot3D } from '../experimental/structural/structural-world-core.js';
import type { TacticalSimulationFactory3D } from '../experimental/tactical/tactical-session-core.js';
import { observe, type Spec } from '../experimental/terrain/terrain-motion.fixtures.js';

type Tick = {
  snapshot(): StructuralSnapshot3D;
  load(value: StructuralSnapshot3D): void;
  advance(spec?: Spec): void;
};

export function motionDrivers(
  step: (tick: Tick) => void | Promise<void> = (tick) => tick.advance(),
) {
  let steps = 0,
    made = 0,
    closed = 0;
  const factory: TacticalSimulationFactory3D = (input) => {
    let state = structuredClone(input),
      result: ReturnType<typeof observe>;
    made++;
    const tick: Tick = {
      snapshot: () => state,
      load(value) {
        state = structuredClone(value);
      },
      advance(spec = { after: state }) {
        result = observe(state, spec);
        state = result.after;
      },
    };
    return {
      load: tick.load,
      step() {
        steps++;
        return step(tick);
      },
      snapshot: tick.snapshot,
      motion: () => result.motion,
      paths: () => result.paths,
      close() {
        closed++;
      },
    };
  };
  return { factory, counts: () => ({ steps, made, closed }) };
}

export function delayedMotionDrivers(options: {
  pause?: Promise<void>;
  failTick?: number;
  spec?: (s: StructuralSnapshot3D) => Spec;
}) {
  const drivers = motionDrivers(async (tick) => {
    await options.pause;
    if (drivers.counts().steps === options.failTick) throw Error('inert tick failed');
    const state = tick.snapshot();
    tick.advance(options.spec?.(state) ?? { after: state });
  });
  return drivers;
}
