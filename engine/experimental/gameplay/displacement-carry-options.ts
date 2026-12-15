/** Shared detail limits for observed carry; these never affect material physics. */
import { assertRecordFields } from '../../portable-data.js';
import { DISPLACEMENT_LIMITS_3D, type DisplacementOptions3D } from './displacement-kernel.js';
export const DISPLACEMENT_CARRY_LIMITS_3D = Object.freeze({
  ...DISPLACEMENT_LIMITS_3D,
  defaultCarryEntries: 4096,
  carryEntries: 65536,
});
export type DisplacementCarryOptions3D = DisplacementOptions3D & { maxCarryEntries?: number };
export function readDisplacementCarryOptions3D(
  value: DisplacementCarryOptions3D,
  kind: 'displacement' | 'translation' = 'displacement',
) {
  assertRecordFields(
    value,
    [],
    ['maxContacts', 'maxEvents', 'maxWork', 'maxCarryEntries'],
    kind === 'translation'
      ? 'Invalid translation displacement options.'
      : 'Invalid displacement carry options.',
  );
  const { maxCarryEntries, ...common } = value,
    maximum =
      maxCarryEntries === undefined
        ? DISPLACEMENT_CARRY_LIMITS_3D.defaultCarryEntries
        : maxCarryEntries;
  if (
    !Number.isSafeInteger(maximum) ||
    maximum < 0 ||
    maximum > DISPLACEMENT_CARRY_LIMITS_3D.carryEntries
  )
    throw Error(`Invalid ${kind} carry budget.`);
  return { maximum, common };
}
