/** Mission frames as renderer instances, in the multiphysics builder view's layout.
 * Presentation only: no physics and no DOM. Nothing here feeds back into a turn. */

const IDENTITY = [0, 0, 0, 1];
const COLORS = Object.freeze({
  floor: [0.15, 0.2, 0.26],
  abutment: [0.5, 0.55, 0.6],
  'far-bank': [0.32, 0.62, 0.5],
  deck: [0.72, 0.6, 0.42],
  unit: [0.96, 0.56, 0.24],
  engineer: [0.42, 0.76, 1],
  fluid: [0.22, 0.46, 0.86],
  other: [0.6, 0.6, 0.6],
});
/** The deck joint: as the mission opened, reinforced beyond that, or broken. */
export const JOINT_COLORS = Object.freeze({
  intact: [1, 0.78, 0.25],
  reinforced: [0.35, 0.9, 0.5],
  broken: [1, 0.3, 0.25],
});
const FRACTURE = [1, 0.3, 0.25];
/** One trail dot per body every `TRAIL_STEP` ticks of a forecast or a committed turn. */
const TRAIL_STEP = 5;
const TRAIL_BODIES = Object.freeze(['unit', 'engineer']);

export function jointState(joint, opening = null) {
  if (joint === null || joint === undefined) return 'broken';
  return opening !== null && joint > opening ? 'reinforced' : 'intact';
}

/**
 * `layout` is the builder view's instance layout: `{ floats, max, shape: { box, sphere } }`.
 * The returned `paint(scene, options)` draws the committed `scene` with the moving bodies
 * of `options.frame` in its place, the path of `options.trail` frames as dots, and the joint
 * coloured against `options.openingJoint`. Bounds come from the committed scene alone, so
 * the camera holds still while a turn plays.
 */
export function createScenePainter({ floats, max, shape }) {
  let paints = 0;
  return function paint(scene, { frame = null, trail = null, openingJoint = null } = {}) {
    const instances = new Float32Array(max * floats);
    let count = 0;
    const push = (center, kind, rotation, half, color, alpha = 1) => {
      if (count >= max) throw Error('Mission scene exceeds its instance bound.');
      instances.set([...center, kind, ...rotation, ...half, 0, ...color, alpha], count++ * floats);
    };
    const moved = new Map((frame?.bodies ?? []).map((body) => [body.id, body]));
    const lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    for (const body of scene.bodies) {
      const pose = moved.get(body.id) ?? body,
        color = body.fluid ? COLORS.fluid : (COLORS[body.id] ?? COLORS.other);
      // Fluid samples are drawn at their solid-exclusion radius, as the builder draws them.
      if (body.fluid)
        push(
          pose.center,
          shape.sphere,
          IDENTITY,
          [Math.min(...body.halfExtents), 0, 0],
          color,
          0.9,
        );
      else push(pose.center, shape.box, pose.orientation, body.halfExtents, color);
      if (body.id === 'floor') continue;
      const extent = Math.hypot(...body.halfExtents);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], body.center[k] - extent);
        hi[k] = Math.max(hi[k], body.center[k] + extent);
      }
    }
    // A splice plate on the near bank's face, where the abutment meets the deck.
    const bank = scene.bodies.find((body) => body.id === 'abutment');
    if (bank) {
      const joint = frame ? frame.joint : scene.joint;
      push(
        [
          bank.center[0] + bank.halfExtents[0] + 0.015,
          bank.center[1],
          bank.center[2] + bank.halfExtents[2] + 0.02,
        ],
        shape.box,
        IDENTITY,
        [0.07, bank.halfExtents[1] * 0.8, 0.02],
        JOINT_COLORS[jointState(joint, openingJoint)],
      );
    }
    if (trail?.length) {
      let broken = null;
      for (const [index, step] of trail.entries()) {
        // Where the heavy unit stood on the tick the joint broke.
        if (broken === null && !step.intact) {
          broken = index;
          const unit = step.bodies.find((body) => body.id === 'unit');
          if (unit) push(unit.center, shape.sphere, IDENTITY, [0.04, 0, 0], FRACTURE);
        }
        if ((index + 1) % TRAIL_STEP) continue;
        for (const id of TRAIL_BODIES) {
          const body = step.bodies.find((entry) => entry.id === id);
          if (body) push(body.center, shape.sphere, IDENTITY, [0.016, 0, 0], COLORS[id], 0.75);
        }
      }
    }
    const finite = lo.every(Number.isFinite);
    return {
      identity: `mission:${paints++}`,
      count,
      instances: instances.subarray(0, count * floats),
      bounds: {
        center: finite ? lo.map((value, k) => (value + hi[k]) / 2) : [0, 0, 0],
        radius: finite ? Math.max(1, Math.hypot(...hi.map((value, k) => value - lo[k])) / 2) : 4,
      },
    };
  };
}
