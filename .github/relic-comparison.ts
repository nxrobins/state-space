import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createDefaultProfile, PROFILE_STORAGE_KEY, type Profile } from './profile';
import { GameModel, rewardLabel, type RewardType, type EnemyAffixId, type MinibossVariantId, type AxisTrialId } from './simulation';
import { CORE_AXIS_IDS, BUILD_PADS, type MapId, type RouteNodeType } from './content';

const maps: MapId[] = ['woodlandRelay', 'floodedBasin', 'oilworks', 'glassFoundry'];
const routes: RouteNodeType[] = ['standard', 'elite', 'hazard', 'cache', 'forge'];
const trials: (AxisTrialId | null)[] = [null, 'fieldcraft_volatileFront', 'engineering_armoredColumn', 'command_splitAssault', 'archive_relicAudit'];
const kinds: RewardType[] = ['axisMastery', 'axisKeystone', 'axisProtocol', 'card', 'relic', 'heroPower'];
const observed = new Map<string, number>();
const hits = (key: string) => observed.set(key, (observed.get(key) ?? 0) + 1);
const rows: string[] = [];

function encode(value: unknown) {
  return JSON.stringify(value, (_, v) => {
    if (v === undefined) return ['undefined'];
    if (typeof v === 'bigint') return ['bigint', String(v)];
    if (typeof v === 'number' && !Number.isFinite(v)) return ['number', String(v)];
    if (Object.is(v, -0)) return ['number', '-0'];
    return v;
  });
}

function sample(key: string, value: unknown) {
  const data = encode(value);
  rows.push([key, Buffer.byteLength(data), createHash('sha256').update(data).digest('hex')].join(','));
}

function setup(profile: Partial<Profile> = {}) {
  const values = new Map([[PROFILE_STORAGE_KEY, JSON.stringify({ ...createDefaultProfile(new Date(0)), ...profile })]]);
  const operations: string[][] = [];
  const storage = {
    getItem(key: string) { operations.push(['read', key]); return values.get(key) ?? null; },
    setItem(key: string, data: string) { operations.push(['save', key, data]); values.set(key, data); },
    removeItem(key: string) { operations.push(['remove', key]); values.delete(key); },
  };
  const model = new GameModel(storage);
  const history: unknown[] = [];
  model.subscribe(({ run }) => history.push([run?.phase, run?.wave, run?.time, run?.stats.kills]));
  function snap(current = model) {
    const run = current.run;
    return encode([current.profile, run && { ...run, stateSpace: run.stateSpace.packedSnapshot() }, operations, history]);
  }
  return { model, snap, storage };
}

it('compares idle frames, all non-wave phases, clamping, cancellation and field continuation', () => {
  const { model, snap } = setup();
  const idle = snap();
  const start = performance.now();
  for (let i = 0; i < 24; i++) model.update(16);
  console.info('Relic menu ms', performance.now() - start);
  expect(snap()).toBe(idle);
  model.togglePause();
  model.startWave();
  model.chooseReward('expired');
  model.chooseRoute('expired');
  sample('idle', snap());
  model.startRun('transition-probe');
  const run = model.run!;
  for (const phase of ['planning', 'paused', 'route', 'reward', 'victory', 'defeat'] as const) {
    run.phase = phase;
    run.projectiles = [
      { id: 'point', fromX: 2, fromY: 2, toX: 2, toY: 2, speed: 123, kind: 'hero', progress: 0 },
      { id: 'fly', fromX: 2, fromY: 2, toX: 12, toY: 2, speed: 10, kind: 'volt', progress: 0 },
    ];
    model.update(125);
    expect(run.time).toBe(0);
    expect(run.projectiles.map((p) => p.progress)).toEqual([0.125]);
    sample('between-' + phase, snap());
  }
  run.phase = 'planning';
  model.setAxisFocus('command');
  expect(model.setAxisFocus(null)).toBe(true);
  model.startWave();
  model.togglePause();
  model.update(60);
  model.togglePause();
  model.update(100);
  expect(run.time).toBe(0.05);
  sample('resumed', snap());
  const field = run.stateSpace.packedSnapshot();
  model.update(50);
  const next = run.stateSpace.packedSnapshot();
  run.stateSpace.restore(field);
  run.stateSpace.step(1);
  expect(run.stateSpace.packedSnapshot()).toEqual(next);
  sample('field-continued', snap());
  run.stateSpace.close();
}, 90000);

