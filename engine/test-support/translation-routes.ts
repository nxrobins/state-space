/** Fresh input arrays for the same paths in the terrain and reactive suites.
 * Expected displacements and contact times are specified by each test. */
type Step = [number, number, number];
export const liftAndTurn = (): Step[] => [
  [1, 0, 0],
  [0, -1, 0],
  [0, 0, 1],
];
export const outAndBack = (): Step[] => [
  [1, 0, 0],
  [-1, 0, 0],
];
export const twoStepsX = (): Step[] => [
  [1, 0, 0],
  [1, 0, 0],
];
export const turnFromXToZ = (): Step[] => [
  [1, 0, 0],
  [0, 0, 1],
];
