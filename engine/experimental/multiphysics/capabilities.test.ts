/** World-level ownership and conservation checks, beyond the thermal reference operator. */
import { expect, test } from 'vitest';
import { phaseChanges, fuels } from '../../test-support/multiphysics-cases.js';
import { recordComparison } from '../../test-support/comparison.js';
import { worldFixtures } from '../../test-support/multiphysics-scenes.js';
import { seedThermalParcel3D } from './thermal.js';
import { multiphysicsInventory3D, inventoryEnergyDelta3D } from './model.js';

const fixtures = worldFixtures();
const { run } = fixtures;

const seed = (id: string, material: string, temperature: number, x = 0) =>
  seedThermalParcel3D(fixtures.profiles, {
    id,
    material,
    temperature,
    owner: 'authored',
    center: [x, 3, 0],
    velocity: [0.2, -0.1, 0.3],
    angularVelocity: [0.1, 0.2, 0.3],
  });
test.each(phaseChanges)(
  'world transition %s to %s preserves matter, spin, enthalpy and continuation',
  (from, to, temperature) => {
    const original = seed('matter', from, temperature),
      initial = fixtures.snapshot([original], { settings: { gravity: [0, 0, 0], dt: 0.001 } });
    const result = run(initial),
      p = result.snapshot.parcels[0],
      before = multiphysicsInventory3D(initial),
      after = multiphysicsInventory3D(result.snapshot);
    recordComparison(`scene-change-${from}-${to}`, [initial, result]);
    expect(p.material).toBe(to);
    expect(p.id).toBe(original.id);
    expect(p.principalInertia).toEqual(original.principalInertia);
    expect(p.chemicalQ).toBe(original.chemicalQ);
    expect(after.mass).toBe(before.mass);
    after.linearMomentum.forEach((v, i) => expect(v).toBeCloseTo(before.linearMomentum[i], 12));
    after.angularMomentum.forEach((v, i) => expect(v).toBeCloseTo(before.angularMomentum[i], 12));
    expect(inventoryEnergyDelta3D(before, after)).toBeCloseTo(0, 10);
    expect(result.snapshot.bonds).toEqual([]);
    expect(result.snapshot.anchors).toEqual([]);
    expect(result.snapshot.gasVolumes.length).toBe(
      fixtures.profiles.byName[to].phase === 'gas' ? 1 : 0,
    );
    expect(run(JSON.parse(JSON.stringify(result.snapshot)))).toEqual(run(result.snapshot));
  },
);
test.each(fuels)(
  'burning %s in a complete world pays its finite fuel and preserves both product parcels',
  (material, product, energy) => {
    const initial = fixtures.snapshot(
      [seed('fuel', material, 220), seed('oxygen', 'air', 220, 1)],
      { settings: { gravity: [0, 0, 0], dt: 0.0001 } },
    );
    const result = run(initial),
      before = multiphysicsInventory3D(initial),
      after = multiphysicsInventory3D(result.snapshot);
    recordComparison(`scene-burn-${material}`, [initial, result]);
    expect(result.snapshot.parcels.find((p) => p.id === 'fuel')!.material).toBe(product);
    expect(result.snapshot.parcels.find((p) => p.id === 'oxygen')!.material).toBe('fire');
    expect(result.report.burns).toHaveLength(1);
    expect(result.report.burns[0].releasedQ).toBe(energy * 256);
    expect(result.snapshot.parcels.every((p) => p.chemicalQ === 0)).toBe(true);
    expect(after.mass).toBe(before.mass);
    expect(Math.abs(inventoryEnergyDelta3D(before, after))).toBeLessThan(1e-7);
    after.linearMomentum.forEach((v, i) => expect(v).toBeCloseTo(before.linearMomentum[i], 9));
    after.angularMomentum.forEach((v, i) => expect(v).toBeCloseTo(before.angularMomentum[i], 9));
  },
);
test('fire extinction retains its positive mass and grains settle without welding', () => {
  const fire = fixtures.snapshot([seed('fire', 'fire', 0)], { settings: { gravity: [0, 0, 0] } });
  const extinguished = run(fire).snapshot;
  expect(extinguished.parcels[0].material).toBe('smoke');
  expect(multiphysicsInventory3D(extinguished).mass).toBe(multiphysicsInventory3D(fire).mass);
  let state = fixtures.snapshot(
    [
      fixtures.parcel('floor', 'ceramic', 'fixed', [0, 0, 0], {
        halfExtents: [4, 0.5, 2],
        temperature: 20,
      }),
      ...['sand', 'ash'].map((material, i) =>
        fixtures.parcel(material, material, 'grain', [i * 2 - 1, 1.01, 0], { temperature: 20 }),
      ),
    ],
    { anchors: ['floor'], settings: { dt: 1 / 240 } },
  );
  const mass = multiphysicsInventory3D(state).mass;
  let heat = 0;
  for (let i = 0; i < 32; i++) {
    const result = run(state);
    state = result.snapshot;
    heat += result.report.mechanicalHeat;
  }
  recordComparison('scene-grains', [extinguished, state, heat]);
  expect(heat).toBeGreaterThan(0);
  expect(state.bonds).toEqual([]);
  expect(multiphysicsInventory3D(state).mass).toBe(mass);
  for (const grain of state.parcels.filter((p) => p.id !== 'floor')) {
    expect(grain.center[1]).toBeCloseTo(1, 5);
    expect(Math.abs(grain.velocity[1])).toBeLessThan(1e-7);
  }
});
