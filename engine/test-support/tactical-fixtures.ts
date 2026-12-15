import type {
  TacticalSession3D,
  TacticalValue,
} from '../experimental/tactical/tactical-session-view.js';
import {
  CpuStructuralWorld3D,
  type StructuralSnapshot3D,
} from '../experimental/structural/structural-world-core.js';

export function structuralCube(side: number) {
  return new CpuStructuralWorld3D({ width: side, height: side, depth: side, chunkSize: 4 });
}

export function tacticalInput<T>(
  worldId: string,
  gameRulesVersion: string,
  terrain: StructuralSnapshot3D,
  game: T,
) {
  return { worldId, gameRulesVersion, terrain, game };
}

// Capture the live state first. Tests that inspect an already-open branch keep that order explicit.
export function beginBranch<T extends TacticalValue>(
  session: TacticalSession3D<T>,
  horizonTicks: number,
) {
  const before = session.snapshot();
  const branch = session.branch({ horizonTicks });
  return { session, before, branch };
}
