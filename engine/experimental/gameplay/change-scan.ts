/** Ordered endpoint changes. Callers own validation, work boundaries and support solves. */
import { PHASE_SHIFT } from '../../generated/materials.js';
import { temperatureQ } from '../../thermal.js';
import { ANCHOR_3D } from '../structural-mechanics.js';
import type { StructuralSnapshot3D } from '../structural/structural-world-core.js';

export type ChangedCells3D = {
  mode: 'unchanged' | 'runs' | 'bounds';
  count: number;
  /** Integer cell coordinates, minimum inclusive / maximum exclusive. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  /** [global x-major start, number of cells]; empty on overflow, never truncated. */
  runs: [number, number][];
  requiresFullRead: boolean;
};
type Block = Pick<
  StructuralSnapshot3D,
  'width' | 'height' | 'packedCells' | 'energyQ' | 'structure'
>;
type Hold = { id: string; expiresAtTick: number; cells: number[] };
type Support = Record<'distances' | 'loads' | 'capacities' | 'reactions', ArrayLike<number>>;

function holdCells(holds: readonly Hold[]) {
  if (!holds.length) return null;
  const cells = new Map<number, Hold>();
  for (const hold of holds) for (const i of hold.cells) cells.set(i, hold);
  return cells;
}

export function emptyChanges3D(): ChangedCells3D {
  return { mode: 'unchanged', count: 0, bounds: null, runs: [], requiresFullRead: false };
}

/** Visit cells in ascending index order. The reactive packed channel, when present,
 * spends from the same budget before the material channel. */
export function createChangeScan3D(
  a: Block,
  b: Block,
  beforeHolds: readonly Hold[],
  afterHolds: readonly Hold[],
  cold: Uint32Array,
  budget: { remaining: number },
  packed?: ChangedCells3D,
) {
  const h0 = holdCells(beforeHolds),
    h1 = holdCells(afterHolds);
  const channels = {
    material: emptyChanges3D(),
    phase: emptyChanges3D(),
    energy: emptyChanges3D(),
    temperature: emptyChanges3D(),
    structure: emptyChanges3D(),
    constraints: emptyChanges3D(),
    support: emptyChanges3D(),
  };
  function add(result: ChangedCells3D, i: number) {
    const x = i % a.width,
      y = Math.floor(i / a.width) % a.height,
      z = Math.floor(i / (a.width * a.height));
    result.count++;
    if (!result.bounds) result.bounds = { min: [x, y, z], max: [x + 1, y + 1, z + 1] };
    else {
      const { min, max } = result.bounds;
      min[0] = Math.min(min[0], x);
      min[1] = Math.min(min[1], y);
      min[2] = Math.min(min[2], z);
      max[0] = Math.max(max[0], x + 1);
      max[1] = Math.max(max[1], y + 1);
      max[2] = Math.max(max[2], z + 1);
    }
    if (result.requiresFullRead) return;
    const last = result.runs[result.runs.length - 1];
    if (last && last[0] + last[1] === i) {
      last[1]++;
      return;
    }
    if (budget.remaining === 0) {
      result.mode = 'bounds';
      result.requiresFullRead = true;
      result.runs = [];
      return;
    }
    // Do not recycle discarded runs: the budget also bounds cumulative allocation.
    budget.remaining--;
    result.mode = 'runs';
    result.runs.push([i, 1]);
  }
  let supportChanged = false;
  return {
    channels,
    // Report whether any range so far changed inputs to the global solve.
    cells(start: number, end: number) {
      for (let i = start; i < end; i++) {
        const va = a.packedCells[i],
          vb = b.packedCells[i],
          qa = a.energyQ[i],
          qb = b.energyQ[i],
          sa = a.structure[i],
          sb = b.structure[i];
        if (!h0 && !h1 && va === vb && qa === qb && sa === sb) continue;
        if (packed && va !== vb) add(packed, i);
        if ((va & 255) !== (vb & 255)) add(channels.material, i);
        if (((va >>> PHASE_SHIFT) & 15) !== ((vb >>> PHASE_SHIFT) & 15)) add(channels.phase, i);
        if (qa !== qb) add(channels.energy, i);
        if ((va !== vb || qa !== qb) && temperatureQ(va, qa, cold) !== temperatureQ(vb, qb, cold))
          add(channels.temperature, i);
        if (sa !== sb) add(channels.structure, i);
        const ha = h0?.get(i),
          hb = h1?.get(i);
        if (ha?.id !== hb?.id || ha?.expiresAtTick !== hb?.expiresAtTick)
          add(channels.constraints, i);
        const anchoredA = sa | (ha ? ANCHOR_3D : 0),
          anchoredB = sb | (hb ? ANCHOR_3D : 0);
        if (va !== vb || qa !== qb || anchoredA !== anchoredB) supportChanged = true;
      }
      return supportChanged;
    },
    support(start: number, end: number, pa: Support, pb: Support) {
      for (let i = start; i < end; i++)
        if (
          pa.distances[i] !== pb.distances[i] ||
          pa.loads[i] !== pb.loads[i] ||
          pa.capacities[i] !== pb.capacities[i] ||
          pa.reactions[i] !== pb.reactions[i]
        )
          add(channels.support, i);
    },
  };
}
