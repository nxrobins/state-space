/** Inputs for small reactive scenarios. Each suite owns its registry and its physics guards. */
import {
  createConstrainedReactiveWorldSnapshot3D,
  createReactiveMaterialBlock3D,
  createReactiveMaterialRegistry3D,
  createReactiveWorldSnapshot3D,
  createThermalMaterialRegistry3D,
  defaultReactiveMaterialCatalog3D,
  editReactiveMaterialBlock3D,
  MAT,
  PHASE,
  type ReactiveBranch3D,
  type ReactiveSession3D,
  type ReactiveSessionCommand3D,
  type ReactiveDomainsSnapshot3D,
  type ReactiveGameValue3D,
  type ReactiveHoldRequest3D,
  type ReactiveTranslationRequest3D,
  type ReactiveHold3D,
  type ReactiveMaterialEdit3D,
  type ReactiveMaterialRegistry3D,
} from '../experimental/reactive-materials.js';

export function variant(
  base: ReturnType<ReactiveMaterialRegistry3D['material']>,
  id: number,
  name: string,
  overrides: Record<string, number>,
) {
  return { ...base, id, name, properties: { ...base.properties, ...overrides } };
}

export function withResinAndSoftSolid(base: ReactiveMaterialRegistry3D) {
  return base.extend([
    { ...structuredClone(base.material(MAT.WOOD)), id: 200, name: 'resin' },
    variant(structuredClone(base.material(MAT.ASH)), 201, 'soft_solid', {
      default_phase: PHASE.SOLID,
      cohesion: 0,
    }),
  ]);
}

export async function thermalProfiles(): Promise<[string, ReactiveMaterialRegistry3D][]> {
  const base = await createReactiveMaterialRegistry3D();
  const custom = await withResinAndSoftSolid(base);
  return [
    ['default', base],
    ['thermal', await createThermalMaterialRegistry3D()],
    ['custom', custom],
  ];
}

// Preserve the two existing sequences. Give each scene its own private seed.
export function randomFraction(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

export function randomIndex(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  };
}

export function insulatedRegistry() {
  const catalog = defaultReactiveMaterialCatalog3D();
  for (const m of catalog.propertiesCatalog.materials) m.properties.conductivity = 0;
  return createReactiveMaterialRegistry3D(catalog);
}

export function mechanicalStone(
  registry: ReactiveMaterialRegistry3D,
  overrides?: { softening: number },
) {
  const stone = structuredClone(registry.material(MAT.STONE));
  // Custom mechanical fixtures must not inherit stone's paired lava edge.
  Object.assign(stone.properties, {
    melt_point: 0,
    melts_into: 0,
    latent_heat_melt: 0,
    freeze_point: 0,
    boil_point: 0,
    ...overrides,
  });
  return stone;
}

// Forward raw coordinates unchanged, including the inputs of rejection tests.
export function place(
  x: number,
  y: number,
  z: number,
  material: number,
  thermal: number,
): ReactiveMaterialEdit3D {
  return { kind: 'place', x, y, z, material, thermal };
}

// Place the entire five-cell span before creating any of its four positive-X bonds.
export function bondedStoneRow(y: number, thermal: number): ReactiveMaterialEdit3D[] {
  return [
    ...Array.from({ length: 5 }, (_, x) => place(x, y, 0, MAT.STONE, thermal)),
    ...Array.from({ length: 4 }, (_, x): ReactiveMaterialEdit3D => ({
      kind: 'bond',
      x,
      y,
      z: 0,
      direction: 1,
      bonded: true,
    })),
  ];
}

type Cell = [number, number, number];

// Keep selection order and allocate a fresh coordinate for each cell.
export function cellsOnX(...xs: number[]): Cell[] {
  return xs.map((x) => [x, 0, 0]);
}

export const placeAlongX = (x: number, y = 0, z = 0, material: number = MAT.STONE, thermal = 20) =>
  place(x, y, z, material, thermal);

export function placement([x0, y0, z0]: Cell, defaultMaterial: number, defaultThermal: number) {
  return (x = x0, y = y0, z = z0, material = defaultMaterial, thermal = defaultThermal) =>
    place(x, y, z, material, thermal);
}

export function editedBlock(
  registry: ReactiveMaterialRegistry3D,
  size: Parameters<typeof createReactiveMaterialBlock3D>[1],
  edits: readonly ReactiveMaterialEdit3D[],
  fill?: number,
) {
  const block = createReactiveMaterialBlock3D(registry, size, fill);
  return editReactiveMaterialBlock3D(registry, block, edits).block;
}

export function world(
  registry: ReactiveMaterialRegistry3D,
  size: Parameters<typeof createReactiveMaterialBlock3D>[1],
  edits: readonly ReactiveMaterialEdit3D[],
  tick = 0,
  holds?: readonly ReactiveHold3D[],
) {
  const block = editedBlock(registry, size, edits);
  return holds
    ? createConstrainedReactiveWorldSnapshot3D(registry, block, tick, holds)
    : createReactiveWorldSnapshot3D(registry, block, tick);
}

export function sessionInput<T>(
  worldId: string,
  gameRulesVersion: string,
  domains: ReactiveDomainsSnapshot3D,
  game: T,
) {
  return { worldId, gameRulesVersion, domains, game };
}

// The main world uses the null domain. Forward even malformed requests to the branch.
export function worldEdit(...edits: ReactiveMaterialEdit3D[]) {
  return { kind: 'edit' as const, domain: null, edits };
}

export function worldEnergy(x: number, y: number, z: number, energyQ: number) {
  return worldEdit({ kind: 'energy', x, y, z, energyQ });
}

export function worldHold(request: ReactiveHoldRequest3D) {
  return { kind: 'hold' as const, domain: null, request };
}

export function worldTranslation(request: ReactiveTranslationRequest3D) {
  return { kind: 'translate' as const, domain: null, request };
}

export function storeInFlask(cells: Cell[], offset: Cell = [0, 0, 0]) {
  return { kind: 'transfer' as const, request: { from: null, to: 'flask', cells, offset } };
}

export function storePair() {
  return storeInFlask([
    [0, 0, 0],
    [1, 0, 0],
  ]);
}

// Queue ordinary commands without advancing. Tests of enqueue timing use the branch directly.
export function stage<T extends ReactiveGameValue3D>(
  owner: ReactiveSession3D<T>,
  horizonTicks: number,
  ...commands: ReactiveSessionCommand3D<T>[]
) {
  const branch = owner.branch({ horizonTicks });
  for (const command of commands) branch.enqueue(command);
  return branch;
}

// Branches can still accept commands during preparation. Jobs start directly in 'running'.
export function finishBranch<T extends ReactiveGameValue3D>(
  branch: ReactiveBranch3D<T>,
  work: number,
  limit: number,
  message: string,
) {
  let calls = 0;
  while (['preparing', 'running'].includes(branch.progress().status)) {
    if (++calls > limit) throw Error(message);
    branch.advance(work);
  }
  return branch;
}

export function finishJob<
  J extends { progress(): { status: string }; advance(work?: number): unknown },
>(job: J, work: number, limit: number, message: string): J {
  let calls = 0;
  while (job.progress().status === 'running') {
    if (++calls > limit) throw Error(message);
    job.advance(work);
  }
  return job;
}
