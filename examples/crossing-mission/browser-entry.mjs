/** Browser entry for the crossing mission page. It supplies what only a browser has: the
 * module Worker, the multiphysics builder's WebGPU view, animation frames and downloads. */
import {
  INSTANCE_FLOATS,
  MAX_INSTANCES,
  SHAPE,
  orbitCamera,
} from '../multiphysics-builder/presentation.js';
import { checkRuntimeHold, openBuilderView } from '../multiphysics-builder/view.js';
import { startMissionPage } from './page.mjs';

const missionApp = startMissionPage({
  document,
  checkHold: checkRuntimeHold,
  createWorker: () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
  async openView(canvas, options) {
    if (!navigator.gpu) throw Error('This browser has no WebGPU.');
    return openBuilderView(canvas, options);
  },
  layout: { floats: INSTANCE_FLOATS, max: MAX_INSTANCES, shape: SHAPE },
  orbitCamera,
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (id) => cancelAnimationFrame(id),
  download(name, text) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  },
});
Object.assign(window, { missionApp });
