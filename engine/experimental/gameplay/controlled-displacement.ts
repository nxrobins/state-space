/** One-way carry from a controlled path. The adapter chooses which origins
 * are controlled on each pass. Contacts and work accounting stay in the solver. */
import { GEOMETRY_SCALE_3D as Q } from './geometry-kernel.js';
import type { KinematicBody3D, BodyVector3D as V } from './body-kernel.js';
import {
  readDisplacementCarryOptions3D,
  type DisplacementCarryOptions3D,
} from './displacement-carry-options.js';
import {
  forwardDisplacementTrace3D,
  solidDisplacementCell3D,
  type DisplacementCellSource3D,
  type DisplacementCore3D,
} from './displacement-kernel.js';

export function controlledDisplacement3D<R extends string, S, B extends KinematicBody3D>(
  solver: DisplacementCore3D<R, S, B>,
  source: DisplacementCellSource3D,
  passes: readonly { delta: Readonly<V> }[],
  controlledAt: (pass: number) => ReadonlySet<number>,
  kind: 'translation' | 'displacement',
) {
  const [width, height, depth] = source.shape;
  return Object.freeze({
    rulesVersion: solver.rulesVersion,
    from: solver.from,
    to: solver.to,
    resolve(input: B, request: DisplacementCarryOptions3D = {}) {
      const { maximum, common } = readDisplacementCarryOptions3D(request, kind),
        carries: { pass: number; requestedQ: V; origins: number[] }[] = [];
      let entries = 0;
      const result = solver.resolve(input, common, (pass, body, positions, spend): V | null => {
        if (pass.index === 0 && !body.grounded) return [0, 0, 0];
        const feet = body.minQ[1] + body.sizeQ[1];
        // Only exact upper faces support a body at a completed voxel boundary.
        if (feet % Q !== 0 || feet >= height * Q || feet < 0) return [0, 0, 0];
        const y = feet / Q,
          origins: number[] = [],
          controlled = controlledAt(pass.index);
        let fixed = false;
        const loX = Math.max(0, Math.floor(body.minQ[0] / Q)),
          hiX = Math.min(width - 1, Math.ceil((body.minQ[0] + body.sizeQ[0]) / Q) - 1);
        const loZ = Math.max(0, Math.floor(body.minQ[2] / Q)),
          hiZ = Math.min(depth - 1, Math.ceil((body.minQ[2] + body.sizeQ[2]) / Q) - 1);
        for (let z = loZ; z <= hiZ; z++)
          for (let x = loX; x <= hiX; x++) {
            if (!spend()) return null;
            const i = x + width * (y + height * z),
              origin = positions.get(i) ?? i;
            if (!solidDisplacementCell3D(source.at(origin).packed)) continue;
            if (!controlled.has(origin)) fixed = true;
            else origins.push(origin);
          }
        if (fixed || !origins.length) return [0, 0, 0];
        if (entries + 1 + origins.length > maximum || !spend()) return null;
        const delta = passes[pass.index].delta.map((v) => v * Q) as V;
        origins.sort((a, b) => a - b);
        entries += 1 + origins.length;
        carries.push({ pass: pass.index, requestedQ: [...delta], origins });
        return delta;
      });
      const { supportFragments: _fragments, ...response } = result;
      const translated = { ...response, carries: result.status === 'incomplete' ? [] : carries };
      forwardDisplacementTrace3D(result, translated);
      return translated;
    },
  });
}
