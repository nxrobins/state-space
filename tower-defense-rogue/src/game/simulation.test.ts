import { describe, expect, it } from 'vitest';
import { recordComparison } from '../../../engine/test-support/comparison';
import {
  AXIS_KEYSTONE_DEFS,
  AXIS_TRIAL_DEFS,
  GameModel,
  activeAxisResonances,
  axisBreakthroughTier,
  canUseAxisTechnique,
  coreAxisProtocolTier,
  type AxisTrialId,
  type CardInstance,
  type EnemyState,
  type RunState,
  type RouteChoice,
} from './simulation';
import {
  BUILD_PADS,
  CORE_CELL,
  ENEMY_DEFS,
  GRID_COLUMNS,
  GRID_ROWS,
  ROUTE_NODE_DEFS,
  TERRAIN_HEURISTIC_DEFS,
  isBuildPad,
  type EnemyKind,
  type GridPoint,
  type MapId,
} from './content';
import { type StorageLike } from './profile';
import { MemoryStorage } from '../test-support/memory-storage';

interface ScenarioOptions {
  storage?: StorageLike;
  map?: MapId;
  unlock?: boolean;
  ranks?: Partial<RunState['coreAxes']>;
}

function startScenario(seed: string, { storage = new MemoryStorage(), map, unlock, ranks }: ScenarioOptions = {}) {
  const model = new GameModel(storage);
  if (unlock && map) model.profile.unlockedMaps.push(map);
  if (ranks) Object.assign(model.profile.coreAxes, ranks);

  if (map === undefined) model.startRun(seed);
  else model.startRun(seed, map);
  const run = model.run;
  if (!run) throw new Error('run was not created');
  return { model, run };
}

function targetEnemy(id: string, kind: EnemyKind, hp: number, distance: number): EnemyState {
  return {
    id,
    kind,
    hp,
    maxHp: hp,
    distance,
    slowUntil: 0,
    pinUntil: 0,
    exposedUntil: 0,
    elite: false,
    bountyPaid: false,
  };
}

function giveCard(run: RunState, id: CardInstance['cardId'], { energy, scrap }: { energy: number; scrap?: number }) {
  run.hand = [oneCard(id)];
  run.energy = energy;
  if (scrap !== undefined) run.scrap = scrap;
}

function emptyWave(run: RunState) {
  run.phase = 'wave';
  run.spawnQueue = [];
  run.enemies = [];
}

function offerOverclock(run: RunState) {
  run.phase = 'reward';
  run.wave = 1;
  run.rewardChoices = [
    {
      choiceId: 'card:overclock:1',
      type: 'card',
      rewardId: 'overclock',
      name: 'Overclock Relay',
      description: 'Add this card.',
    },
  ];
}

function standardRoute(choiceId: string, description: string): RouteChoice {
  return { choiceId, type: 'standard', name: 'Stable Line', description, threat: 1 };
}

function oneCard(cardId: CardInstance['cardId'], instanceId = `${cardId}-test`): CardInstance {
  return { cardId, instanceId };
}

