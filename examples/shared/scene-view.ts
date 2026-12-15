/** Canvas ownership for the example clients. One device and at most one outstanding frame. */
import type { SceneCamera } from './instanced-renderer.js';
import { createFramePump } from './frame-pump.js';

export type ViewCallbacks = { onPaint(): void; onError(error: string): void };

export async function checkRuntimeHold() {
  const response = await fetch('../verification/safety-hold.json', {
    cache: 'no-store',
    signal: AbortSignal.timeout(2000),
  });
  if (response.status === 404) return;
  if (!response.ok) throw Error('Could not check the local runtime hold.');
  const hold = await response.json();
  if (
    !hold ||
    typeof hold !== 'object' ||
    Array.isArray(hold) ||
    (Object.hasOwn(hold, 'blockRecovery') && hold.blockRecovery !== false)
  )
    throw Error('Runtime verification is held for incident review.');
}

type Renderer<Scene> = {
  render(scene: Scene, camera: SceneCamera, color: GPUTexture, depth: GPUTexture): Promise<string>;
  close(): Promise<void>;
};

export async function openSceneView<Scene, R extends object, Info extends object>(
  canvas: HTMLCanvasElement,
  options: ViewCallbacks,
  createRenderer: (device: GPUDevice, format: GPUTextureFormat) => Promise<R & Renderer<Scene>>,
  canvasSize: (width: number, height: number, ratio: number) => { width: number; height: number },
  unsupported: string,
  details: (isFallbackAdapter: false, adapter: GPUAdapter) => Info,
) {
  await checkRuntimeHold();
  if (!navigator.gpu) throw Error(unsupported);
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' });
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('A native GPU adapter is required.');
  const device = await adapter.requestDevice();
  let renderer: (R & Renderer<Scene>) | null = null;
  let context: GPUCanvasContext | null = null;
  try {
    const format = navigator.gpu.getPreferredCanvasFormat();
    renderer = await createRenderer(device, format);
    const ownedRenderer = renderer;
    context = canvas.getContext('webgpu');
    if (!context) throw Error('WebGPU canvas unavailable.');
    context.configure({ device, format, alphaMode: 'opaque' });
    const ownedContext = context;
    type Frame = { scene: Scene; camera: SceneCamera };
    let depth: GPUTexture | null = null,
      closing: Promise<void> | null = null,
      latest: Frame | null = null,
      displayed: Frame | null = null;
    const pump = createFramePump({
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (id) => cancelAnimationFrame(id),
      guard: async () => {},
      onError: options.onError,
      async draw() {
        if (!latest) return;
        const captured = latest,
          rect = canvas.getBoundingClientRect(),
          { width, height } = canvasSize(rect.width, rect.height, devicePixelRatio);
        if (!depth || canvas.width !== width || canvas.height !== height) {
          depth?.destroy();
          canvas.width = width;
          canvas.height = height;
          depth = device.createTexture({
            size: [width, height],
            format: 'depth32float',
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
        }
        await ownedRenderer.render(
          captured.scene,
          captured.camera,
          ownedContext.getCurrentTexture(),
          depth,
        );
        displayed = captured;
        options.onPaint();
      },
    });
    const resize = new ResizeObserver(() => pump.invalidate());
    resize.observe(canvas);
    const fail = (message: string) => {
      if (!closing) options.onError(message);
    };
    void device.lost.then((info) => fail(`Device lost: ${info.message}`));
    device.addEventListener('uncapturederror', (event) => fail(event.error.message));
    return {
      renderer: ownedRenderer,
      ...details(adapter.info.isFallbackAdapter, adapter),
      get displayed() {
        return displayed;
      },
      present(scene: Scene, camera: SceneCamera) {
        if (closing) return;
        latest = { scene, camera: structuredClone(camera) };
        pump.invalidate();
      },
      painted: pump.settled,
      close() {
        if (closing) return closing;
        resize.disconnect();
        closing = (async () => {
          try {
            await pump.close();
            await ownedRenderer.close();
          } finally {
            depth?.destroy();
            ownedContext.unconfigure();
            device.destroy();
            latest = displayed = null;
          }
        })();
        return closing;
      },
    };
  } catch (error) {
    try {
      await renderer?.close();
    } finally {
      context?.unconfigure();
      device.destroy();
    }
    throw error;
  }
}
