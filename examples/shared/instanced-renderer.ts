/** One frame in flight. The caller owns the device, shader and scene data. */
type Vector = readonly [number, number, number];
export type SceneCamera = {
  eye: Vector;
  right: Vector;
  up: Vector;
  forward: Vector;
  fovY: number;
  near: number;
  far: number;
};

type Scene = { count: number; identity: string };
type FrameStats = {
  frames: number;
  worst: number;
  times: number[];
  readonly state: 'closed' | 'closing' | 'failed' | 'working' | 'ready';
};

export async function createInstancedRenderer<S extends Scene, Data, Metrics extends object>(
  device: GPUDevice,
  format: GPUTextureFormat,
  config: {
    shader: string;
    fragment: string;
    clear: GPUColor;
    maxInstances: number;
    stride: number;
    history: number;
    invalidTarget: string;
    data(scene: S): Data;
    instances(data: Data): Float32Array;
    cacheKey(scene: S): S | string;
    invalidSize?(color: GPUTexture): boolean;
    drawEmpty: boolean;
    grid?: number[];
    overlay?: {
      fragment: string;
      selected(scene: S): boolean;
      instances(data: Data): Float32Array;
    };
    metrics(stats: FrameStats): Metrics;
  },
) {
  const { overlay } = config;
  const owned: GPUBuffer[] = [],
    buffer = (size: number, usage: GPUBufferUsageFlags) => {
      const b = device.createBuffer({ size, usage });
      owned.push(b);
      return b;
    };
  let flight: Promise<string> | null = null,
    closed = false,
    closing: Promise<void> | null = null,
    failure: string | null = null;
  let cached: S | string | null = null,
    setupScope = true;
  const stats: FrameStats = {
    frames: 0,
    worst: 0,
    times: [] as number[],
    get state() {
      if (closed) return 'closed';
      if (closing) return 'closing';
      if (failure) return 'failed';
      return flight ? 'working' : 'ready';
    },
  };
  device.pushErrorScope('validation');
  try {
    const module = device.createShaderModule({ code: config.shader }),
      info = await module.getCompilationInfo();
    if (info.messages.some((m) => m.type === 'error'))
      throw Error(info.messages.map((m) => m.message).join('\n'));
    const cameraLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    const instanceLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const layout = device.createPipelineLayout({
      bindGroupLayouts: [cameraLayout, instanceLayout],
    });
    const pipeline = (entryPoint: string, outlinePass: boolean) =>
      device.createRenderPipelineAsync({
        layout,
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint, targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: !outlinePass,
          depthCompare: outlinePass ? 'less-equal' : 'less',
        },
      });
    const solid = await pipeline(config.fragment, false),
      outline = overlay ? await pipeline(overlay.fragment, true) : null;
    const uniform = buffer(96, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
      instances = buffer(
        config.maxInstances * config.stride,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      ),
      selection = overlay
        ? buffer(config.stride, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST)
        : null;
    const bind = (layout: GPUBindGroupLayout, resource: GPUBuffer) =>
      device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: resource } }] });
    const cameraBind = bind(cameraLayout, uniform),
      instanceBind = bind(instanceLayout, instances),
      selectionBind = selection ? bind(instanceLayout, selection) : null;
    setupScope = false;
    const error = await device.popErrorScope();
    if (error) throw Error(error.message);
    void device.lost.then((info) => {
      if (!closed) failure = `Device lost: ${info.message}`;
    });
    return Object.assign(config.metrics(stats), {
      async render(
        scene: S,
        camera: SceneCamera,
        color: GPUTexture,
        depth: GPUTexture,
      ): Promise<string> {
        if (closed || closing || flight || failure)
          throw Error(failure ?? 'Renderer unavailable or a frame is already outstanding.');
        const data = config.data(scene);
        if (
          scene.count > config.maxInstances ||
          color.width !== depth.width ||
          color.height !== depth.height ||
          color.format !== format ||
          depth.format !== 'depth32float' ||
          config.invalidSize?.(color)
        )
          throw Error(config.invalidTarget);
        const start = performance.now(),
          bytes = new ArrayBuffer(96),
          tan = Math.tan(camera.fovY / 2);
        new Float32Array(bytes).set([
          ...camera.eye,
          0,
          ...camera.right,
          0,
          ...camera.up,
          0,
          ...camera.forward,
          0,
          (tan * color.width) / color.height,
          tan,
          camera.far / (camera.far - camera.near),
          (-camera.near * camera.far) / (camera.far - camera.near),
        ]);
        if (config.grid) new Uint32Array(bytes).set(config.grid, 20);
        const work = Promise.resolve().then(async () => {
          device.pushErrorScope('validation');
          let error: unknown;
          try {
            device.queue.writeBuffer(uniform, 0, bytes);
            if (cached !== config.cacheKey(scene) && (config.drawEmpty || scene.count)) {
              device.queue.writeBuffer(instances, 0, config.instances(data));
              if (selection && overlay?.selected(scene))
                device.queue.writeBuffer(selection, 0, overlay.instances(data));
            }
            const encoder = device.createCommandEncoder(),
              pass = encoder.beginRenderPass({
                colorAttachments: [
                  {
                    view: color.createView(),
                    clearValue: config.clear,
                    loadOp: 'clear',
                    storeOp: 'store',
                  },
                ],
                depthStencilAttachment: {
                  view: depth.createView(),
                  depthClearValue: 1,
                  depthLoadOp: 'clear',
                  depthStoreOp: 'store',
                },
              });
            pass.setPipeline(solid);
            pass.setBindGroup(0, cameraBind);
            pass.setBindGroup(1, instanceBind);
            if (config.drawEmpty || scene.count) pass.draw(36, scene.count);
            if (outline && selectionBind && overlay?.selected(scene)) {
              pass.setPipeline(outline);
              pass.setBindGroup(1, selectionBind);
              pass.draw(36, 1);
            }
            pass.end();
            device.queue.submit([encoder.finish()]);
          } catch (e) {
            error = e;
          }
          const results = await Promise.allSettled([
            device.popErrorScope(),
            device.queue.onSubmittedWorkDone(),
          ]);
          for (const result of results)
            if (result.status === 'rejected') error ??= result.reason;
            else if (result.value) error ??= Error(result.value.message);
          if (failure) error ??= Error(failure);
          if (error) {
            failure = error instanceof Error ? error.message : 'Render failed.';
            throw Error(failure);
          }
          cached = config.cacheKey(scene);
          stats.frames++;
          const elapsed = performance.now() - start;
          stats.worst = Math.max(stats.worst, elapsed);
          stats.times.push(elapsed);
          if (stats.times.length > config.history) stats.times.shift();
          return scene.identity;
        });
        flight = work;
        try {
          return await work;
        } finally {
          flight = null;
        }
      },
      close() {
        closing ??= (async () => {
          try {
            await flight;
          } catch {
            /* render drained its submission */
          } finally {
            closed = true;
            for (const b of owned) b.destroy();
            cached = null;
          }
        })();
        return closing;
      },
    });
  } catch (error) {
    if (setupScope) await device.popErrorScope().catch(() => {});
    for (const b of owned) b.destroy();
    throw error;
  }
}
