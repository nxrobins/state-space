/** Complete conservative movement + thermal reaction ticks, without global mechanics. */
import {
  readReactiveMaterialBlock3D,
  reactiveEnergyTotalQ3D,
  type ReactiveMaterialBlock3D,
} from './reactive-block.js';
import { startReactiveJob3D } from './reactive-job.js';
import {
  reactiveFields3D,
  reactiveInteger3D,
  reactiveRegistrySource3D,
  type ReactiveMaterialRegistry3D,
} from './reactive-registry.js';
import {
  reactiveMovementSchedule3D,
  executeReactiveMovementPass3D,
  REACTIVE_MOVEMENT_RULES_3D,
  type ReactiveMovementClasses3D,
} from './reactive-movement.js';
import {
  REACTIVE_REACTION_RULES_3D,
  startReactiveReactionJob3D,
  type ReactiveReactionJob3D,
  type ReactiveReactionResult3D,
  type ReactiveReactionReport3D,
} from './reactive-reactions.js';

export const REACTIVE_EVOLUTION_RULES_3D = 'reactive-evolution-1';
export const REACTIVE_EVOLUTION_SCHEMA_3D = 1;
export type ReactiveEvolutionState3D = {
  schemaVersion: 1;
  rulesVersion: typeof REACTIVE_EVOLUTION_RULES_3D;
  tick: number;
  block: ReactiveMaterialBlock3D;
};
export type ReactiveEvolutionReport3D = {
  rulesVersion: typeof REACTIVE_EVOLUTION_RULES_3D;
  materialCatalogHash: string;
  fromTick: number;
  toTick: number;
  changedCells: number[];
  touchedCells: number[];
  movement: {
    rulesVersion: typeof REACTIVE_MOVEMENT_RULES_3D;
    swapCount: number;
    moves: { from: number; to: number }[];
    touchedOrigins: number[];
  };
  reactions: ReactiveReactionReport3D;
};
export type ReactiveEvolutionResult3D = {
  state: ReactiveEvolutionState3D;
  report: ReactiveEvolutionReport3D;
};
export type ReactiveEvolutionProgress3D = {
  status: 'running' | 'complete' | 'cancelled';
  completedPasses: number;
  totalPasses: 28;
};
export interface ReactiveEvolutionJob3D {
  progress(): ReactiveEvolutionProgress3D;
  advance(): ReactiveEvolutionProgress3D;
  cancel(): boolean;
  result(): ReactiveEvolutionResult3D;
}
export function createReactiveEvolutionState3D(
  registry: ReactiveMaterialRegistry3D,
  block: ReactiveMaterialBlock3D,
  tick: number = 0,
): ReactiveEvolutionState3D {
  tick = reactiveInteger3D(tick, 0, Number.MAX_SAFE_INTEGER);
  return {
    schemaVersion: 1,
    rulesVersion: REACTIVE_EVOLUTION_RULES_3D,
    tick,
    block: readReactiveMaterialBlock3D(registry, block),
  };
}
export function readReactiveEvolutionState3D(
  registry: ReactiveMaterialRegistry3D,
  raw: unknown,
): ReactiveEvolutionState3D {
  reactiveFields3D(raw, ['schemaVersion', 'rulesVersion', 'tick', 'block']);
  if (
    raw.schemaVersion !== REACTIVE_EVOLUTION_SCHEMA_3D ||
    raw.rulesVersion !== REACTIVE_EVOLUTION_RULES_3D
  )
    throw Error('Incompatible reactive evolution state.');
  return createReactiveEvolutionState3D(
    registry,
    raw.block as ReactiveMaterialBlock3D,
    reactiveInteger3D(raw.tick, 0, Number.MAX_SAFE_INTEGER),
  );
}
type EvolutionObserver = {
  swap(index: number, a: number, b: number): void;
  pass(index: number, block: ReactiveMaterialBlock3D): void;
};
type ReactionStage = { job: ReactiveReactionJob3D; output(): ReactiveReactionResult3D };
/** Owned validated state only. Public entries validate first and never hand over uncopied results. */
function evolutionJob(
  registry: ReactiveMaterialRegistry3D,
  owned: ReactiveEvolutionState3D,
  observer?: EvolutionObserver,
) {
  const tick = owned.tick;
  if (tick === Number.MAX_SAFE_INTEGER) throw Error('Reactive evolution tick would overflow.');
  const schedule = reactiveMovementSchedule3D(tick),
    cold = reactiveRegistrySource3D(registry).cold,
    initialQ = reactiveEnergyTotalQ3D(owned.block.energyQ);
  const before = owned.block;
  let current = before,
    classes: ReactiveMovementClasses3D | undefined,
    // The first moving pass copies the block once; later passes swap that private copy in place.
    working = false;
  const origins = new Int32Array(before.packedCells.length);
  for (let i = 0; i < origins.length; i++) origins[i] = i;
  const touched = new Uint8Array(origins.length),
    touchedOrigins = new Uint8Array(origins.length);
  let reaction: ReactionStage | null = null,
    swapCount = 0;
  const progress: ReactiveEvolutionProgress3D = {
    status: 'running',
    completedPasses: 0,
    totalPasses: 28,
  };
  const swapped = (a: number, b: number) => {
    const first = origins[a],
      second = origins[b];
    origins[a] = second;
    origins[b] = first;
    touched[a] = touched[b] = 1;
    touchedOrigins[first] = touchedOrigins[second] = 1;
    swapCount++;
    observer?.swap(progress.completedPasses, a, b);
  };
  return startReactiveJob3D(progress, {
    work: 'pass',
    copy: 'reactive',
    stopped: 'Reactive evolution job is no longer running.',
    incomplete: 'Reactive evolution result is not complete.',
    cancel() {
      reaction?.job.cancel();
    },
    step(): ReactiveEvolutionResult3D | undefined {
      if (progress.completedPasses < 20) {
        const moved = executeReactiveMovementPass3D(
          current,
          cold,
          tick,
          schedule[progress.completedPasses],
          swapped,
          classes,
          working,
        );
        if (moved.block.packedCells !== current.packedCells) working = true;
        current = moved.block;
        classes = moved.classes;
        observer?.pass(progress.completedPasses, current);
      } else {
        reaction ??= startReactiveReactionJob3D(
          registry,
          {
            schemaVersion: 1,
            rulesVersion: REACTIVE_REACTION_RULES_3D,
            cycle: tick,
            block: current,
          },
          observer ? (index, block) => observer.pass(index + 20, block) : undefined,
        );
        reaction.job.advance();
      }
      progress.completedPasses++;
      if (progress.completedPasses === 28) {
        const output = reaction!.output(),
          block = output.state.block;
        if (
          BigInt(output.report.energy.beforeQ) !== initialQ ||
          reactiveEnergyTotalQ3D(block.energyQ) !== initialQ
        )
          throw Error('Reactive movement/evolution lost conserved energy.');
        const report: ReactiveEvolutionReport3D = {
          rulesVersion: REACTIVE_EVOLUTION_RULES_3D,
          materialCatalogHash: registry.hash,
          fromTick: tick,
          toTick: tick + 1,
          changedCells: [],
          touchedCells: [],
          movement: {
            rulesVersion: REACTIVE_MOVEMENT_RULES_3D,
            swapCount,
            moves: [],
            touchedOrigins: [],
          },
          reactions: output.report,
        };
        for (const i of output.report.changedCells) touched[i] = 1;
        const destinations = new Int32Array(origins.length);
        for (let i = 0; i < origins.length; i++) destinations[origins[i]] = i;
        for (let i = 0; i < origins.length; i++) {
          if (
            block.packedCells[i] !== before.packedCells[i] ||
            block.energyQ[i] !== before.energyQ[i] ||
            block.structure[i] !== before.structure[i]
          )
            report.changedCells.push(i);
          if (touched[i]) report.touchedCells.push(i);
          if (touchedOrigins[i]) report.movement.touchedOrigins.push(i);
          if (destinations[i] !== i) report.movement.moves.push({ from: i, to: destinations[i] });
        }
        return {
          state: {
            schemaVersion: 1,
            rulesVersion: REACTIVE_EVOLUTION_RULES_3D,
            tick: tick + 1,
            block,
          },
          report,
        };
      }
    },
  });
}
export function createReactiveEvolutionJob3D(
  registry: ReactiveMaterialRegistry3D,
  raw: ReactiveEvolutionState3D,
): ReactiveEvolutionJob3D {
  return evolutionJob(registry, readReactiveEvolutionState3D(registry, raw)).job;
}
/** Internal only: owned validated state, an optional observer and an uncopied result hand-off.
 * Observations follow executed passes and never choose physical operations.
 */
export function startReactiveEvolutionJob3D(
  registry: ReactiveMaterialRegistry3D,
  owned: ReactiveEvolutionState3D,
  observer?: EvolutionObserver,
): { job: ReactiveEvolutionJob3D; output(): ReactiveEvolutionResult3D } {
  return evolutionJob(registry, owned, observer);
}
export function advanceReactiveEvolution3D(
  registry: ReactiveMaterialRegistry3D,
  state: ReactiveEvolutionState3D,
): ReactiveEvolutionResult3D {
  const job = createReactiveEvolutionJob3D(registry, state);
  for (let i = 0; i < 28; i++) job.advance();
  return job.result();
}
