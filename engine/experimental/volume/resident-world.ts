/** Only the versioned envelope crosses the resident field boundary. */
import { checkedInteger } from '../../validation.js';
import { validateVolumeSnapshot, type VolumeSnapshot } from '../3d-core.js';
import {
  createResidentVolume,
  type GpuVolume3D,
  type ResidentConfig,
  type GpuStepOptions3D,
} from './3d-gpu-core.js';
import * as chunks from './chunk-operations.js';

export function checkTiming(profiling?: boolean, gpuTiming?: boolean) {
  if (profiling !== undefined && typeof profiling !== 'boolean')
    throw new Error('Invalid profiling option.');
  if (gpuTiming !== undefined && typeof gpuTiming !== 'boolean')
    throw new Error('Invalid GPU timing option.');
}

export function openField(
  limits: chunks.Limits,
  g: chunks.WorldGeometry3D,
  fill: number | undefined,
  options: Omit<ResidentConfig, 'chunkSize' | 'cpu' | 'validate'>,
) {
  const cpu = (w: number, h: number, d: number, material = 0) =>
    chunks.referenceVolume(limits, w, h, d, material);
  return createResidentVolume(cpu(g.width, g.height, g.depth, fill).snapshot(), {
    chunkSize: g.chunkSize,
    ...options,
    cpu,
    validate: (value) => validateVolumeSnapshot(value, limits.maxCells),
  });
}

export function bindWorld<T extends object>(
  field: GpuVolume3D,
  g: chunks.WorldGeometry3D,
  limits: chunks.Limits,
  mode: T,
) {
  const chunkSnapshot = (flat: VolumeSnapshot) => chunks.partition(flat, g, limits.version);
  // Keep one spread before the getter to preserve key order across runtimes.
  const properties = { ...g, ...mode };
  return Object.freeze({
    ...properties,
    get tick() {
      return field.tick;
    },
    backendInfo: field.backendInfo,
    step: async (ticks = 1, options: GpuStepOptions3D = {}) => {
      checkedInteger(ticks, 0, 32, 'world ticks per request');
      return field.step(ticks, options);
    },
    queryRegion: field.queryRegion.bind(field),
    sample: field.sample.bind(field),
    setCell: field.setCell.bind(field),
    setEnergy: field.setEnergy.bind(field),
    energyBalance: field.energyBalance.bind(field),
    snapshot: async () => chunkSnapshot(await field.snapshot()),
    restore: async (value: chunks.WorldSnapshot3D) => {
      const flat = chunks.flatten(value, limits);
      await field.restore(flat);
    },
    inspectPass: async (index: number) => chunkSnapshot(await field.inspectPass(index)),
    inspectLatency: field.inspectLatency.bind(field),
    settleLatency: field.settleLatency.bind(field),
    inspectActivity: field.inspectActivity.bind(field),
    createRenderer: field.createRenderer.bind(field),
    createGameplay: field.createGameplay.bind(field),
    close: field.close.bind(field),
  });
}
