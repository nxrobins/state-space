/** Synthetic report inputs. Every call owns its arrays, including the empty trace. */
import type { StructuralSnapshot3D } from '../experimental/structural/structural-world-core.js';
import type { StructuralPlan3D } from '../experimental/structural-mechanics.js';
import { MOTION_TRACE_RULES_3D, type MaterialMotionTrace3D } from '../experimental/motion-trace.js';

export function emptySupport(s: StructuralSnapshot3D) {
  const n = s.packedCells.length;
  return {
    distances: new Int32Array(n).fill(-1),
    loads: new Uint32Array(n),
    capacities: new Uint32Array(n),
    reactions: new Uint32Array(n),
  };
}

export function plan(): StructuralPlan3D {
  return {
    state: {
      grid: new Uint32Array(64),
      energyQ: new Uint32Array(64),
      structure: new Uint32Array(64),
    },
    sources: Uint32Array.from({ length: 64 }, (_, i) => i),
    distances: new Int32Array(64).fill(-1),
    loads: new Uint32Array(64),
    capacities: new Uint32Array(64),
    reactions: new Uint32Array(64),
    componentIds: new Int32Array(64).fill(-1),
    moving: new Uint8Array(64),
    supportedWeight: 0,
    brokenCells: 0,
    movedCells: 0,
  };
}

export function falling() {
  const p = plan();
  p.sources[25] = 21;
  p.sources[29] = 25;
  p.sources[21] = 29;
  p.moving[21] = p.moving[25] = 1;
  p.componentIds[21] = p.componentIds[25] = 21;
  return p;
}

export function emptyTrace(s: StructuralSnapshot3D): MaterialMotionTrace3D {
  return {
    rulesVersion: MOTION_TRACE_RULES_3D,
    physicsRulesVersion: s.rulesVersion,
    materialCatalogHash: s.materialCatalogHash,
    width: s.width,
    height: s.height,
    depth: s.depth,
    fromTick: s.tick - 1,
    toTick: s.tick,
    status: 'complete',
    requiresReexecution: false,
    movedCells: 0,
    touchedCells: 0,
    fragmentCount: 0,
    fragmentCells: 0,
    moves: [],
    touched: [],
    fragments: [],
  };
}
