/** Literal test cases independent of the material catalog and solvers. */
import type { PhysicalBattery3D } from '../experimental/multiphysics/battery.js';

// Initial material, final material, starting temperature.
export const phaseChanges = [
  ['stone', 'lava', 251],
  ['lava', 'stone', 0],
  ['ice', 'water', 46],
  ['water', 'ice', 0],
  ['water', 'steam', 141],
  ['steam', 'water', 0],
  ['sand', 'glass', 226],
  ['glass', 'molten_glass', 271],
  ['molten_glass', 'glass', 0],
  ['metal', 'molten_metal', 266],
  ['molten_metal', 'metal', 0],
  ['oil', 'oil_vapor', 111],
  ['oil_vapor', 'oil', 0],
  ['copper', 'molten_copper', 141],
  ['molten_copper', 'copper', 0],
  ['wax', 'molten_wax', 51],
  ['molten_wax', 'wax', 0],
] as const;

// Fuel, residue, released energy.
export const fuels = [
  ['wood', 'ash', 80],
  ['oil', 'smoke', 150],
  ['oil_vapor', 'smoke', 150],
  ['wax', 'ash', 100],
  ['molten_wax', 'ash', 100],
] as const;

export function batterySource(
  id: string,
  internalResistance: number,
  cores: PhysicalBattery3D['cores'],
): PhysicalBattery3D {
  return {
    id,
    positive: 'positive',
    negative: 'negative',
    cores,
    emf: 12,
    internalResistance,
    failureRateQPerSecond: 3,
    failureTemperature: 180,
    failed: false,
    drawRemainderUnits: 0,
  };
}