it('compares reward precedence, refused input, route order, focus, director budgets, and reopened profiles', () => {
  for (let n = 0; n < 24; n++) {
    const axis = CORE_AXIS_IDS[Math.floor(n / 6)];
    const type = kinds[n % 6];
    const rank = type === 'card' ? 0 : 6;
    const { model, snap, storage } = setup({
      coreAxes: { fieldcraft: 0, engineering: 0, command: 0, archive: rank, [axis]: rank },
      unlockedMaps: maps, unlockedHeroes: ['fieldMechanic', 'kiteRanger', 'bulwark', 'cinderChemist'],
    });
    const seed = 'offer-' + n;
    model.startRun(seed, maps[n % 4]);
    const run = model.run!;
    run.wave = 1 + n % 6;
    run.activeRoute = routes[n % 5];
    if (type === 'axisMastery') {
      run.axisDirectives.find((d) => d.axis === axis)!.completed = true;
      run.axisBreakthroughs.command = 2;
    }
    if (type === 'axisKeystone') run.axisBreakthroughs[axis] = 2;
    if (type === 'heroPower') run.axisKeystones.push('command_heroCouncil');
    if (type === 'card') run.axisKeystones.push('archive_deckScribe');
    if (type === 'relic') run.relics = [...model.profile.unlockedRelics];
    run.phase = 'wave';
    model.update(16);
    const before = snap();
    sample(seed + '-choices', [before, run.rewardChoices.map(rewardLabel)]);
    model.chooseReward('stale');
    expect(model.playCard('stale')).toBe(false);
    expect(model.useAxisTechnique(axis)).toBe(false);
    expect(snap()).toBe(before);
    const choices = run.rewardChoices.filter((c) => c.type === type);
    const choice = choices.find((c) => c.rewardId === 'axisProtocol:' + axis) ?? choices[n % choices.length];
    expect(choice, seed).toBeDefined();
    hits('claim-' + choice.type);
    if (choice.type === 'axisProtocol') hits(choice.rewardId);
    model.chooseReward(choice.choiceId);
    const after = snap();
    model.chooseReward(choice.choiceId);
    model.chooseRoute('stale');
    expect(snap()).toBe(after);
    sample(seed + '-claimed', after);
    const route = run.routeChoices[n % run.routeChoices.length];
    model.chooseRoute(route.choiceId);
    hits('route-' + route.type);
    model.setAxisFocus(axis);
    model.startWave();
    expect(run.difficultyDirector.spentBudget).toBeLessThanOrEqual(run.difficultyDirector.directorBudget);
    run.waveTime = 4;
    model.update(50);
    sample(seed + '-routed', snap());
    model.save();
    const reopened = new GameModel(storage);
    reopened.startRun(seed, maps[n % 4]);
    reopened.startWave();
    reopened.update(50);
    sample(seed + '-reopened', snap(reopened));
    reopened.run!.stateSpace.close();
    run.stateSpace.close();
  }
  for (const kind of kinds) expect(observed.get('claim-' + kind)).toBe(4);
}, 90000);

