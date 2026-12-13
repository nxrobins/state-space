/** M3 and M4 use the same chunk order and edit rules, with distinct bounds and save versions. */
import {
  CpuVolume,
  validateVolumeSnapshot,
  type StateSpaceField3D,
  type VolumeSnapshot,
} from '../3d-core.js';
import { checkedInteger } from '../../validation.js';
import type { GpuStepOptions3D, Region3D, RegionRequest3D, VolumeEdit3D } from './3d-view.js';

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

export type Limits = {
  version: string;
  dimension: number;
  minChunk: number;
  maxChunks: number;
  maxCells: number;
};

export function geometry(options: WorldOptions3D, limits: Limits): WorldGeometry3D {
  const { dimension, minChunk, maxChunks } = limits;
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some(
      (k) => !['width', 'height', 'depth', 'chunkSize', 'fillMaterial'].includes(k),
    )
  )
    throw new Error('Invalid world options.');
  const { width = dimension, height = dimension, depth = dimension, chunkSize = 32 } = options;
  for (const n of [width, height, depth]) checkedInteger(n, 1, dimension, 'world dimension');
  checkedInteger(chunkSize, minChunk, 32, 'chunk size');
  if (
    chunkSize & (chunkSize - 1) ||
    [width, height, depth].some((n) => n % chunkSize) ||
    (width * height * depth) / chunkSize ** 3 > maxChunks
  )
    throw new Error(
      'World requires power-of-two chunks, complete chunks and at most ' + maxChunks + ' chunks.',
    );
  return { width, height, depth, chunkSize };
}

export function partition(
  flat: VolumeSnapshot,
  geometry: WorldGeometry3D,
  version: string,
): WorldSnapshot3D {
  const { width: w, height: h, depth: d, chunkSize: e } = geometry,
    chunks: WorldChunk3D[] = [];
  for (let z = 0; z < d; z += e)
    for (let y = 0; y < h; y += e)
      for (let x = 0; x < w; x += e) {
        const packedCells: number[] = [],
          energyQ: number[] = [];
        for (let cz = z; cz < z + e; cz++)
          for (let cy = y; cy < y + e; cy++)
            for (let cx = x; cx < x + e; cx++) {
              const i = cx + w * (cy + h * cz);
              packedCells.push(flat.packedCells[i]);
              energyQ.push(flat.energyQ[i]);
            }
        chunks.push({ origin: [x, y, z], packedCells, energyQ });
      }
  const { schemaVersion, rulesVersion, materialCatalogHash, tick } = flat;
  return {
    schemaVersion,
    worldVersion: version,
    rulesVersion,
    materialCatalogHash,
    ...geometry,
    tick,
    chunks,
  };
}

export function flatten(value: WorldSnapshot3D, limits: Limits): VolumeSnapshot {
  const keys =
    'chunkSize,chunks,depth,height,materialCatalogHash,rulesVersion,schemaVersion,tick,width,worldVersion';
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).sort().join(',') !== keys ||
    value.worldVersion !== limits.version
  )
    throw new Error('Incompatible world snapshot.');
  for (const n of [value.width, value.height, value.depth, value.chunkSize])
    checkedInteger(n, 1, limits.dimension, 'snapshot dimension');
  const {
    width: w,
    height: h,
    depth: d,
    chunkSize: e,
  } = geometry(
    {
      width: value.width,
      height: value.height,
      depth: value.depth,
      chunkSize: value.chunkSize,
    },
    limits,
  );
  const template = new CpuVolume(1, 1, 1, 0, limits.maxCells).snapshot(),
    packedCells = new Array<number>(w * h * d),
    energyQ = new Array<number>(w * h * d);
  if (!Array.isArray(value.chunks) || value.chunks.length !== (w * h * d) / e ** 3)
    throw new Error('Missing world chunks.');
  let k = 0;
  for (let z = 0; z < d; z += e)
    for (let y = 0; y < h; y += e)
      for (let x = 0; x < w; x += e) {
        const c = value.chunks[k++];
        if (
          !c ||
          Object.keys(c).sort().join(',') !== 'energyQ,origin,packedCells' ||
          !Array.isArray(c.origin) ||
          c.origin.length !== 3 ||
          c.origin[0] !== x ||
          c.origin[1] !== y ||
          c.origin[2] !== z ||
          !Array.isArray(c.packedCells) ||
          !Array.isArray(c.energyQ) ||
          c.packedCells.length !== e ** 3 ||
          c.energyQ.length !== e ** 3
        )
          throw new Error('Invalid or noncanonical world chunk.');
        let j = 0;
        for (let cz = z; cz < z + e; cz++)
          for (let cy = y; cy < y + e; cy++)
            for (let cx = x; cx < x + e; cx++) {
              const i = cx + w * (cy + h * cz);
              packedCells[i] = c.packedCells[j];
              energyQ[i] = c.energyQ[j++];
            }
      }
  const flat = {
    ...template,
    width: w,
    height: h,
    depth: d,
    tick: value.tick,
    schemaVersion: value.schemaVersion,
    rulesVersion: value.rulesVersion,
    materialCatalogHash: value.materialCatalogHash,
    packedCells,
    energyQ,
  };
  validateVolumeSnapshot(flat, limits.maxCells);
  return flat;
}

