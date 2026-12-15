/** Public finite-world factory. No writable GPU buffers cross this boundary. */
import { checkTiming, openField, bindWorld } from './volume/resident-world.js';
import type { GpuVolume3D } from './volume/3d-gpu-core.js';
import * as world from './volume/world-core.js';
export type * from './volume/world-view.js';

export interface GpuWorld3D extends Omit<GpuVolume3D, 'snapshot' | 'restore' | 'inspectPass'> {
  readonly chunkSize: number;
  snapshot(): Promise<world.WorldSnapshot3D>;
  restore(snapshot: world.WorldSnapshot3D): Promise<void>;
  inspectPass(passIndex: number): Promise<world.WorldSnapshot3D>;
}
export async function createGpuWorld3D(
  options: world.WorldOptions3D & { profiling?: boolean; gpuTiming?: boolean } = {},
): Promise<GpuWorld3D> {
  const { profiling, gpuTiming, ...shape } = options;
  checkTiming(profiling, gpuTiming);
  const g = world.worldGeometry(shape);
  const field = await openField(world.limits, g, options.fillMaterial, { profiling, gpuTiming });
  return bindWorld(field, g, world.limits, {});
}
