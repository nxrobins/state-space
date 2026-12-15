import { beforeAll, expect } from 'vitest';
import {
  createMultiphysicsProfiles3D,
  type MultiphysicsProfiles3D,
} from '../experimental/multiphysics/profiles.js';
import {
  createMultiphysicsSnapshot3D,
  type MultiphysicsInitial3D,
  type MultiphysicsSnapshot3D,
} from '../experimental/multiphysics/model.js';
import { seedThermalParcel3D, type ThermalSeed3D } from '../experimental/multiphysics/thermal.js';
import { createMultiphysicsTickJob3D } from '../experimental/multiphysics/world-tick.js';
import type { Vec3 } from '../experimental/multiphysics/math.js';

/** One fresh catalog per suite. Only pass ordinary, authored inputs here.
 * Admission tests with getters exercise the public constructor directly. */
export function worldFixtures() {
  let profiles: MultiphysicsProfiles3D;
  beforeAll(async () => {
    profiles = await createMultiphysicsProfiles3D();
  });

  function parcel(
    id: string,
    material: string,
    owner: string,
    center: Vec3,
    options: Omit<ThermalSeed3D, 'id' | 'material' | 'owner' | 'center'> = {},
  ) {
    return seedThermalParcel3D(profiles, { id, material, owner, center, ...options });
  }

  function snapshot(
    parcels: MultiphysicsInitial3D['parcels'],
    options: Omit<MultiphysicsInitial3D, 'parcels'> = {},
  ) {
    return createMultiphysicsSnapshot3D(profiles, { parcels, ...options });
  }

  function run(state: MultiphysicsSnapshot3D, budget = 256) {
    const job = createMultiphysicsTickJob3D(profiles, state);
    while (job.progress().status === 'running')
      expect(job.advance(budget).lastAdvanceWork).toBeLessThanOrEqual(budget);
    return job.result();
  }

  return {
    get profiles() {
      return profiles;
    },
    parcel,
    snapshot,
    run,
  };
}