export function checkedWorldRegion(
  request: RegionRequest3D,
  geometry: WorldGeometry3D,
): RegionRequest3D {
  if (
    !request ||
    !Array.isArray(request.origin) ||
    !Array.isArray(request.size) ||
    request.origin.length !== 3 ||
    request.size.length !== 3
  )
    throw new Error('Region needs three origin and size coordinates.');
  const shape = [geometry.width, geometry.height, geometry.depth],
    origin: number[] = [],
    size: number[] = [];
  for (let i = 0; i < 3; i++) {
    size.push(checkedInteger(request.size[i], 1, shape[i], 'region size'));
    origin.push(checkedInteger(request.origin[i], 0, shape[i] - size[i], 'region origin'));
  }
  checkedInteger(size[0] * size[1] * size[2], 1, 4096, 'region cell count');
  return { origin, size };
}

type World = WorldGeometry3D & Pick<StateSpaceField3D, 'tick' | 'setCell' | 'setEnergy'>;

export function readRegion(
  world: World,
  field: StateSpaceField3D,
  request: RegionRequest3D,
): Region3D {
  const { origin, size } = checkedWorldRegion(request, world),
    grid = new Uint32Array(size[0] * size[1] * size[2]),
    source = field.grid;
  let k = 0;
  for (let z = 0; z < size[2]; z++)
    for (let y = 0; y < size[1]; y++)
      for (let x = 0; x < size[0]; x++)
        grid[k++] =
          source[x + origin[0] + world.width * (y + origin[1] + world.height * (z + origin[2]))];
  return { origin: [...origin], size: [...size], grid, tick: world.tick };
}

// Validate the entire batch before applying any edit to the live world.
export function applyEdits(world: World, ticks: number, options: GpuStepOptions3D, limits: Limits) {
  checkedInteger(ticks, 0, 32, 'world ticks per request');
  checkedInteger(world.tick + ticks, 0, Number.MAX_SAFE_INTEGER, 'end tick');
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some((k) => !['edits', 'region'].includes(k))
  )
    throw new Error('Invalid world step options.');
  const region =
      options.region === undefined ? undefined : checkedWorldRegion(options.region, world),
    edits = options.edits === undefined ? [] : options.edits;
  if (!Array.isArray(edits)) throw new Error('Invalid edits.');
  checkedInteger(edits.length, 0, 64, 'edit count');
  const seen = new Set<number>(),
    seed = new CpuVolume(1, 1, 1, 0, limits.maxCells),
    owned: VolumeEdit3D[] = [];
  for (let k = 0; k < edits.length; k++) {
    const e = edits[k];
    if (!e || typeof e !== 'object') throw new Error('Invalid edit.');
    checkedInteger(e.x, 0, world.width - 1, 'x');
    checkedInteger(e.y, 0, world.height - 1, 'y');
    checkedInteger(e.z, 0, world.depth - 1, 'z');
    const i = e.x + world.width * (e.y + world.height * e.z);
    if (seen.has(i)) throw new Error('Duplicate edit.');
    seen.add(i);
    const keys = Object.keys(e).sort().join(',');
    if ('material' in e) {
      if (!['material,x,y,z', 'material,thermal,x,y,z'].includes(keys))
        throw new Error('Invalid placement.');
      seed.setCell(0, 0, 0, e.material, e.thermal);
    } else {
      if (keys !== 'energyQ,x,y,z') throw new Error('Invalid energy edit.');
      seed.setEnergy(0, 0, 0, e.energyQ);
    }
    owned.push({ ...e });
  }
  for (const e of owned)
    if ('material' in e) world.setCell(e.x, e.y, e.z, e.material, e.thermal);
    else world.setEnergy(e.x, e.y, e.z, e.energyQ);

  return region;
}

/** The dense reference always uses the shipped physics schedule and a global clock. */
export function referenceVolume(
  limits: Limits,
  w: number,
  h: number,
  d: number,
  fill = 0,
): StateSpaceField3D {
  return new CpuVolume(w, h, d, fill, limits.maxCells);
}

/** Initialize only geometry on the public instance. Keep its field in the class's private slot. */
export function initialize(world: WorldGeometry3D, options: WorldOptions3D, limits: Limits) {
  const g = geometry(options, limits);
  Object.assign(world, g);
  const field = referenceVolume(limits, g.width, g.height, g.depth, options.fillMaterial);
  for (const key of Object.keys(g))
    Object.defineProperty(world, key, { writable: false, configurable: false });
  return field;
}
