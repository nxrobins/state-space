import type { TacticalWorkerQuery3D } from '../experimental/tactical/tactical-worker-queries.js';
import type { GameplayGeometry3D } from '../experimental/gameplay/gameplay-geometry.js';

/** The preview moves the same cell one column to the right. */
export function queryFixture(left: number, right: number) {
  const body = { minQ: [left, 0, 1024], maxQ: [right, 1024, 2048] } as const;
  const solid = { minQ: [left, 1024, 1024], maxQ: [right, 2048, 2048] } as const;
  const fit: TacticalWorkerQuery3D = { kind: 'fit', request: { box: solid } };
  const all: TacticalWorkerQuery3D[] = [
    fit,
    { kind: 'support', request: { box: body, maxDropQ: 2048 } },
    { kind: 'raycast', request: { fromQ: [512, 1536, 1536], toQ: [3584, 1536, 1536] } },
    { kind: 'sweep', request: { box: body, deltaQ: [0, 2048, 0] } },
    { kind: 'exposure', request: { box: { minQ: [0, 0, 0], maxQ: [4096, 4096, 4096] } } },
  ];
  return { fit, all, body, solid };
}

export function oversizedSupport(view: GameplayGeometry3D): GameplayGeometry3D {
  return {
    ...view,
    support(request) {
      const result = view.support(request);
      return { ...result, surfaces: Array.from({ length: 6000 }, () => result.surfaces[0]) };
    },
  };
}

// Call public geometry methods directly to check the serialized worker answers.
export function direct(view: GameplayGeometry3D, item: TacticalWorkerQuery3D) {
  switch (item.kind) {
    case 'fit':
      return view.fit(item.request);
    case 'support':
      return view.support(item.request);
    case 'raycast':
      return view.raycast(item.request);
    case 'sweep':
      return view.sweep(item.request);
    case 'exposure':
      return view.exposure(item.request);
  }
}
