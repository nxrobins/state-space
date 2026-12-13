/** Inputs for small reactive scenarios. Each suite owns its registry and its physics guards. */
import {
  createConstrainedReactiveWorldSnapshot3D,
  createReactiveMaterialBlock3D,
  createReactiveMaterialRegistry3D,
  createReactiveWorldSnapshot3D,
  defaultReactiveMaterialCatalog3D,
  editReactiveMaterialBlock3D,
  MAT,
  type ReactiveBranch3D,
  type ReactiveGameValue3D,
  type ReactiveHold3D,
  type ReactiveMaterialEdit3D,
  type ReactiveMaterialRegistry3D,
} from '../experimental/reactive-materials.js';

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

type Cell = [number, number, number];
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
