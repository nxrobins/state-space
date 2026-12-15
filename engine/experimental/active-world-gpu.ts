/** M4 resident worlds. Dense execution is an exact diagnostic reference. */
import { checkedInteger } from '../validation.js';
export type { Activity3D } from './volume/3d-gpu-core.js';
import { checkTiming, openField, bindWorld } from './volume/resident-world.js';
import type { GpuVolume3D } from './volume/3d-gpu-core.js';
import * as world from './volume/active-world-core.js';
export type * from './volume/world-view.js';

export type ActiveGpuWorldOptions3D = world.ActiveWorldOptions3D & {
  execution?: 'dense' | 'sparse';
  activityReadbackInterval?: number;
  profiling?: boolean;
  gpuTiming?: boolean;
};
export interface GpuActiveWorld3D extends Omit<
  GpuVolume3D,
  'snapshot' | 'restore' | 'inspectPass'
> {
  readonly chunkSize: number;
  readonly execution: 'dense' | 'sparse';
  snapshot(): Promise<world.ActiveWorldSnapshot3D>;
  restore(snapshot: world.ActiveWorldSnapshot3D): Promise<void>;
  inspectPass(index: number): Promise<world.ActiveWorldSnapshot3D>;
}
export async function createGpuActiveWorld3D(
  options: ActiveGpuWorldOptions3D = {},
): Promise<GpuActiveWorld3D> {
  const {
    execution = 'sparse',
    activityReadbackInterval = 0,
    profiling,
    gpuTiming,
    ...shape
  } = options;
  if (!['dense', 'sparse'].includes(execution)) throw new Error('Invalid world execution mode.');
  checkTiming(profiling, gpuTiming);
  checkedInteger(activityReadbackInterval, 0, 3600, 'activity readback interval');
  const g = world.activeWorldGeometry(shape);
  const field = await openField(world.limits, g, shape.fillMaterial, {
    sparse: execution === 'sparse',
    activityReadbackInterval,
    profiling,
    gpuTiming,
  });
  return bindWorld(field, g, world.limits, { execution });
}
