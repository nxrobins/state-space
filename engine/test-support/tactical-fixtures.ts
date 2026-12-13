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
