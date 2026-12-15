import { expect, test, vi } from 'vitest';
import { recordComparison } from '../../test-support/comparison.js';
import { CpuWorld3D, MAT } from '../world.js';
import { CpuActiveWorld3D } from '../active-world.js';
import { createGpuWorld3D } from '../world-gpu.js';
import { createGpuActiveWorld3D } from '../active-world-gpu.js';
import type { ResidentConfig } from './3d-gpu-core.js';
import type { VolumeSnapshot } from '../3d-core.js';

// Exercise the public adapter with a CPU field in place of a device.
vi.mock('./3d-gpu-core.js', () => ({
  async createResidentVolume(initial: VolumeSnapshot, config: ResidentConfig) {
    const field = config.cpu(initial.width, initial.height, initial.depth);
    config.validate(initial);
    field.restore(initial);
    return Object.assign(field, {
      backendInfo: config,
      inspectPass: field.snapshot,
      queryRegion: vi.fn(),
      inspectLatency: vi.fn(),
      settleLatency: vi.fn(),
      inspectActivity: vi.fn(),
      createRenderer: vi.fn(),
      createGameplay: vi.fn(),
      close: vi.fn(),
    });
  },
}));

test.each([
  [CpuWorld3D, createGpuWorld3D, 'finite-chunks-1', undefined],
  [CpuActiveWorld3D, createGpuActiveWorld3D, 'finite-active-1', true],
] as const)(
  '%s keeps separate storage and replays a repartitioned save',
  async (World, open, version, sparse) => {
    const options = { width: 8, height: 8, depth: 8, chunkSize: 4, fillMaterial: MAT.STONE };
    const cpu = new World(options);
    const other = World === CpuWorld3D ? CpuActiveWorld3D : CpuWorld3D;
    expect(cpu).not.toBeInstanceOf(other);
    expect(() => Reflect.apply(other.prototype.snapshot, cpu, [])).toThrow(TypeError);
    const adapter = await open(options);
    expect(Object.isFrozen(adapter)).toBe(true);
    expect(adapter.backendInfo.sparse).toBe(sparse);
    const initial = await adapter.inspectPass(0);
    expect(initial.worldVersion).toBe(version);
    expect(initial).toEqual(cpu.snapshot());
    cpu.setCell(3, 4, 3, MAT.WATER, 18);
    cpu.setEnergy(4, 4, 4, 1000);
    cpu.step(2);
    const save = cpu.snapshot();
    expect(() =>
      cpu.step(1, {
        edits: [
          { x: 1, y: 1, z: 1, energyQ: 0 },
          { x: 1, y: 1, z: 1, material: MAT.SAND },
        ],
      }),
    ).toThrow('Duplicate edit.');
    expect(cpu.snapshot()).toEqual(save);
    const copy = { grid: new Uint32Array(512), energyQ: new Uint32Array(512) };
    expect(cpu.copyStateInto(copy)).toBe(2);
    expect(copy).toEqual({ grid: cpu.grid, energyQ: cpu.energyQ });
    const wide = new World({ ...options, chunkSize: 8 });
    wide.restore(JSON.parse(JSON.stringify(save)));
    await adapter.restore(wide.snapshot());
    await expect(adapter.step(33)).rejects.toThrow(/world ticks/);
    await expect(adapter.restore({ ...save, worldVersion: 'wrong' })).rejects.toThrow(
      /Incompatible/,
    );
    expect(await adapter.snapshot()).toEqual(save);
    cpu.step();
    await adapter.step();
    const end = await adapter.snapshot();
    expect(end).toEqual(cpu.snapshot());
    recordComparison('chunks-' + version, [
      World.name,
      Object.getOwnPropertyNames(World.prototype),
      Object.getOwnPropertyDescriptors(cpu),
      Object.keys(adapter),
      adapter.backendInfo,
      initial,
      save,
      end,
      copy,
      Object.values(cpu.energyLedger()).map(String),
      Object.values(cpu.energyBalance()).map(String),
    ]);
    adapter.close();
  },
);