function distanceBetweenPoints(a: GridPoint, b: GridPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function terrainFingerprint(run: RunState): string {
  return run.terrainProfile.pockets
    .filter((pocket) => pocket.source === 'heuristic')
    .map((pocket) => `${pocket.material}:${pocket.point.x},${pocket.point.y}:r${pocket.radius}:t${pocket.thermal}`)
    .join('|');
}

function prepareDirectorRoute(run: RunState): void {
  run.phase = 'planning';
  run.wave = 6;
  run.activeRoute = 'elite';
  run.activeTrial = 'engineering_armoredColumn';
  run.spawnQueue = [];
  run.enemies = [];
}

function strengthenForDirector(run: RunState): void {
  prepareDirectorRoute(run);
  run.scrap = 24;
  run.charge = 12;
  run.hand = [
    oneCard('build_ember', 'power-hand-1'),
    oneCard('build_sun', 'power-hand-2'),
    oneCard('overclock', 'power-hand-3'),
    oneCard('command_attack', 'power-hand-4'),
    oneCard('conductor_rail', 'power-hand-5'),
  ];
  run.relics = ['emberLens', 'clockSeed', 'pressureCrown', 'glassHeart'];
  run.towers = [
    { id: 'power-tower-1', kind: 'sunForge', x: 1, y: 3, level: 4, branches: { damage: 3, range: 2, tempo: 2 }, cooldown: 0, buffUntil: 0, shots: 0 },
    { id: 'power-tower-2', kind: 'emberCoil', x: 3, y: 6, level: 3, branches: { damage: 2, range: 1, tempo: 2 }, cooldown: 0, buffUntil: 0, shots: 0 },
    { id: 'power-tower-3', kind: 'voltSpire', x: 8, y: 2, level: 3, branches: { damage: 1, range: 2, tempo: 3 }, cooldown: 0, buffUntil: 0, shots: 0 },
  ];
  run.heroes = [
    { id: 'power-hero-1', kind: 'kiteRanger', x: 0, y: 0, cooldown: 0, powerups: ['splitArrow'] },
    { id: 'power-hero-2', kind: 'bulwark', x: 0, y: 0, cooldown: 0, powerups: ['rootStance'] },
  ];
  run.machines = [{ id: 'power-machine-1', kind: 'aetherMill', x: 13, y: 3 }];
  run.axisMomentum = { fieldcraft: 6, engineering: 6, command: 6, archive: 6 };
  run.axisBreakthroughs = { fieldcraft: 3, engineering: 3, command: 3, archive: 3 };
  run.axisMasteries = ['fieldcraft_combustionLens', 'engineering_machineShop', 'command_vanguardSignal', 'archive_routeLedger'];
  run.axisKeystones = ['engineering_autoForge', 'command_battleStandard', 'archive_fateMarket'];
}

describe('tower defense simulation', () => {
  it('keeps menu updates silent and advances projectiles between waves and during pause', () => {
    const model = new GameModel(new MemoryStorage());
    let notifications = 0;
    model.subscribe(() => notifications++);
    model.update(16);
    expect(model.run).toBeNull();
    expect(notifications).toBe(1);

    model.startRun('projectile-clock');
    const run = model.run!;
    run.projectiles.push({ id: 'bolt', fromX: 0, fromY: 0, toX: 10, toY: 0, progress: 0, speed: 10, kind: 'volt' });
    model.update(250);
    expect(run.projectiles[0].progress).toBe(0.25);
    model.togglePause();
    model.update(750);
    expect(run.projectiles).toEqual([]);
    expect(run.time).toBe(0);
    expect(notifications).toBe(3);
    run.stateSpace.close();
  });

  it('offers mastery before keystone and keeps protocol and hero choice IDs singly prefixed', () => {
    const model = new GameModel(new MemoryStorage());
    model.profile.coreAxes.archive = 6;
    model.startRun('mixed-offer');
    const run = model.run!;
    run.axisDirectives[0].completed = true;
    run.axisBreakthroughs.engineering = 2;
    run.phase = 'wave';
    model.update(16);

    const choices = run.rewardChoices;
    expect(choices.map((choice) => choice.type)).toEqual(['axisMastery', 'axisMastery', 'axisProtocol', 'relic', 'heroPower']);
    expect(choices[2].choiceId).toBe('axisProtocol:archive:1');
    expect(choices[4].choiceId).toMatch(/^heroPower:kiteRanger:(splitArrow|leadHunter):1$/);
    recordComparison('mixed-offer', choices);
    run.stateSpace.close();
  });

  it('plays a tower card onto an open build pad', () => {
    const { model, run } = startScenario('build-test');
    giveCard(run, 'build_ember', { energy: 3, scrap: 8 });

    const played = model.playCard('build_ember-test', { x: 1, y: 3 });

    expect(played).toBe(true);
    expect(run.towers).toHaveLength(1);
    expect(run.towers[0].kind).toBe('emberCoil');
    expect(run.scrap).toBe(5);
    expect(run.discardPile.map((card) => card.cardId)).toContain('build_ember');
  });

  it('keeps targeted cards selected until a valid target is supplied', () => {
    const { model, run } = startScenario('target-test');
    giveCard(run, 'build_bloom', { energy: 2, scrap: 10 });

    const played = model.playCard('build_bloom-test');

    expect(played).toBe(false);
    expect(run.selectedCardInstanceId).toBe('build_bloom-test');
    expect(run.towers).toHaveLength(0);
  });

  it('lets towers damage enemies through the renderer-independent update loop', () => {
    const { model, run } = startScenario('combat-test');
    giveCard(run, 'build_ember', { energy: 3, scrap: 8 });
    model.playCard('build_ember-test', { x: 3, y: 6 });
    run.phase = 'wave';
    run.spawnQueue = [];
    const maxHp = ENEMY_DEFS.siltling.hp;
    const enemy = targetEnemy('enemy-test', 'siltling', maxHp, 92);
    run.enemies = [enemy];

    model.update(100);

    expect(enemy.hp).toBeLessThan(maxHp);
  });

  it('adds reward cards into the run deck and advances into route choice', () => {
    const { model, run } = startScenario('reward-test');
    offerOverclock(run);

    model.chooseReward('card:overclock:1');

    expect(run.wave).toBe(2);
    expect(run.phase).toBe('route');
    expect(run.routeChoices.length).toBeGreaterThanOrEqual(3);
    const runDeck = [...run.hand, ...run.drawPile, ...run.discardPile];
    expect(runDeck.some((card) => card.cardId === 'overclock')).toBe(true);
  });

  it('applies route choices before the next planning phase', () => {
    const { model, run } = startScenario('route-test');
    run.phase = 'route';
    run.wave = 2;
    run.scrap = 0;
    run.routeChoices = [
      {
        choiceId: 'route:cache:2:0',
        type: 'cache',
        name: 'Salvage Cache',
        description: 'Cache test.',
        threat: 0,
      },
    ];

    model.chooseRoute('route:cache:2:0');

    expect(run.phase).toBe('planning');
    expect(run.activeRoute).toBe('cache');
    expect(run.scrap).toBeGreaterThanOrEqual(3);
    expect(run.stats.routesTaken).toBe(1);
  });

  it('starts on a selected unlocked map and applies persistent core axis bonuses', () => {
    const { run } = startScenario('map-axis-test', {
      map: 'oilworks',
      unlock: true,
      ranks: { engineering: 2, command: 2, fieldcraft: 2 },
    });

    expect(run.mapId).toBe('oilworks');
    expect(run.scrap).toBeGreaterThanOrEqual(12);
    expect(run.baseLives).toBe(15);
    expect(run.charge).toBe(1);
    expect(run.coreAxes.engineering).toBe(2);
  });

  it('generates deterministic seeded starting terrain and paints it into state-space', () => {
    const { run: firstRun } = startScenario('terrain-seed-test', { map: 'floodedBasin', unlock: true });

    const { run: secondRun } = startScenario('terrain-seed-test', { map: 'floodedBasin', unlock: true });

    expect(firstRun.terrainProfile).toEqual(secondRun.terrainProfile);
    expect(firstRun.physicsEvents[0]).toContain(firstRun.terrainProfile.name);
    expect(firstRun.fieldSummary.dominant).not.toBe('air');

    const generatedPocket = firstRun.terrainProfile.pockets.find((pocket) => pocket.source === 'heuristic');
    if (!generatedPocket) throw new Error('terrain generation did not create a pocket');
    const sampleX = Math.floor((generatedPocket.point.x + 0.5) * (firstRun.stateSpace.width / GRID_COLUMNS));
    const sampleY = Math.floor((generatedPocket.point.y + 0.5) * (firstRun.stateSpace.height / GRID_ROWS));
    expect(firstRun.stateSpace.sample(sampleX, sampleY).material).toBeGreaterThan(0);
  });

  it('rolls diverse starting terrain layouts from the same map pool', () => {
    const fingerprints = new Set<string>();
    for (const seed of ['terrain-a', 'terrain-b', 'terrain-c', 'terrain-d', 'terrain-e']) {
      const { run } = startScenario(seed, { map: 'woodlandRelay' });
      fingerprints.add(`${run.terrainProfile.heuristicId}:${terrainFingerprint(run)}`);
    }

    expect(fingerprints.size).toBeGreaterThan(1);
  });

  it('keeps generated terrain inside map bounds and selected heuristic constraints', () => {
    const { run } = startScenario('terrain-constraint-test', { map: 'glassFoundry', unlock: true });

    const heuristic = TERRAIN_HEURISTIC_DEFS[run.terrainProfile.heuristicId];
    const generated = run.terrainProfile.pockets.filter((pocket) => pocket.source === 'heuristic');

    expect(generated.length).toBe(run.terrainProfile.generatedCount);
    expect(generated.length).toBeGreaterThanOrEqual(heuristic.pocketCount.min);
    expect(generated.length).toBeLessThanOrEqual(heuristic.pocketCount.max);

    for (const pocket of generated) {
      expect(pocket.point.x).toBeGreaterThan(0);
      expect(pocket.point.x).toBeLessThan(GRID_COLUMNS - 1);
      expect(pocket.point.y).toBeGreaterThan(0);
      expect(pocket.point.y).toBeLessThan(GRID_ROWS - 1);
      expect(isBuildPad(pocket.point)).toBe(false);
      expect(BUILD_PADS.every((pad) => distanceBetweenPoints(pocket.point, pad) > 0)).toBe(true);
      expect(distanceBetweenPoints(pocket.point, CORE_CELL)).toBeGreaterThan(0);
      expect(heuristic.materials).toContain(pocket.material);
      expect(pocket.radius ?? 1).toBeGreaterThanOrEqual(heuristic.radiusRange.min);
      expect(pocket.radius ?? 1).toBeLessThanOrEqual(heuristic.radiusRange.max);
    }
  });

  it('activates rank-gated Core Axis Protocols across all four axes', () => {
    const { model: fieldcraft, run: fieldRun } = startScenario('fieldcraft-protocol-test', { ranks: { fieldcraft: 6 } });
    const fieldHp = ENEMY_DEFS.thornback.hp;
    giveCard(fieldRun, 'spill_water', { energy: 1 });
    fieldRun.enemies = [targetEnemy('field-protocol-target', 'thornback', fieldHp, 480)];
    const chargeBefore = fieldRun.charge;

    expect(coreAxisProtocolTier(fieldRun, 'fieldcraft')).toBe(3);
    expect(fieldcraft.playCard('spill_water-test', { x: 5, y: 5 })).toBe(true);
    expect(fieldRun.charge).toBeGreaterThan(chargeBefore);
    expect(fieldRun.enemies[0].exposedUntil).toBeGreaterThan(fieldRun.time);
    expect(fieldRun.enemies[0].hp).toBeLessThan(fieldHp);

    const { model: engineering, run: engineeringRun } = startScenario('engineering-protocol-test', { ranks: { engineering: 6 } });
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 8 });
    expect(engineering.playCard('build_ember-test', { x: 3, y: 6 })).toBe(true);
    const tower = engineeringRun.towers[0];
    tower.shots = 3;
    const towerLevel = tower.level;
    engineeringRun.phase = 'wave';
    engineeringRun.spawnQueue = [];
    engineeringRun.enemies = [targetEnemy('engineering-protocol-target', 'thornback', ENEMY_DEFS.thornback.hp, 92)];

    expect(coreAxisProtocolTier(engineeringRun, 'engineering')).toBe(3);
    engineering.update(100);
    expect(tower.level).toBeGreaterThan(towerLevel);
    expect(tower.branches.damage + tower.branches.range + tower.branches.tempo).toBeGreaterThan(0);
    expect(engineeringRun.charge).toBeGreaterThan(0);

    const { model: command, run: commandRun } = startScenario('command-protocol-test', { ranks: { command: 6 } });
    giveCard(commandRun, 'recruit_ranger', { energy: 2 });

    expect(coreAxisProtocolTier(commandRun, 'command')).toBe(3);
    expect(command.playCard('recruit_ranger-test')).toBe(true);
    expect(commandRun.heroes[0].powerups).toContain('splitArrow');
    expect(commandRun.heroes[0].cooldown).toBeLessThan(0);

    giveCard(commandRun, 'command_guard', { energy: 1 });
    expect(command.playCard('command_guard-test')).toBe(true);
    expect(commandRun.heroes.map((hero) => hero.kind)).toContain('bulwark');
    expect(commandRun.heroes.find((hero) => hero.kind === 'bulwark')?.powerups).toContain('rootStance');

    const { model: archive, run: archiveRun } = startScenario('archive-protocol-test', { ranks: { archive: 6 } });

    expect(coreAxisProtocolTier(archiveRun, 'archive')).toBe(3);
    expect(archiveRun.energy).toBeGreaterThanOrEqual(5);
    expect(archiveRun.hand.length).toBeGreaterThanOrEqual(7);

    emptyWave(archiveRun);
    archive.update(16);

    expect(archiveRun.phase).toBe('reward');
    expect(archiveRun.rewardChoices).toHaveLength(5);
    expect(archiveRun.rewardChoices.some((choice) => choice.type === 'relic')).toBe(true);
  });

  it('offers and applies Core Axis Protocol reward infusions', () => {
    const { model: offerModel, run: offerRun } = startScenario('protocol-infusion-offer-test', {
      ranks: { fieldcraft: 6, engineering: 6, command: 6, archive: 6 },
    });
    emptyWave(offerRun);

    offerModel.update(16);

    const protocolChoices = offerRun.rewardChoices.filter((choice) => choice.type === 'axisProtocol');
    expect(protocolChoices.length).toBeGreaterThan(0);
    expect(protocolChoices.every((choice) => `${choice.rewardId}`.startsWith('axisProtocol:'))).toBe(true);

    const applyProtocol = (axis: 'fieldcraft' | 'engineering' | 'command' | 'archive') => {
      const { model, run } = startScenario(`protocol-infusion-${axis}`, { ranks: { [axis]: 6 } });
      run.phase = 'reward';
      run.wave = 1;
      run.rewardChoices = [
        {
          choiceId: `axisProtocol:${axis}:test`,
          type: 'axisProtocol',
          rewardId: `axisProtocol:${axis}`,
          name: `${axis} protocol`,
          description: 'Protocol test.',
        },
      ];
      return { model, run };
    };

    const fieldcraft = applyProtocol('fieldcraft');
    const fieldCharge = fieldcraft.run.charge;
    fieldcraft.model.chooseReward('axisProtocol:fieldcraft:test');
    expect(fieldcraft.run.charge).toBeGreaterThan(fieldCharge);
    expect(fieldcraft.run.axisMomentum.fieldcraft).toBeGreaterThan(0);
    expect(fieldcraft.run.stats.reactionsTriggered).toBeGreaterThan(0);

    const engineering = applyProtocol('engineering');
    engineering.run.towers = [
      { id: 'protocol-tower', kind: 'emberCoil', x: 1, y: 3, level: 1, branches: { damage: 0, range: 0, tempo: 0 }, cooldown: 1, buffUntil: 0, shots: 0 },
    ];
    const engineeringScrap = engineering.run.scrap;
    engineering.model.chooseReward('axisProtocol:engineering:test');
    expect(engineering.run.scrap).toBeGreaterThan(engineeringScrap);
    expect(engineering.run.towers[0].level).toBeGreaterThan(1);
    expect(engineering.run.towers[0].branches.damage + engineering.run.towers[0].branches.range + engineering.run.towers[0].branches.tempo).toBeGreaterThan(0);

    const command = applyProtocol('command');
    const commandLives = command.run.lives;
    command.model.chooseReward('axisProtocol:command:test');
    expect(command.run.lives).toBeGreaterThan(commandLives);
    expect(command.run.heroes.map((hero) => hero.kind)).toContain('bulwark');
    expect(command.run.heroes[0].cooldown).toBeLessThan(0);

    const archive = applyProtocol('archive');
    archive.model.chooseReward('axisProtocol:archive:test');
    expect(archive.run.forceRelicNextReward).toBe(true);
    expect(archive.run.discardPile.map((card) => card.cardId)).toEqual(expect.arrayContaining(['salvage_cache', 'relic_probe']));
    expect(archive.run.axisMomentum.archive).toBeGreaterThan(0);
  });

  it('arms active Axis Focus choices with bonuses and director pressure', () => {
    const { model: fieldcraft, run: fieldRun } = startScenario('fieldcraft-focus-test', { ranks: { fieldcraft: 4 } });
    const fieldCharge = fieldRun.charge;

    expect(fieldcraft.setAxisFocus('fieldcraft')).toBe(true);
    fieldcraft.startWave();

    expect(fieldRun.axisFocus).toBe('fieldcraft');
    expect(fieldRun.charge).toBeGreaterThan(fieldCharge);
    expect(fieldRun.axisMomentum.fieldcraft).toBeGreaterThan(0);
    expect(fieldRun.difficultyDirector.focusAxis).toBe('fieldcraft');
    expect(fieldRun.difficultyDirector.focusPressure).toBeGreaterThan(0);

    const { model: engineering, run: engineeringRun } = startScenario('engineering-focus-test', { ranks: { engineering: 6 } });
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 6 });
    expect(engineering.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);
    const towerLevel = engineeringRun.towers[0].level;

    expect(engineering.setAxisFocus('engineering')).toBe(true);
    engineering.startWave();

    expect(engineeringRun.towers[0].buffUntil).toBeGreaterThan(engineeringRun.time);
    expect(engineeringRun.towers[0].level).toBeGreaterThanOrEqual(towerLevel + 1);
    expect(engineeringRun.axisMomentum.engineering).toBeGreaterThan(0);
    expect(engineeringRun.difficultyDirector.focusAxis).toBe('engineering');

    const { model: command, run: commandRun } = startScenario('command-focus-test', { ranks: { command: 6 } });
    const livesBefore = commandRun.lives;

    expect(command.setAxisFocus('command')).toBe(true);
    command.startWave();

    expect(commandRun.lives).toBeGreaterThan(livesBefore);
    expect(commandRun.heroDirective).toBe('guard');
    expect(commandRun.heroes.map((hero) => hero.kind)).toContain('kiteRanger');
    expect(commandRun.axisMomentum.command).toBeGreaterThan(0);
    expect(commandRun.difficultyDirector.focusAxis).toBe('command');

    const { model: archive, run: archiveRun } = startScenario('archive-focus-test', { ranks: { archive: 6 } });
    const handBefore = archiveRun.hand.length;

    expect(archive.setAxisFocus('archive')).toBe(true);
    archive.startWave();

    expect(archiveRun.hand.length).toBeGreaterThan(handBefore);
    expect(archiveRun.energy).toBeGreaterThan(3);
    expect(archiveRun.forceRelicNextReward).toBe(true);
    expect(archiveRun.axisMomentum.archive).toBeGreaterThan(0);
    expect(archiveRun.difficultyDirector.focusAxis).toBe('archive');

    expect(archive.setAxisFocus('fieldcraft')).toBe(false);
  });

  it('completes active axis directives and grants run rewards', () => {
    const { model, run } = startScenario('directive-test');
    run.hand = [oneCard('spill_water', 'spill-1'), oneCard('spill_water', 'spill-2')];
    run.energy = 3;
    run.charge = 0;

    expect(model.playCard('spill-1', { x: 5, y: 5 })).toBe(true);
    expect(model.playCard('spill-2', { x: 6, y: 5 })).toBe(true);

    const directive = run.axisDirectives.find((candidate) => candidate.axis === 'fieldcraft');
    expect(directive?.completed).toBe(true);
    expect(run.charge).toBeGreaterThanOrEqual(2);
    expect(run.axisSurges.fieldcraft).toBe(1);
    expect(run.stats.axisSurgesEarned).toBe(1);
    expect(run.stats.axisDirectivesCompleted).toBe(1);

    run.hand = [oneCard('ignite_patch', 'ignite-free')];
    run.energy = 0;

    expect(model.playCard('ignite-free', { x: 8, y: 5 })).toBe(true);
    expect(run.energy).toBe(0);
    expect(run.charge).toBeGreaterThanOrEqual(3);
    expect(run.axisSurges.fieldcraft).toBe(0);
    expect(run.stats.axisSurgesSpent).toBe(1);
  });

  it('spends engineering surges on stronger discounted builds', () => {
    const { model, run } = startScenario('engineering-surge-test');
    giveCard(run, 'build_ember', { energy: 0, scrap: 1 });
    run.axisSurges.engineering = 1;

    expect(model.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);

    expect(run.scrap).toBe(0);
    expect(run.towers).toHaveLength(1);
    expect(run.towers[0].level).toBe(2);
    expect(run.towers[0].buffUntil).toBeGreaterThan(run.time);
    expect(run.axisSurges.engineering).toBe(0);
    expect(run.stats.axisSurgesSpent).toBe(1);
  });

  it('spends command and archive surges on matching deck plays', () => {
    const { model, run } = startScenario('command-archive-surge-test');

    giveCard(run, 'recruit_ranger', { energy: 0 });
    run.axisSurges.command = 1;
    const livesBefore = run.lives;

    expect(model.playCard('recruit_ranger-test')).toBe(true);
    expect(run.heroes).toHaveLength(1);
    expect(run.heroDirective).toBe('attack');
    expect(run.lives).toBe(livesBefore + 1);
    expect(run.axisSurges.command).toBe(0);

    run.hand = [oneCard('relic_probe'), oneCard('spill_water', 'draw-card')];
    run.drawPile = [oneCard('ignite_patch', 'drawn-ignite')];
    run.energy = 0;
    run.axisSurges.archive = 1;

    expect(model.playCard('relic_probe-test')).toBe(true);
    expect(run.forceRelicNextReward).toBe(true);
    expect(run.energy).toBe(1);
    expect(run.hand.some((card) => card.instanceId === 'drawn-ignite')).toBe(true);
    expect(run.axisSurges.archive).toBe(0);
    expect(run.stats.axisSurgesSpent).toBe(2);
  });

  it('offers axis mastery branches after completed directives', () => {
    const { model, run } = startScenario('mastery-reward-test');
    run.hand = [oneCard('spill_water', 'spill-1'), oneCard('ignite_patch', 'ignite-1')];
    run.energy = 3;
    run.charge = 0;

    expect(model.playCard('spill-1', { x: 5, y: 5 })).toBe(true);
    expect(model.playCard('ignite-1', { x: 6, y: 5 })).toBe(true);
    emptyWave(run);

    model.update(16);

    const masteryChoices = run.rewardChoices.filter((choice) => choice.type === 'axisMastery');
    expect(run.phase).toBe('reward');
    expect(masteryChoices).toHaveLength(2);
    expect(masteryChoices.map((choice) => choice.rewardId)).toEqual(
      expect.arrayContaining(['fieldcraft_flowChannels', 'fieldcraft_combustionLens']),
    );

    const flowChoice = masteryChoices.find((choice) => choice.rewardId === 'fieldcraft_flowChannels');
    if (!flowChoice) throw new Error('Flow Channels was not offered');
    model.chooseReward(flowChoice.choiceId);

    expect(run.axisMasteries).toContain('fieldcraft_flowChannels');
    expect(run.stats.axisMasteriesClaimed).toBe(1);
    expect(run.charge).toBeGreaterThanOrEqual(3);
  });

  it('axis mastery branches change engineering, command, and archive systems', () => {
    const { model: engineering, run: engineeringRun } = startScenario('engineering-mastery-test');
    engineeringRun.axisMasteries.push('engineering_reinforcedPads');
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 2 });

    expect(engineering.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);
    expect(engineeringRun.scrap).toBeGreaterThanOrEqual(0);
    expect(engineeringRun.towers[0].level).toBe(2);

    const { model: command, run: commandRun } = startScenario('command-mastery-test');
    commandRun.phase = 'reward';
    commandRun.rewardChoices = [
      {
        choiceId: 'axisMastery:command_relayGuard:1',
        type: 'axisMastery',
        rewardId: 'command_relayGuard',
        name: 'Command: Relay Guard',
        description: 'Test mastery.',
      },
    ];
    const baseLives = commandRun.baseLives;
    const lives = commandRun.lives;

    command.chooseReward('axisMastery:command_relayGuard:1');

    expect(commandRun.axisMasteries).toContain('command_relayGuard');
    expect(commandRun.baseLives).toBe(baseLives + 1);
    expect(commandRun.lives).toBeGreaterThan(lives);

    const { model: archive, run: archiveRun } = startScenario('archive-mastery-test');
    archiveRun.axisMasteries.push('archive_deepScry');
    emptyWave(archiveRun);

    archive.update(16);

    expect(archiveRun.phase).toBe('reward');
    expect(archiveRun.rewardChoices).toHaveLength(4);
  });

  it('builds axis momentum and feeds it back into all core systems', () => {
    const { model: fieldcraft, run: fieldRun } = startScenario('fieldcraft-momentum-test');
    giveCard(fieldRun, 'spill_water', { energy: 1 });

    expect(fieldcraft.playCard('spill_water-test', { x: 5, y: 5 })).toBe(true);
    expect(fieldRun.axisMomentum.fieldcraft).toBe(1);
    expect(fieldRun.stats.axisMomentumGained).toBe(1);

    const { model: engineering, run: engineeringRun } = startScenario('engineering-momentum-test');
    engineeringRun.axisMomentum.engineering = 3;
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 2 });

    expect(engineering.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);
    expect(engineeringRun.scrap).toBeGreaterThanOrEqual(0);
    expect(engineeringRun.axisMomentum.engineering).toBe(4);

    const { model: route, run: routeRun } = startScenario('route-momentum-test');
    routeRun.phase = 'route';
    routeRun.wave = 2;
    routeRun.routeChoices = [standardRoute('route:standard:2:0', 'Momentum route test.')];

    route.chooseRoute('route:standard:2:0');

    expect(routeRun.axisMomentum.archive).toBe(1);
    expect(routeRun.axisMomentum.command).toBe(1);

    const { model: archive, run: archiveRun } = startScenario('archive-momentum-test');
    archiveRun.axisMomentum.archive = 4;
    emptyWave(archiveRun);

    archive.update(16);

    expect(archiveRun.phase).toBe('reward');
    expect(archiveRun.rewardChoices).toHaveLength(4);
  });

  it('spends axis momentum on active techniques for each core axis', () => {
    const { model: fieldcraft, run: fieldRun } = startScenario('fieldcraft-technique-test');
    fieldRun.phase = 'wave';
    fieldRun.axisMomentum.fieldcraft = 3;
    const maxHp = ENEMY_DEFS.thornback.hp;
    fieldRun.enemies = [targetEnemy('fieldcraft-target', 'thornback', maxHp, 140)];

    expect(canUseAxisTechnique(fieldRun, 'fieldcraft')).toBe(true);
    expect(fieldcraft.useAxisTechnique('fieldcraft')).toBe(true);
    expect(fieldRun.axisMomentum.fieldcraft).toBe(0);
    expect(fieldRun.enemies[0].hp).toBeLessThan(maxHp);
    expect(fieldRun.charge).toBe(1);
    expect(fieldRun.physicsEvents.some((event) => event.includes('Catalyze Front'))).toBe(true);
    expect(fieldRun.stats.axisTechniquesUsed).toBe(1);
    expect(fieldcraft.useAxisTechnique('fieldcraft')).toBe(false);

    const { model: engineering, run: engineeringRun } = startScenario('engineering-technique-test');
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 5 });
    expect(engineering.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);
    engineeringRun.axisMomentum.engineering = 3;
    const towerLevel = engineeringRun.towers[0].level;
    const scrapBefore = engineeringRun.scrap;

    expect(engineering.useAxisTechnique('engineering')).toBe(true);
    expect(engineeringRun.axisMomentum.engineering).toBeLessThan(3);
    expect(engineeringRun.towers[0].level).toBe(towerLevel + 1);
    expect(engineeringRun.towers[0].buffUntil).toBeGreaterThan(engineeringRun.time);
    expect(engineeringRun.scrap).toBeGreaterThanOrEqual(scrapBefore + 1);
    expect(engineeringRun.overclockUntil).toBeGreaterThan(engineeringRun.time);

    const { model: command, run: commandRun } = startScenario('command-technique-test');
    commandRun.axisMomentum.command = 3;
    const livesBefore = commandRun.lives;

    expect(command.useAxisTechnique('command')).toBe(true);
    expect(commandRun.axisMomentum.command).toBe(0);
    expect(commandRun.heroes.map((hero) => hero.kind)).toContain('kiteRanger');
    expect(commandRun.heroDirective).toBe('guard');
    expect(commandRun.lives).toBeGreaterThan(livesBefore);
    expect(commandRun.stats.commandsIssued).toBe(1);

    const { model: archive, run: archiveRun } = startScenario('archive-technique-test');
    archiveRun.axisMomentum.archive = 3;
    archiveRun.energy = 0;
    archiveRun.hand = [];
    archiveRun.drawPile = [oneCard('spill_water', 'draw-1'), oneCard('ignite_patch', 'draw-2')];

    expect(archive.useAxisTechnique('archive')).toBe(true);
    expect(archiveRun.axisMomentum.archive).toBe(0);
    expect(archiveRun.hand.map((card) => card.instanceId)).toEqual(['draw-1', 'draw-2']);
    expect(archiveRun.energy).toBe(1);
    expect(archiveRun.forceRelicNextReward).toBe(true);
  });

  it('unlocks axis breakthrough tiers and feeds later systems', () => {
    const { model: fieldcraft, run: fieldRun } = startScenario('fieldcraft-breakthrough-test');
    fieldRun.axisMomentum.fieldcraft = 1;
    giveCard(fieldRun, 'spill_water', { energy: 1 });
    fieldRun.charge = 0;

    expect(fieldcraft.playCard('spill_water-test', { x: 5, y: 5 })).toBe(true);
    expect(axisBreakthroughTier(fieldRun, 'fieldcraft')).toBe(1);
    expect(fieldRun.charge).toBeGreaterThanOrEqual(1);
    expect(fieldRun.stats.axisBreakthroughsUnlocked).toBe(1);

    fieldRun.axisMomentum.fieldcraft = 3;
    fieldRun.axisBreakthroughs.fieldcraft = 1;
    giveCard(fieldRun, 'oil_slick', { energy: 1 });

    expect(fieldcraft.playCard('oil_slick-test', { x: 6, y: 5 })).toBe(true);
    expect(axisBreakthroughTier(fieldRun, 'fieldcraft')).toBeGreaterThanOrEqual(2);
    expect(canUseAxisTechnique(fieldRun, 'fieldcraft')).toBe(true);

    const { model: engineering, run: engineeringRun } = startScenario('engineering-breakthrough-test');
    engineeringRun.axisMomentum.engineering = 1;
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 4 });

    expect(engineering.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);
    expect(axisBreakthroughTier(engineeringRun, 'engineering')).toBe(1);
    expect(engineeringRun.towers[0].buffUntil).toBeGreaterThan(engineeringRun.time);

    const { model: command, run: commandRun } = startScenario('command-breakthrough-test');
    commandRun.phase = 'route';
    commandRun.wave = 2;
    commandRun.axisMomentum.command = 1;
    const commandLives = commandRun.lives;
    commandRun.routeChoices = [standardRoute('route:standard:command-breakthrough', 'Command breakthrough route.')];

    command.chooseRoute('route:standard:command-breakthrough');
    expect(axisBreakthroughTier(commandRun, 'command')).toBe(1);
    expect(commandRun.lives).toBeGreaterThan(commandLives);

    commandRun.axisMomentum.command = 2;
    commandRun.axisBreakthroughs.command = 3;
    expect(command.useAxisTechnique('command')).toBe(true);
    expect(commandRun.heroes.map((hero) => hero.kind)).toEqual(expect.arrayContaining(['kiteRanger', 'bulwark']));

    const { model: archive, run: archiveRun } = startScenario('archive-breakthrough-test');
    archiveRun.phase = 'route';
    archiveRun.wave = 2;
    archiveRun.axisMomentum.archive = 1;
    archiveRun.routeChoices = [standardRoute('route:standard:archive-breakthrough', 'Archive breakthrough route.')];

    archive.chooseRoute('route:standard:archive-breakthrough');
    expect(axisBreakthroughTier(archiveRun, 'archive')).toBe(1);
    expect(archiveRun.forceRelicNextReward).toBe(true);

    archiveRun.axisBreakthroughs.archive = 2;
    archiveRun.axisMomentum.archive = 2;
    archiveRun.phase = 'planning';
    expect(canUseAxisTechnique(archiveRun, 'archive')).toBe(true);
  });

  it('offers axis keystone branches from breakthrough progress', () => {
    const { model, run } = startScenario('axis-keystone-offer-test');
    run.axisBreakthroughs.fieldcraft = 2;
    emptyWave(run);

    model.update(16);

    const keystoneChoices = run.rewardChoices.filter((choice) => choice.type === 'axisKeystone');
    expect(run.phase).toBe('reward');
    expect(keystoneChoices).toHaveLength(2);
    expect(keystoneChoices.map((choice) => choice.rewardId)).toEqual(
      expect.arrayContaining(['fieldcraft_reactionBloom', 'fieldcraft_thermalSiphon']),
    );

    const reactionBloom = keystoneChoices.find((choice) => choice.rewardId === 'fieldcraft_reactionBloom');
    if (!reactionBloom) throw new Error('Reaction Bloom was not offered');
    model.chooseReward(reactionBloom.choiceId);

    expect(run.axisKeystones).toContain('fieldcraft_reactionBloom');
    expect(run.stats.axisKeystonesClaimed).toBe(1);
    expect(AXIS_KEYSTONE_DEFS.fieldcraft_reactionBloom.axis).toBe('fieldcraft');
  });

  it('axis keystones change field, tower, command, and archive systems', () => {
    const { model: fieldcraft, run: fieldRun } = startScenario('fieldcraft-keystone-test');
    fieldRun.axisKeystones.push('fieldcraft_reactionBloom');
    giveCard(fieldRun, 'spill_water', { energy: 1 });
    fieldRun.charge = 0;

    expect(fieldcraft.playCard('spill_water-test', { x: 5, y: 5 })).toBe(true);
    expect(fieldRun.charge).toBeGreaterThanOrEqual(1);
    expect(fieldRun.stats.reactionsTriggered).toBeGreaterThanOrEqual(2);

    const { model: engineering, run: engineeringRun } = startScenario('engineering-keystone-test');
    engineeringRun.axisKeystones.push('engineering_autoForge');
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 5 });

    expect(engineering.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);
    expect(engineeringRun.towers[0].level).toBe(2);
    expect(engineeringRun.towers[0].buffUntil).toBeGreaterThan(engineeringRun.time);

    const { model: command, run: commandRun } = startScenario('command-keystone-test');
    commandRun.axisKeystones.push('command_battleStandard');
    commandRun.heroes = [{ id: 'hero-test', kind: 'kiteRanger', x: 0, y: 0, cooldown: 2, powerups: [] }];
    giveCard(commandRun, 'command_guard', { energy: 1 });
    const commandLives = commandRun.lives;

    expect(command.playCard('command_guard-test')).toBe(true);
    expect(commandRun.lives).toBeGreaterThan(commandLives);
    expect(commandRun.heroes[0].cooldown).toBeLessThan(0);

    const { model: archive, run: archiveRun } = startScenario('archive-keystone-test');
    archiveRun.axisKeystones.push('archive_deckScribe');
    offerOverclock(archiveRun);

    archive.chooseReward('card:overclock:1');

    expect(archiveRun.discardPile.filter((card) => card.cardId === 'overclock')).toHaveLength(2);
  });

  it('activates pair resonances from breakthrough pairs', () => {
    const { run } = startScenario('axis-resonance-activation-test');

    run.axisBreakthroughs.fieldcraft = 2;
    run.axisBreakthroughs.engineering = 2;
    run.axisBreakthroughs.command = 2;
    run.axisBreakthroughs.archive = 2;

    expect(activeAxisResonances(run).map((resonance) => resonance.id)).toEqual(
      expect.arrayContaining([
        'fieldcraft_engineering',
        'fieldcraft_command',
        'fieldcraft_archive',
        'engineering_command',
        'engineering_archive',
        'command_archive',
      ]),
    );

    run.axisBreakthroughs.command = 1;

    expect(activeAxisResonances(run).map((resonance) => resonance.id)).not.toEqual(
      expect.arrayContaining(['fieldcraft_command', 'engineering_command', 'command_archive']),
    );
  });

  it('axis resonances deepen reward, route, and planning branches', () => {
    const { model: rewardModel, run: rewardRun } = startScenario('fieldcraft-archive-resonance-test');
    rewardRun.axisBreakthroughs.fieldcraft = 2;
    rewardRun.axisBreakthroughs.archive = 2;
    emptyWave(rewardRun);

    rewardModel.update(16);

    expect(rewardRun.phase).toBe('reward');
    expect(rewardRun.rewardChoices).toHaveLength(5);

    const { model: routeModel, run: routeRun } = startScenario('engineering-archive-resonance-test');
    routeRun.axisBreakthroughs.engineering = 2;
    routeRun.axisBreakthroughs.archive = 2;
    offerOverclock(routeRun);

    routeModel.chooseReward('card:overclock:1');

    expect(routeRun.routeChoices).toHaveLength(5);

    const { model: planningModel, run: planningRun } = startScenario('command-archive-resonance-test');
    planningRun.axisBreakthroughs.command = 2;
    planningRun.axisBreakthroughs.archive = 2;
    planningRun.phase = 'route';
    planningRun.wave = 2;
    planningRun.hand = [];
    planningRun.discardPile = [];
    planningRun.drawPile = [
      oneCard('build_ember', 'draw-1'),
      oneCard('build_bloom', 'draw-2'),
      oneCard('spill_water', 'draw-3'),
      oneCard('ignite_patch', 'draw-4'),
      oneCard('overclock', 'draw-5'),
      oneCard('seed_barrier', 'draw-6'),
    ];
    planningRun.routeChoices = [standardRoute('route:standard:command-archive', 'Command archive resonance route.')];

    planningModel.chooseRoute('route:standard:command-archive');

    expect(planningRun.energy).toBe(4);
    expect(planningRun.hand).toHaveLength(6);
  });

  it('axis resonances amplify field, engineering, and command techniques', () => {
    const { model: fieldModel, run: fieldRun } = startScenario('fieldcraft-command-resonance-test');
    fieldRun.phase = 'wave';
    fieldRun.axisBreakthroughs.fieldcraft = 2;
    fieldRun.axisBreakthroughs.command = 2;
    fieldRun.axisMomentum.fieldcraft = 2;
    fieldRun.heroes = [{ id: 'hero-test', kind: 'kiteRanger', x: 0, y: 0, cooldown: 1, powerups: [] }];
    fieldRun.enemies = [targetEnemy('field-resonance-target', 'thornback', ENEMY_DEFS.thornback.hp, 140)];

    expect(fieldModel.useAxisTechnique('fieldcraft')).toBe(true);
    expect(fieldRun.heroDirective).toBe('attack');
    expect(fieldRun.heroes[0].cooldown).toBeLessThan(0);

    const { model: engineeringModel, run: engineeringRun } = startScenario('fieldcraft-engineering-resonance-test');
    engineeringRun.axisBreakthroughs.fieldcraft = 2;
    engineeringRun.axisBreakthroughs.engineering = 2;
    engineeringRun.axisMomentum.engineering = 2;
    giveCard(engineeringRun, 'build_ember', { energy: 1, scrap: 5 });
    expect(engineeringModel.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);
    const chargeBefore = engineeringRun.charge;

    expect(engineeringModel.useAxisTechnique('engineering')).toBe(true);
    expect(engineeringRun.charge).toBeGreaterThan(chargeBefore);
    expect(engineeringRun.physicsEvents.some((event) => event.includes('Elemental Machinery'))).toBe(true);

    const { model: commandModel, run: commandRun } = startScenario('engineering-command-resonance-test');
    commandRun.axisBreakthroughs.engineering = 2;
    commandRun.axisBreakthroughs.command = 2;
    commandRun.axisMomentum.command = 2;
    giveCard(commandRun, 'build_ember', { energy: 1, scrap: 5 });
    expect(commandModel.playCard('build_ember-test', { x: 1, y: 3 })).toBe(true);

    expect(commandModel.useAxisTechnique('command')).toBe(true);
    expect(commandRun.towers[0].buffUntil).toBeGreaterThan(commandRun.time);
    expect(commandRun.log.some((entry) => entry.includes('War Rig'))).toBe(true);
  });

  it('difficulty director adapts enemy budget to player power', () => {
    const { model: weakModel, run: weakRun } = startScenario('director-weak-test');
    prepareDirectorRoute(weakRun);
    weakRun.scrap = 0;
    weakRun.charge = 0;
    weakRun.hand = [];

    weakModel.startWave();

    const { model: strongModel, run: strongRun } = startScenario('director-strong-test');
    strengthenForDirector(strongRun);

    strongModel.startWave();

    expect(strongRun.difficultyDirector.playerPower).toBeGreaterThan(strongRun.difficultyDirector.expectedPower);
    expect(weakRun.difficultyDirector.playerPower).toBeLessThan(weakRun.difficultyDirector.expectedPower);
    expect(strongRun.difficultyDirector.adaptivePressure).toBeGreaterThan(weakRun.difficultyDirector.adaptivePressure);
    expect(strongRun.difficultyDirector.directorBudget).toBeGreaterThan(weakRun.difficultyDirector.directorBudget);
    expect(strongRun.log.some((entry) => entry.includes('Difficulty Director'))).toBe(true);
  });

  it('difficulty director spends pressure on affixes, minibosses, and multi-pack synergies', () => {
    const { model, run } = startScenario('director-pressure-plan-test');
    strengthenForDirector(run);

    model.startWave();

    expect(run.difficultyDirector.spentBudget).toBeGreaterThan(0);
    expect(run.difficultyDirector.synergies).toEqual(expect.arrayContaining(['armoredVanguard', 'fractureRush', 'volatileScreen']));
    expect(run.difficultyDirector.affixes.length).toBeGreaterThan(0);
    expect(run.difficultyDirector.minibosses.length).toBeGreaterThan(0);
    expect(run.spawnQueue.some((spawn) => (spawn.affixes?.length ?? 0) > 0)).toBe(true);
    expect(run.spawnQueue.some((spawn) => spawn.miniboss)).toBe(true);
  });

  it('difficulty director spawns enemies with active pressure modifiers', () => {
    const { model, run } = startScenario('director-modified-spawn-test');
    strengthenForDirector(run);

    model.startWave();

    const minibossSpawn = run.spawnQueue.find((spawn) => spawn.miniboss);
    if (!minibossSpawn?.miniboss) throw new Error('director did not schedule a miniboss');
    run.waveTime = minibossSpawn.at;
    model.update(16);

    const miniboss = run.enemies.find((enemy) => enemy.miniboss === minibossSpawn.miniboss);
    if (!miniboss) throw new Error('miniboss did not spawn');
    const baseHp = ENEMY_DEFS[miniboss.kind].hp;

    expect(miniboss.elite).toBe(true);
    expect(miniboss.maxHp).toBeGreaterThan(baseHp * 2);
    expect(run.enemies.some((enemy) => (enemy.affixes?.length ?? 0) > 0)).toBe(true);
  });

  it('offers and arms axis trials from route choices', () => {
    const { model, run } = startScenario('axis-trial-route-test');
    offerOverclock(run);

    model.chooseReward('card:overclock:1');

    const trialChoice = run.routeChoices.find((choice) => choice.trial);
    if (!trialChoice?.trial) throw new Error('no axis trial route was offered');
    expect(trialChoice.threat).toBeGreaterThan(ROUTE_NODE_DEFS[trialChoice.type].threat);

    const trial = AXIS_TRIAL_DEFS[trialChoice.trial];
    model.chooseRoute(trialChoice.choiceId);

    expect(run.phase).toBe('planning');
    expect(run.activeTrial).toBe(trial.id);
    expect(run.stats.axisTrialsTaken).toBe(1);
    expect(run.axisMomentum[trial.axis]).toBeGreaterThan(0);
  });

  it('axis trials add wave pressure and pay clear rewards', () => {
    const cases: Array<{ trial: AxisTrialId; wave: number; expectedKind: EnemyKind; physicsText?: string }> = [
      { trial: 'fieldcraft_volatileFront', wave: 4, expectedKind: 'oilSlug', physicsText: 'Volatile Front' },
      { trial: 'engineering_armoredColumn', wave: 5, expectedKind: 'ironMite' },
      { trial: 'command_splitAssault', wave: 4, expectedKind: 'glassWisp' },
      { trial: 'archive_relicAudit', wave: 4, expectedKind: 'relicEater' },
    ];

    for (const trialCase of cases) {
      const { model, run } = startScenario(`axis-trial-${trialCase.trial}`);
      const trial = AXIS_TRIAL_DEFS[trialCase.trial];
      run.phase = 'route';
      run.wave = trialCase.wave;
      run.routeChoices = [
        {
          choiceId: `trial:${trialCase.trial}`,
          type: 'standard',
          name: 'Trial Route',
          description: 'Axis trial test.',
          threat: ROUTE_NODE_DEFS.standard.threat + trial.threat,
          trial: trialCase.trial,
        },
      ];

      model.chooseRoute(`trial:${trialCase.trial}`);
      expect(run.activeTrial).toBe(trialCase.trial);

      model.startWave();

      expect(run.spawnQueue.some((spawn) => spawn.kind === trialCase.expectedKind)).toBe(true);
      if (trialCase.physicsText) {
        expect(run.physicsEvents.some((event) => event.includes(trialCase.physicsText ?? ''))).toBe(true);
      }

      run.spawnQueue = [];
      run.enemies = [];
      model.update(16);

      expect(run.phase).toBe('reward');
      expect(run.activeTrial).toBeNull();
      expect(run.stats.axisTrialsTaken).toBe(1);
      expect(run.stats.axisTrialsCleared).toBe(1);
      expect(run.axisSurges[trial.axis]).toBe(1);
      expect(run.axisMomentum[trial.axis]).toBeGreaterThanOrEqual(3);
    }
  });

  it('persists profile unlocks after a defeated run reaches thresholds', () => {
    const storage = new MemoryStorage();
    const { model, run } = startScenario('unlock-test', { storage });
    run.phase = 'wave';
    run.wave = 3;
    run.lives = 0;

    model.update(16);

    expect(model.profile.runs).toBe(1);
    expect(model.profile.unlockedHeroes).toContain('bulwark');
    expect(model.profile.unlockedRelics).toContain('livingLedger');
    expect(model.profile.coreAxes.archive).toBeGreaterThan(0);
  });
});
