/** Finite, globally clocked 3D worlds. Chunks are storage, never simulation islands. */
import {
  CpuVolume,
  validateVolumeSnapshot as validateFlat,
  type VolumeSnapshot,
  type StateSpaceField3D,
} from '../3d-core.js';
import * as chunks from './chunk-operations.js';
import type { GpuStepOptions3D, Region3D, RegionRequest3D } from './3d-gpu-core.js';
export { MAT, PHASE, MATERIALS_3D, MAX_ENERGY_Q, RULES_VERSION_3D } from '../3d.js';
export const WORLD_VERSION_3D = 'finite-chunks-1';
export const MAX_WORLD_CELLS_3D = 64 ** 3;
const limits = {
  version: WORLD_VERSION_3D,
  dimension: 64,
  minChunk: 1,
  maxChunks: 64,
  maxCells: MAX_WORLD_CELLS_3D,
};

export type WorldOptions3D = {
  width?: number;
  height?: number;
  depth?: number;
  chunkSize?: number;
  fillMaterial?: number;
};
export type WorldGeometry3D = { width: number; height: number; depth: number; chunkSize: number };
export type WorldChunk3D = { origin: number[]; packedCells: number[]; energyQ: number[] };
export type WorldSnapshot3D = {
  schemaVersion: number;
  worldVersion: string;
  rulesVersion: string;
  materialCatalogHash: string;
  width: number;
  height: number;
  depth: number;
  chunkSize: number;
  tick: number;
  chunks: WorldChunk3D[];
};
export function worldGeometry(options: WorldOptions3D = {}): WorldGeometry3D {
  return chunks.geometry(options, limits);
}
/** Internal monolithic oracle uses precisely the shipped volume law and global schedule. */
export const referenceVolume = (w: number, h: number, d: number, fill = 0): StateSpaceField3D =>
  new CpuVolume(w, h, d, fill, MAX_WORLD_CELLS_3D);
export const validateWorldFlat = (value: VolumeSnapshot) => validateFlat(value, MAX_WORLD_CELLS_3D);
export function chunkSnapshot(flat: VolumeSnapshot, geometry: WorldGeometry3D): WorldSnapshot3D {
  return chunks.partition(flat, geometry, limits.version);
}
/** Returns an owned, canonical monolithic copy, after validating the complete world. */
export function validateWorldSnapshot(value: WorldSnapshot3D): VolumeSnapshot {
  return chunks.flatten(value, limits);
}
export function checkedWorldRegion(
  request: RegionRequest3D,
  geometry: WorldGeometry3D,
): RegionRequest3D {
  return chunks.checkedWorldRegion(request, geometry);
}
export class CpuWorld3D {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly chunkSize: number;
  #field: StateSpaceField3D;
  constructor(options: WorldOptions3D = {}) {
    const g = worldGeometry(options);
    this.width = g.width;
    this.height = g.height;
    this.depth = g.depth;
    this.chunkSize = g.chunkSize;
    this.#field = referenceVolume(this.width, this.height, this.depth, options.fillMaterial);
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
    return chunkSnapshot(this.#field.snapshot(), this);
  }
  restore(value: WorldSnapshot3D) {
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
export function createStateSpaceWorld3D(options: WorldOptions3D = {}) {
  return new CpuWorld3D(options);
}
