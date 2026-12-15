/** Run one synthetic permutation in a real tactical branch. Each suite supplies
 * the response under test and its own default actor dimensions. */
import type { TacticalValue } from '../experimental/tactical/tactical-session-view.js';
import {
  createTacticalSessionCore3D,
  type TacticalSimulationFactory3D,
} from '../experimental/tactical/tactical-session-core.js';
import type { GameplayGeometry3D } from '../experimental/gameplay/gameplay-geometry.js';
import type { TickMovement3D } from '../experimental/gameplay/path-journal.js';
import { createTerrainBody3D } from '../experimental/terrain/terrain-body.js';
import { factory, seed, type Spec } from '../experimental/terrain/terrain-motion.fixtures.js';
import { recordComparison } from './comparison.js';

type V = [number, number, number];
export function terrainResponseFixture<T>(
  worldId: string,
  transactionRules: string,
  edge: number,
  response: (before: GameplayGeometry3D, after: GameplayGeometry3D, movement: TickMovement3D) => T,
) {
  let scene = 0;
  async function fixture(terrain = seed(), spec: Spec = {}, capturePaths = true) {
    let context!: T,
      before!: GameplayGeometry3D,
      after!: GameplayGeometry3D,
      movement!: TickMovement3D;
    const s = createTacticalSessionCore3D(
      { worldId, gameRulesVersion: 'fixture-1', terrain, game: { ap: 2 } },
      factory(spec),
      {
        reduceTick: ({ game, beforeQueries, queries, movement: read }) => {
          before = beforeQueries();
          after = queries();
          movement = read();
          context = response(before, after, movement);
          return game;
        },
      },
      async () => {},
    );
    const b = s.branch({ horizonTicks: 1, capturePaths });
    await b.advance(1);
    const commit = s.commit(b);
    recordComparison(`${worldId}-${++scene}`, [terrain, movement, s.snapshot()]);
    return {
      context,
      before,
      after,
      movement,
      s,
      commit,
      body: (minQ: V, sizeQ: V = [edge, edge, edge]) =>
        createTerrainBody3D(before, { minQ, sizeQ }),
    };
  }

  // Apply the same response inside a separate session with the game's policy.
  // The observation above uses fixture-1 so its snapshots keep their own identity.
  function transaction<G extends TacticalValue>(
    terrain: ReturnType<typeof seed>,
    driver: TacticalSimulationFactory3D,
    game: G,
    update: (context: T, game: G) => G,
  ) {
    return createTacticalSessionCore3D(
      { worldId, gameRulesVersion: transactionRules, terrain, game },
      driver,
      {
        requiresPaths: true,
        reduceTick: ({ game, beforeQueries, queries, movement }) =>
          update(response(beforeQueries(), queries(), movement()), game),
      },
      async () => {},
    );
  }

  return { fixture, transaction };
}

export function swapPass(pass: number, ...pairs: [number, number][]): Spec {
  return { swaps: new Map([[pass, pairs]]) };
}
