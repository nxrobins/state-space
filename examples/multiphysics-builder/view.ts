/** Owns canvas, GPU resources and frame scheduling. No physics or session authority. */
import { openSceneView, type ViewCallbacks } from '../shared/scene-view.js';
import { createBuilderRenderer } from './renderer.js';
import { canvasSize } from './presentation.js';

export { checkRuntimeHold } from '../shared/scene-view.js';

export function openBuilderView(canvas: HTMLCanvasElement, options: ViewCallbacks) {
  return openSceneView(
    canvas,
    options,
    createBuilderRenderer,
    canvasSize,
    'The builder needs a browser with WebGPU.',
    (isFallbackAdapter, { info }) => ({ backendInfo: { isFallbackAdapter, vendor: info.vendor } }),
  );
}
export type BuilderView = Awaited<ReturnType<typeof openBuilderView>>;
