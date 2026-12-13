import { describe, it, expect } from 'vitest';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { GameModel, type AxisTrialId, type EnemyAffixId, type MinibossVariantId } from './simulation';
import { GameModel as PriorGame } from '../prior/simulation';
import { CORE_AXIS_IDS, type RouteNodeType } from './content';
import { createDefaultProfile } from './profile';

const routes: RouteNodeType[] = ['standard', 'elite', 'hazard', 'cache', 'forge'];
const trials: (AxisTrialId | null)[] = [null, 'fieldcraft_volatileFront', 'engineering_armoredColumn', 'command_splitAssault', 'archive_relicAudit'];
const affixes: EnemyAffixId[] = ['plated', 'hastened', 'volatileCore', 'regenerator'];
const bosses: (MinibossVariantId | null)[] = [null, 'bulwarkPrime', 'phaseHerald', 'siphonMaw'];

const profile = JSON.stringify({
  ...createDefaultProfile(new Date(0)),
  coreAxes: { fieldcraft: 4, engineering: 3, command: 6, archive: 5 },
});
const storage = { getItem() { return profile; }, setItem() {}, removeItem() {} };
const models = { prior: PriorGame, revised: GameModel };
type Version = keyof typeof models;
const normal: Version[] = ['prior', 'revised'];
const reversed: Version[] = ['revised', 'prior'];
function digest(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data, (_, v) => typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)).digest('hex');
}

function batch(version: Version, mode: 'director' | 'movement' | 'reward') {
  const model = new models[version](storage);
  model.startRun('timed-director');
  const run = model.run!;
  const history: unknown[] = [];
  if (mode === 'movement') {
    run.phase = 'wave';
    for (let i = 0; i < 128; i++) {
      run.spawnQueue.push({
        kind: 'siltling', at: 0, elite: i % 2 === 1,
        affixes: affixes.filter((_, j) => i & (1 << j)), miniboss: bosses[Math.floor(i / 16) % 4],
      });
    }
    model.update(1);
    expect(run.enemies).toHaveLength(128);
  }
  const start = performance.now();
  if (mode === 'director') {
    for (let i = 0; i < 140; i++) {
      run.phase = 'planning';
      run.wave = 1 + i % 7;
      run.activeRoute = routes[i % routes.length];
      run.activeTrial = trials[Math.floor(i / 5) % trials.length];
      model.setAxisFocus(CORE_AXIS_IDS[i % 4]);
      model.startWave();
      history.push([run.difficultyDirector, run.spawnQueue]);
      run.waveTime = 6;
      model.update(1);
      run.enemies = [];
      run.spawnQueue = [];
    }
  } else if (mode === 'movement') {
    for (let i = 0; i < 600; i++) model.update(1);
  } else {
    for (let i = 0; i < 400; i++) {
      run.phase = 'wave';
      run.wave = 1 + i % 6;
      run.activeRoute = routes[i % routes.length];
      run.axisDirectives[0].completed = i % 3 === 1;
      run.axisBreakthroughs.engineering = i % 3 === 2 ? 2 : 0;
      model.update(0);
      history.push(run.rewardChoices);
    }
  }
  const elapsed = performance.now() - start;
  const sha = digest([history, { ...run, stateSpace: run.stateSpace.packedSnapshot() }]);
  run.stateSpace.close();
  return { elapsed, sha };
}

describe('compare active play with the menu excluded', () => {
  for (const mode of ['director', 'movement', 'reward'] as const) {
    it(mode, () => {
      let reference: string | undefined;
      for (let i = 0; i < 24; i++) {
        for (const version of i % 2 ? reversed : normal) {
          const { elapsed, sha } = batch(version, mode);
          console.info('Relic pair', [mode, i, version, elapsed, sha].join(','));
          reference ??= sha;
          expect(sha).toBe(reference);
        }
      }
    }, 150000);
  }
});

import * as oldGame from '../prior/simulation';
import * as newGame from './simulation';
import { createRng } from './rng';
import { isDeepStrictEqual } from 'node:util';

it('checks positions, corner ties, board artwork and procedural pockets directly', () => {
  const length = newGame.pathLength();
  expect(length).toBe(oldGame.pathLength());
  const distances = [-Infinity, -1, -0, 0, NaN, Infinity, length, length + 1];
  for (let i = 0; i <= length * 8; i++) distances.push(i / 8, i / 8 - 1e-10, i / 8 + 1e-10);
  const positions = distances.map((distance) => {
    const next = newGame.pathPosition(distance);
    if (!isDeepStrictEqual(next, oldGame.pathPosition(distance))) throw Error('position ' + String(distance));
    return next;
  });
  console.info('Relic geometry', 'positions,' + positions.length + ',' + digest(positions));

  const frames = [];
  for (let x = -40; x <= 400; x++) {
    for (let y = -40; y <= 280; y++) {
      const point = { x: x / 20, y: y / 20 };
      const next = newGame.terrainFrameForCell(point);
      if (next !== oldGame.terrainFrameForCell(point)) throw Error('frame ' + JSON.stringify(point));
      frames.push(next);
    }
  }
  console.info('Relic geometry', 'frames,' + frames.length + ',' + digest(frames));
  const pockets = [];
  for (const map of ['woodlandRelay', 'floodedBasin', 'oilworks', 'glassFoundry'] as const) {
    for (let i = 0; i < 12; i++) {
      const seed = 'shared-path:' + i;
      const old = oldGame.generateStartingTerrain(map, createRng(seed));
      const revised = newGame.generateStartingTerrain(map, createRng(seed));
      expect(revised).toStrictEqual(old);
      expect(JSON.stringify(revised)).toBe(JSON.stringify(old));
      pockets.push(revised);
    }
  }
  console.info('Relic geometry', 'terrain,' + pockets.length + ',' + digest(pockets));
}, 90000);
