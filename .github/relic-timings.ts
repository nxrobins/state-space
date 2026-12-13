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
