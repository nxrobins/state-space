/** M4 dense CPU oracle and snapshot envelope. Sparse GPU metadata is derived, never saved. */
import {
  CpuVolume,
  validateVolumeSnapshot as validateFlat,
  type VolumeSnapshot,
  type StateSpaceField3D,
} from '../3d-core.js';
import * as chunks from './chunk-operations.js';
import type { GpuStepOptions3D, Region3D, RegionRequest3D } from './3d-gpu-core.js';
export { MAT, PHASE, MATERIALS_3D, MAX_ENERGY_Q, RULES_VERSION_3D } from '../3d.js';
export const ACTIVE_WORLD_VERSION_3D = 'finite-active-1';
export const MAX_ACTIVE_WORLD_CELLS_3D = 128 ** 3;
const limits = {
  version: ACTIVE_WORLD_VERSION_3D,
  dimension: 128,
  minChunk: 4,
  maxChunks: 512,
  maxCells: MAX_ACTIVE_WORLD_CELLS_3D,
};

export type ActiveWorldOptions3D = {
  width?: number;
  height?: number;
  depth?: number;
  chunkSize?: number;
  fillMaterial?: number;
};
export type ActiveWorldGeometry3D = {
  width: number;
  height: number;
  depth: number;
  chunkSize: number;
};
export type ActiveWorldChunk3D = { origin: number[]; packedCells: number[]; energyQ: number[] };
export type ActiveWorldSnapshot3D = {
  schemaVersion: number;
  worldVersion: string;
  rulesVersion: string;
  materialCatalogHash: string;
  width: number;
  height: number;
  depth: number;
  chunkSize: number;
  tick: number;
  chunks: ActiveWorldChunk3D[];
};
export function activeWorldGeometry(options: ActiveWorldOptions3D = {}): ActiveWorldGeometry3D {
  return chunks.geometry(options, limits);
}
/** Internal monolithic oracle uses precisely the shipped volume law and global schedule. */
export const activeReferenceVolume = (
  w: number,
  h: number,
  d: number,
  fill = 0,
): StateSpaceField3D => new CpuVolume(w, h, d, fill, MAX_ACTIVE_WORLD_CELLS_3D);
export const validateActiveWorldFlat = (value: VolumeSnapshot) =>
  validateFlat(value, MAX_ACTIVE_WORLD_CELLS_3D);
export function activeChunkSnapshot(
  flat: VolumeSnapshot,
  geometry: ActiveWorldGeometry3D,
): ActiveWorldSnapshot3D {
  return chunks.partition(flat, geometry, limits.version);
}
/** Returns an owned, canonical monolithic copy, after validating the complete world. */
export function validateActiveWorldSnapshot(value: ActiveWorldSnapshot3D): VolumeSnapshot {
  return chunks.flatten(value, limits);
}
export function checkedActiveWorldRegion(
  request: RegionRequest3D,
  geometry: ActiveWorldGeometry3D,
): RegionRequest3D {
  return chunks.checkedWorldRegion(request, geometry);
}
export class CpuActiveWorld3D {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly chunkSize: number;
  #field: StateSpaceField3D;
  constructor(options: ActiveWorldOptions3D = {}) {
    const g = activeWorldGeometry(options);
    this.width = g.width;
    this.height = g.height;
    this.depth = g.depth;
    this.chunkSize = g.chunkSize;
    this.#field = activeReferenceVolume(this.width, this.height, this.depth, options.fillMaterial);
    for (const k of ['width', 'height', 'depth', 'chunkSize'])
      Object.defineProperty(this, k, { writable: false, configurable: false });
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
    return activeChunkSnapshot(this.#field.snapshot(), this);
  }
  restore(value: ActiveWorldSnapshot3D) {
    const flat = validateActiveWorldSnapshot(value);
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
export function createStateSpaceActiveWorld3D(options: ActiveWorldOptions3D = {}) {
  return new CpuActiveWorld3D(options);
}
