/** Owns canvas, GPU resources and frame scheduling. No physics or session authority. */
import { openSceneView, type ViewCallbacks } from '../shared/scene-view.js';
import { createChamberRenderer } from './renderer.js';
import { canvasSize } from './presentation.js';

export { checkRuntimeHold } from '../shared/scene-view.js';

export function openChamberView(canvas: HTMLCanvasElement, options: ViewCallbacks) {
  return openSceneView(
    canvas,
    options,
    createChamberRenderer,
    canvasSize,
    'This chamber needs a browser with WebGPU.',
    () => ({}),
  );
}
