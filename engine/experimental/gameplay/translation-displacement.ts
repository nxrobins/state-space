/** One-way actor response to the canonical material translation contract. */
import { controlledDisplacement3D } from './controlled-displacement.js';
import {
  gameplayGeometrySource3D,
  type GameplayGeometry3D,
  type GeometryStamp3D,
} from './gameplay-geometry.js';
import { translationMovementSource3D, type TranslationMovement3D } from './translation-paths.js';
import {
  createDisplacementCore3D,
  type DisplacementOptions3D,
  type DisplacementResult3D,
} from '../terrain/terrain-displacement-core.js';
import { DISPLACEMENT_CARRY_LIMITS_3D } from './displacement-carry-options.js';
import type { TerrainBodyState3D } from '../terrain/terrain-body.js';

export const TRANSLATION_DISPLACEMENT_RULES_3D = 'translation-displacement-1';
export const TRANSLATION_DISPLACEMENT_LIMITS_3D = Object.freeze({
  ...DISPLACEMENT_CARRY_LIMITS_3D,
});
type V = [number, number, number];
export type TranslationCarry3D = { pass: number; requestedQ: V; origins: number[] };
export type TranslationDisplacementOptions3D = DisplacementOptions3D & { maxCarryEntries?: number };
export type TranslationDisplacementResult3D = Omit<
  DisplacementResult3D<typeof TRANSLATION_DISPLACEMENT_RULES_3D>,
  'supportFragments'
> & {
  /** Eligible support motion, not realized travel. Only movedQ reports final displacement. */
  carries: TranslationCarry3D[];
};
export interface TranslationDisplacement3D {
  readonly rulesVersion: typeof TRANSLATION_DISPLACEMENT_RULES_3D;
  readonly from: Readonly<GeometryStamp3D>;
  readonly to: Readonly<GeometryStamp3D>;
  resolve(
    body: TerrainBodyState3D,
    options?: TranslationDisplacementOptions3D,
  ): TranslationDisplacementResult3D;
}
export function createTranslationDisplacement3D(
  before: GameplayGeometry3D,
  after: GameplayGeometry3D,
  movement: TranslationMovement3D,
): TranslationDisplacement3D {
  const observed = translationMovementSource3D(movement),
    paths = observed.paths,
    source = gameplayGeometrySource3D(before);
  const complete = paths.status === 'complete',
    controlled = new Set(paths.controlledSources);
  const solver = createDisplacementCore3D(before, after, {
    ...observed,
    rulesVersion: TRANSLATION_DISPLACEMENT_RULES_3D,
    complete,
    members: new Map<number, number>(),
    passes: paths.passes,
    lastPass: paths.stepsObserved - 1,
  });
  return controlledDisplacement3D(solver, source, paths.passes, () => controlled, 'translation');
}