it('compares unlock thresholds, repeated runs, final-wave victory, and profile write failure', () => {
  for (const [wave, kills, outcome] of [
    [1, 17, 'loss'], [1, 18, 'loss'], [2, 0, 'loss'], [3, 0, 'loss'],
    [4, 0, 'loss'], [5, 0, 'loss'], [7, 0, 'win'], [6, 30, 'write-failure'],
  ] as const) {
    const { model, snap, storage } = setup();
    const seed = ['unlock', wave, kills, outcome].join('-');
    if (outcome === 'write-failure') storage.setItem = () => { throw Error('quota'); };
    for (let i = 0; i < 2; i++) {
      model.startRun(seed, 'glassFoundry');
      const run = model.run!;
      expect(run.stats.kills).toBe(0);
      run.stats.kills = kills;
      run.phase = 'wave';
      run.wave = wave;
      if (outcome !== 'win') run.lives = 0;
      model.update(16);
      if (outcome === 'win') model.chooseReward(run.rewardChoices[0].choiceId);
      expect(run.phase).toBe(outcome === 'win' ? 'victory' : 'defeat');
      sample(seed + '-' + i, [snap(), new GameModel(storage).profile]);
      run.stateSpace.close();
    }
  }
}, 90000);

it('compares all combinations of enemy modifiers in movement, combat and payment', () => {
  const affixes: EnemyAffixId[] = ['plated', 'hastened', 'volatileCore', 'regenerator'];
  const variants: (MinibossVariantId | null)[] = [null, 'bulwarkPrime', 'phaseHerald', 'siphonMaw'];
  const { model, snap } = setup();
  model.startRun('pressure-combinations');
  const run = model.run!;
  run.phase = 'wave';
  const results = [];
  for (const miniboss of variants) {
    for (let mask = 0; mask < 16; mask++) {
      const selected = affixes.filter((_, i) => mask & (1 << i));
      if (mask % 2) selected.reverse();
      run.enemies = [];
      run.towers = [];
      run.spawnQueue = [
        { kind: 'siltling', at: 0, elite: mask % 2 === 1, affixes: selected, miniboss },
        { kind: 'thornback', at: 1500 },
      ];
      model.update(1);
      const enemy = run.enemies[0];
      expect(enemy.distance).toBeGreaterThan(0);
      const initial = [enemy.distance, enemy.maxHp, enemy.hp];
      run.towers = [{
        id: 'gun', kind: 'emberCoil', ...BUILD_PADS[0], level: 1,
        branches: { damage: 0, range: 2, tempo: 0 }, shots: 0, cooldown: 0, buffUntil: 0,
      }];
      model.update(1);
      expect(enemy.hp).toBeLessThan(enemy.maxHp);
      const damaged = enemy.hp;
      const scrap = run.scrap;
      enemy.hp = 1;
      run.towers[0].cooldown = 0;
      model.update(1);
      expect(enemy.bountyPaid).toBe(true);
      expect(run.scrap).toBeGreaterThan(scrap);
      results.push([miniboss, selected, initial, damaged, run.scrap - scrap, enemy, run.log.slice(0, 2)]);
    }
  }
  expect(run.stats.kills).toBe(64);
  sample('modifier-cross-product', results);
  sample('combat-final', snap());
  run.stateSpace.close();
}, 90000);

it('times identical directed waves and records their schedules and budgets', () => {
  const { model, snap } = setup({ coreAxes: { fieldcraft: 4, engineering: 3, command: 6, archive: 5 } });
  model.startRun('timed-director');
  const run = model.run!;
  const budgets: unknown[] = [];
  const start = performance.now();
  for (let i = 0; i < 140; i++) {
    run.phase = 'planning';
    run.wave = 1 + i % 7;
    run.activeRoute = routes[i % routes.length];
    run.activeTrial = trials[Math.floor(i / 5) % trials.length];
    model.setAxisFocus(CORE_AXIS_IDS[i % 4]);
    model.startWave();
    budgets.push([run.difficultyDirector, run.spawnQueue]);
    run.waveTime = 6;
    model.update(1);
    run.enemies = [];
    run.spawnQueue = [];
  }
  console.info('Relic waves ms', performance.now() - start);
  sample('wave-plans', budgets);
  sample('wave-end', snap());
  run.stateSpace.close();
  console.info('Relic coverage', JSON.stringify(Object.fromEntries(observed)));
  for (const row of rows) console.info('Relic sample', row);
}, 90000);
