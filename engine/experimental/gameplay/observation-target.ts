import type { TacticalRevision3D } from '../tactical/tactical-session-view.js';

export type ChangeTarget3D =
  | { kind: 'committed'; revision: Readonly<TacticalRevision3D> }
  | {
      kind: 'preview';
      base: Readonly<TacticalRevision3D>;
      branchId: number;
      operation: number;
      horizonTicks: number;
      completedTicks: number;
    };

/** A report owns both the outer identity and the nested revision it describes. */
export function freezeTarget3D<T extends ChangeTarget3D>(value: T): Readonly<T> {
  const copy: T =
    value.kind === 'committed'
      ? { ...value, revision: Object.freeze({ ...value.revision }) }
      : { ...value, base: Object.freeze({ ...value.base }) };
  return Object.freeze(copy);
}
