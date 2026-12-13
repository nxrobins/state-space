import { expect, it } from 'vitest';
import { recordComparison } from '../../../engine/test-support/comparison';
import * as content from './content';
import * as simulation from './simulation';

it('uses three independent breakthrough and protocol tiers per axis at 2, 4 and 6', () => {
  for (const axis of content.CORE_AXIS_IDS) {
    const breakthroughs = simulation.AXIS_BREAKTHROUGH_DEFS[axis];
    const protocols = simulation.CORE_AXIS_PROTOCOL_DEFS[axis];
    expect(breakthroughs.map(({ tier, threshold }) => [tier, threshold])).toEqual([[1, 2], [2, 4], [3, 6]]);
    expect(protocols.map(({ tier, rank }) => [tier, rank])).toEqual([[1, 2], [2, 4], [3, 6]]);
    for (const level of [...breakthroughs, ...protocols]) expect(level.axis).toBe(axis);
  }
});

it('keeps build cards linked to the correct towers and records ordered catalogs', () => {
  for (const tower of Object.values(content.TOWER_DEFS)) {
    expect(content.CARD_DEFS[tower.cardId]).toMatchObject({ type: 'tower', tower: tower.id, target: 'buildable' });
  }
  for (const [key, rows] of Object.entries({ ...content, ...simulation })) {
    if (key.endsWith('_DEFS')) recordComparison(key, rows);
  }
  recordComparison('starter-pool', content.cardPoolForUnlocks([]));
});

it('starts the same seeded wave when a ranked profile is reopened', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, data: string) => values.set(key, data),
    removeItem: (key: string) => values.delete(key),
  };
  const original = new simulation.GameModel(storage);
  original.profile.coreAxes = { fieldcraft: 2, engineering: 4, command: 6, archive: 1 };
  original.save();
  const restored = new simulation.GameModel(storage);
  expect(restored.profile.coreAxes).toEqual(original.profile.coreAxes);
  const runs = [original, restored].map((model) => {
    model.startRun('catalog-replay');
    model.startWave();
    const { stateSpace, ...run } = model.run!;
    const snapshot = stateSpace.snapshot();
    stateSpace.close();
    return { ...run, snapshot };
  });
  expect(runs[1]).toEqual(runs[0]);
  recordComparison('seeded-wave', runs[1]);
});
