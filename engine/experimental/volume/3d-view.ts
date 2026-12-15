/** Public presentation types contain no native GPU handles. */
import type { TerrainStyleOptions, TerrainStyleSettings } from './terrain-style.js';
export type {
  TerrainStyleOptions,
  TerrainStyleSettings,
  TerrainStyleProfile,
  TerrainStyleColor,
} from './terrain-style.js';
export type TerrainCamera = {
  eye: readonly number[];
  forward: readonly number[];
  right: readonly number[];
  up: readonly number[];
  target?: number;
};
export type TerrainAppearance = 'diagnostic' | 'naturalistic';
/** Reference is the default; cached lighting changes presentation only. */
export type TerrainLightingMode = 'reference' | 'cached';
export interface TerrainRenderer {
  render(camera: TerrainCamera): Promise<void>;
  close(): void;
  setAppearance?(appearance: TerrainAppearance): Promise<void>;
  setLightingMode?(mode: TerrainLightingMode): Promise<void>;
  setHeatDistortion?(enabled: boolean): Promise<void>;
  /** Replaces naturalistic presentation settings; diagnostic rendering ignores them. */
  setStyle?(options: TerrainStyleOptions): Promise<void>;
  inspectStyle?(): Promise<TerrainStyleSettings>;
  inspectMesh?(): Promise<{ faces: number[][]; rebuilt: number[]; meshDispatch?: number[] }>;
}

export type LatencyRecord = {
  id: number;
  kind: 'step' | 'render' | 'gameplay';
  tick: number;
  cpu: Record<string, number>;
  gpu: {
    status: 'pending' | 'complete' | 'disabled' | 'unsupported' | 'busy' | 'error';
    ms: Record<string, number>;
    error?: string;
  };
};
export type LatencySnapshot = {
  enabled: boolean;
  gpuTimingRequested: boolean;
  gpuTimestamps: boolean;
  capacity: number;
  records: LatencyRecord[];
};

export type RegionRequest3D = { origin: readonly number[]; size: readonly number[] };
export type Region3D = { origin: number[]; size: number[]; grid: Uint32Array; tick: number };
export type VolumeEdit3D = { x: number; y: number; z: number } & (
  { material: number; thermal?: number } | { energyQ: number }
);
export type GpuStepOptions3D = { edits?: readonly VolumeEdit3D[]; region?: RegionRequest3D };
