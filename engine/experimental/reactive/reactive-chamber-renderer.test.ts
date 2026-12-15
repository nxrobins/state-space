import { openChamberView } from '../../../examples/reactive-chamber/view.js';
import { openBuilderView } from '../../../examples/multiphysics-builder/view.js';
import {
  orbitCamera as builderCamera,
  type BuilderScene,
} from '../../../examples/multiphysics-builder/presentation.js';
import { recordComparison } from '../../test-support/comparison.js';
import { afterEach, expect, test, vi } from 'vitest';
import { createChamber } from '../../../examples/reactive-chamber/scenario.js';
import { prepareScene, orbitCamera } from '../../../examples/reactive-chamber/presentation.js';
import { createChamberRenderer } from '../../../examples/reactive-chamber/renderer.js';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fakeDevice(complete: () => Promise<void>, events?: unknown[]) {
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 1, COPY_DST: 2, STORAGE: 4 });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1 });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1 });
  const log =
    (event: string) =>
    (...args: unknown[]) => {
      events?.push([event, ...args]);
    };
  return {
    pushErrorScope: log('scope'),
    popErrorScope: async () => null,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async ({ fragment }: GPURenderPipelineDescriptor) =>
      fragment?.entryPoint,
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy: log('free buffer') }),
    createBindGroup: () => ({}),
    lost: new Promise(() => {}),
    addEventListener() {},
    destroy: log('free device'),
    createTexture: ({ size, format }: GPUTextureDescriptor) => {
      const [width, height] = size as number[];
      return { width, height, format, createView: () => ({}), destroy: log('free depth') };
    },
    queue: {
      writeBuffer(buffer: GPUBuffer, offset: number, data: Float32Array | ArrayBuffer) {
        events?.push([
          buffer.size,
          offset,
          data instanceof ArrayBuffer ? Array.from(new Uint32Array(data)) : Array.from(data),
        ]);
      },
      submit: log('submit'),
      onSubmittedWorkDone: complete,
    },
    createCommandEncoder: () => ({
      beginRenderPass: (targets: GPURenderPassDescriptor) => {
        events?.push(targets);
        return { setPipeline: log('pipeline'), setBindGroup() {}, draw: log('draw'), end() {} };
      },
      finish: () => ({}),
    }),
  } as unknown as GPUDevice;
}

test('worst completed frame survives eviction from the bounded timing history', async () => {
  let now = 0,
    duration = 30;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  // Only GPU completion is simulated; execute the renderer's real timing and history path.
  const device = fakeDevice(async () => {
    now += duration;
  });
  const { registry, session } = await createChamber('collapse');
  const scene = prepareScene(registry, session.snapshot()),
    camera = orbitCamera(-0.65, 0.42, 16);
  const color = {
    width: 640,
    height: 400,
    format: 'rgba8unorm',
    createView: () => ({}),
  } as unknown as GPUTexture;
  const depth = { ...color, format: 'depth32float' } as GPUTexture;
  const renderer = await createChamberRenderer(device, 'rgba8unorm');
  try {
    await renderer.render(scene, camera, color, depth);
    duration = 1;
    for (let i = 0; i < 256; i++) await renderer.render(scene, camera, color, depth);
    expect(renderer.frameCount).toBe(257);
    expect(renderer.timings).toHaveLength(256);
    expect(Math.max(...renderer.timings)).toBe(1);
    expect(renderer.worstFrameMs).toBe(30);
    duration = 40;
    await renderer.render(scene, camera, color, depth);
    expect(renderer.worstFrameMs).toBe(40);
  } finally {
    await renderer.close();
  }
});

test.each(['chamber', 'builder'])(
  '%s view retains its uploads, camera and close order',
  async (app) => {
    const events: unknown[] = [];
    const complete = vi.fn(async () => {});
    const device = fakeDevice(complete, events);
    const info = { vendor: 'fixture', isFallbackAdapter: false };
    const requestAdapter = vi.fn(async () => ({ info, requestDevice: async () => device }));
    vi.stubGlobal('navigator', {
      gpu: { requestAdapter, getPreferredCanvasFormat: () => 'rgba8unorm' },
    });
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {
          events.push('disconnect');
        }
      },
    );
    vi.stubGlobal('requestAnimationFrame', (draw: () => void) => {
      queueMicrotask(draw);
      return 1;
    });
    const canvas = {
      getBoundingClientRect: () => ({ width: 640, height: 400 }),
      getContext: () => ({
        configure() {},
        getCurrentTexture: () => ({
          width: 640,
          height: 400,
          format: 'rgba8unorm',
          createView: () => ({}),
        }),
        unconfigure: () => events.push('unconfigure'),
      }),
    } as unknown as HTMLCanvasElement;
    const hooks = { onPaint: vi.fn(), onError: vi.fn() };
    const open = app === 'chamber' ? openChamberView : openBuilderView;
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ blockRecovery: true }) }));
    await expect(open(canvas, hooks)).rejects.toThrow(/incident review/);
    expect(requestAdapter).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', async () => ({ status: 404 }));
    info.isFallbackAdapter = true;
    await expect(open(canvas, hooks)).rejects.toThrow(/native GPU/);
    info.isFallbackAdapter = false;
    if (app === 'chamber') {
      const { registry, session } = await createChamber('collapse');
      const view = await openChamberView(canvas, hooks),
        camera = orbitCamera();
      const first = prepareScene(registry, session.snapshot());
      for (const scene of [first, first, prepareScene(registry, session.snapshot(), [1, 1, 1])]) {
        view.present(scene, camera);
        await view.painted();
        expect(view.displayed?.scene).toBe(scene);
        expect(view.displayed?.camera).not.toBe(camera);
      }
      expect(view.renderer.state).toBe('ready');
      expect(hooks.onError).not.toHaveBeenCalled();
      complete.mockRejectedValueOnce(Error('submit failed'));
      view.present(first, camera);
      await expect(view.painted()).rejects.toThrow('submit failed');
      expect(view.renderer.state).toBe('failed');
      expect(hooks.onError).toHaveBeenCalledWith('submit failed');
      await view.close();
      expect(view.renderer.state).toBe('closed');
    } else {
      const view = await openBuilderView(canvas, hooks);
      expect(view.backendInfo).toEqual(info);
      const scene: BuilderScene = {
        count: 1,
        identity: 'one',
        instances: new Float32Array(16),
        bounds: { center: [0, 0, 0], radius: 1 },
      };
      for (const data of [scene, { ...scene }, { ...scene, count: 0, identity: 'empty' }]) {
        view.present(data, builderCamera(0, 0, 1, data.bounds));
        await view.painted();
      }
      expect(view.renderer.timings).toHaveLength(3);
      view.renderer.resetTimings();
      expect(view.renderer.timings).toEqual([]);
      expect(hooks.onError).not.toHaveBeenCalled();
      const close = view.close();
      expect(view.close()).toBe(close);
      await close;
    }
    const writes = events.filter((e) => Array.isArray(e) && typeof e[0] === 'number');
    expect(writes).toHaveLength(app === 'chamber' ? 8 : 4);
    expect(hooks.onPaint).toHaveBeenCalledTimes(3);
    expect(events.slice(-2)).toEqual(['unconfigure', ['free device']]);
    recordComparison(`render-${app}`, events);
  },
);
