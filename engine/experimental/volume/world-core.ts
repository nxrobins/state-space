/** Finite, globally clocked 3D worlds. Chunks are storage, never simulation islands. */
import type { VolumeSnapshot, StateSpaceField3D } from '../3d-core.js';
import * as chunks from './chunk-operations.js';
import type { GpuStepOptions3D, Region3D, RegionRequest3D } from './3d-view.js';
export type {
  WorldOptions3D,
  WorldGeometry3D,
  WorldSnapshot3D,
  WorldChunk3D,
} from './chunk-operations.js';

export { MAT, PHASE, MATERIALS_3D, MAX_ENERGY_Q, RULES_VERSION_3D } from '../3d.js';
export const WORLD_VERSION_3D = 'finite-chunks-1';
export const MAX_WORLD_CELLS_3D = 64 ** 3;
export const limits = {
  version: WORLD_VERSION_3D,
  dimension: 64,
  minChunk: 1,
  maxChunks: 64,
  maxCells: MAX_WORLD_CELLS_3D,
} as const;

export function worldGeometry(options: chunks.WorldOptions3D = {}) {
  return chunks.geometry(options, limits);
}
/** Returns an owned, canonical monolithic copy, after validating the complete world. */
export function validateWorldSnapshot(value: chunks.WorldSnapshot3D): VolumeSnapshot {
  return chunks.flatten(value, limits);
}
export class CpuWorld3D {
  readonly width!: number;
  readonly height!: number;
  readonly depth!: number;
  readonly chunkSize!: number;
  #field: StateSpaceField3D;
  constructor(options: chunks.WorldOptions3D = {}) {
    this.#field = chunks.initialize(this, options, limits);
  }
  get tick() {
    return this.#field.tick;
  }
  get grid() {
    return this.#field.grid;
  }
  get energyQ() {
    return this.#field.energyQ;
  }
  sample(x: number, y: number, z: number) {
    return this.#field.sample(x, y, z);
  }
  setCell(x: number, y: number, z: number, material: number, thermal?: number) {
    this.#field.setCell(x, y, z, material, thermal);
  }
  setEnergy(x: number, y: number, z: number, q: number) {
    this.#field.setEnergy(x, y, z, q);
  }
  copyStateInto(target: Parameters<StateSpaceField3D['copyStateInto']>[0]) {
    return this.#field.copyStateInto(target);
  }
  energyLedger() {
    return this.#field.energyLedger();
  }
  energyBalance() {
    return this.#field.energyBalance();
  }
  snapshot() {
    return chunks.partition(this.#field.snapshot(), this, limits.version);
  }
  restore(value: chunks.WorldSnapshot3D) {
    const flat = validateWorldSnapshot(value);
    if (flat.width !== this.width || flat.height !== this.height || flat.depth !== this.depth)
      throw new Error('World geometry differs.');
    this.#field.restore(flat); // Partition can change; the physics cannot.
  }
  queryRegion(request: RegionRequest3D): Region3D {
    return chunks.readRegion(this, this.#field, request);
  }
  step(ticks = 1, options: GpuStepOptions3D = {}): Region3D | undefined {
    const region = chunks.applyEdits(this, ticks, options, limits);
    this.#field.step(ticks);
    return region ? this.queryRegion(region) : undefined;
  }
}
export function createStateSpaceWorld3D(options: chunks.WorldOptions3D = {}) {
  return new CpuWorld3D(options);
}
