import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import * as api from 'state-space-engine/experimental/3d/multiphysics';
import { createCrossingMission } from '../../examples/crossing-mission/mission.mjs';
import { runCrossing } from '../crossing_checkpoint.mjs';
import { hash } from '../liquid_contact_engine.mjs';
import { choicePass } from './choice-client.mjs';
import { crossingBuild, forecastCase } from './score-forecasts.mjs';
import { firstDifference, pack, sliceTicks, startTick, unpack, viewOf } from './slice.mjs';
import { mixedSHA256, withChoiceWorker } from './verify-choices.mjs';
import { restoreSession } from './restore-session.mjs';
import { measureRestores } from './restore-pass.mjs';
import { crossingCells } from './scene.mjs';

function references(packet, turns) {
  // The independent pre-speculation packet binds all edits, including the brake
  // before the lateral impulse at 104, and all four results of every selection.
  assert.equal(hash(pack(packet)), mixedSHA256, 'Frozen ordered crossing changed');
  const rows = [];
  function add(mode, tick, state, command, frames) {
    assert.equal(frames.length, sliceTicks);
    for (const [i, { result }] of frames.entries()) {
      assert.equal(result.snapshot.tick, tick + i + 1);
      assert.equal(result.ticks.length, 1);
      assert.ok(result.edits);
    }
    const decision = forecastCase(mode, tick, state, command);
    rows.push({ decision, input: { state, command }, frames });
  }
  for (const mode of ['continuous', 'checkpoint']) {
    let state = packet.initial;
    for (const [i, { tick, edits, results }] of packet.slices.entries()) {
      assert.equal(tick, startTick + i * sliceTicks);
      assert.equal(state.tick, tick);
      const frames = results.map((result, j) => ({ edits: edits[j], result }));
      add(mode, tick, state, edits, frames);
      state = results.at(-1).snapshot;
    }
  }
  for (const id of ['setup', 'early', 'win', 'unsupported', 'timeout']) {
    const { before, order, frames } = turns.get(id);
    add('mission', before.world.tick, before, order, frames.slice(0, sliceTicks));
  }
  assert.equal(new Set(rows.map(({ decision }) => pack(decision))).size, 53);
  return rows;
}

// A continuous trajectory gets one worker. Each checkpoint gets a new worker
// initialized from that decision's own snapshot, without replaying its prefix.
function replayCrossing(rows) {
  return withChoiceWorker(async (request) => {
    const send = choicePass(request, false);
    const snapshot = rows[0].input.state;
    await send({ kind: 'init', snapshot });
    const expected = [];
    let tick = snapshot.tick;
    for (const { decision, input, frames } of rows) {
      assert.equal(decision.tick, tick);
      const preview = await send({ kind: 'preview', tick, edits: input.command });
      assert.equal(preview.path, 'fresh');
      const views = frames.map(({ result }) => viewOf(result.snapshot));
      assert.deepEqual(preview.views, views);
      assert.deepEqual(await send({ kind: 'commit', tick }), views.at(-1));
      await assert.rejects(send({ kind: 'commit', tick }), /Stale/);
      expected.push(...frames.map(({ result }) => result));
      tick += sliceTicks;
    }
    const audit = await send({ kind: 'audit', tick });
    assert.deepEqual(audit.live, expected.at(-1).snapshot);
    exact(expected, audit.history);
  });
}

function exact(expected, actual) {
  // Compare every field in order, including report work and signed zero.
  assert.equal(firstDifference(expected, actual), null);
}

function checkFaults(packet, turns) {
  const changed = structuredClone(packet);
  const brake = changed.slices.find(({ tick }) => tick === 104);
  assert.equal(brake.edits[0].length, 2);
  brake.edits[0].reverse();
  assert.throws(() => references(changed, turns), /Frozen ordered crossing/);
  const expected = brake.results;
  for (const corrupt of [
    (row) => row.snapshot.tick++,
    (row) => row.ticks.pop(),
    (row) => delete row.edits,
  ]) {
    const actual = structuredClone(expected);
    corrupt(actual[1]);
    assert.throws(() => exact(expected, actual), assert.AssertionError);
  }
}

async function replayMission({ input, frames }) {
  const worker = new Worker(new URL('./mission-forecast.mjs', import.meta.url), {
    workerData: input,
  });
  try {
    const [actual] = await once(worker, 'message');
    exact(frames, actual);
  } finally {
    await worker.terminate();
  }
}

async function rejectCompletedSave(turns) {
  const { before, order, result } = turns.get('early');
  const save = { ...before, orders: [order], world: result.turn.snapshot };
  const active = turns.get('win');
  assert.equal(save.world.tick, 250);
  assert.equal(active.before.world.tick, save.world.tick);
  const closed = createCrossingMission(api, await api.createMultiphysicsProfiles3D(), save);
  assert.equal(closed.state().status, 'lost');
  assert.throws(() => closed.prepare(active.order), /Mission is over/);
  assert.deepEqual(closed.save(), save);
}

// Exercise the browser controller against the real SDK on the hosted CPU. The
// injected display clock waits for a reply and supplies no timing evidence.
async function checkRestorePass(mode, cases) {
  let pending,
    time = 0,
    markers = 0,
    closed = 0;
  const result = await measureRestores({
    mode,
    inputs: cases.map((row) => row.input),
    expected: cases.map((row) => row.frames),
    counts: { frames: 2 },
    clock: () => time,
    open() {
      const run = restoreSession();
      return {
        request(message) {
          if (message.kind === 'load') assert.equal(Object.hasOwn(message, 'command'), false);
          pending = run(structuredClone(message));
          return pending;
        },
        close() {
          closed++;
        },
      };
    },
    boundary: async () => {
      await pending;
      return (time += 1000 / 60);
    },
    draw: async (current, prediction) => {
      crossingCells(current, prediction);
      if (prediction) {
        assert.equal(prediction.tick, cases[markers++].decision.tick + sliceTicks);
      }
    },
  });
  assert.equal(markers, cases.length);
  assert.equal(closed, cases.length);
  assert.equal(result.queries.length, cases.length);
  console.log('Verified restore controller', mode, markers);
}

export async function verifyForecastReferences(bundle, turns) {
  await runCrossing(
    'forecast-references',
    (header) => ({ ...header, status: 'started' }),
    async ({ folder, summary }) => {
      const manifest = JSON.parse(readFileSync(resolve(bundle, 'manifest.json'), 'utf8'));
      assert.equal(manifest.revision, summary.revision);
      for (const name of ['app.js', 'worker.js', 'choice-worker.js', 'index.html', 'packet.json'])
        assert.equal(hash(readFileSync(resolve(bundle, name))), manifest.files[name], name);
      const bytes = readFileSync(resolve(bundle, 'choices.json'), 'utf8');
      assert.equal(hash(bytes), mixedSHA256);
      const packet = unpack(bytes);
      summary.build = crossingBuild(manifest, packet);
      summary.packetSHA256 = mixedSHA256;
      const sdk = import.meta.resolve('state-space-engine/experimental/3d/multiphysics');
      summary.sdkSHA256 = hash(readFileSync(new URL(sdk)));
      const rows = references(packet, turns);
      checkFaults(packet, turns);
      const select = (mode) => rows.filter(({ decision }) => decision.mode === mode);
      const continuous = select('continuous'),
        checkpoints = select('checkpoint'),
        missions = select('mission');
      assert.deepEqual([continuous.length, checkpoints.length, missions.length], [24, 24, 5]);

      // Persist portable, separate input and answer files before starting workers.
      summary.cases = rows.map(({ decision }) => decision);
      const pin = JSON.parse(readFileSync(resolve(bundle, '../windows.json'), 'utf8'));
      assert.equal(pin.sdkSHA256, summary.sdkSHA256);
      for (const [file, data] of [
        ['inputs', rows.map(({ input }) => input)],
        ['expected', rows.map(({ frames }) => frames)],
      ]) {
        const path = resolve(folder, file + '.json');
        writeFileSync(path, pack(data));
        const saved = readFileSync(path, 'utf8');
        exact(data, unpack(saved));
        summary[file + 'SHA256'] = hash(saved);
        assert.equal(hash(saved), pin[file + 'SHA256'], 'Frozen reference changed');
        writeFileSync(resolve(bundle, '..', file + '.json'), saved, { flag: 'wx' });
      }
      await replayCrossing(continuous);
      console.log('Exact continuous forecasts', continuous.length);
      for (const row of checkpoints) await replayCrossing([row]);
      console.log('Exact checkpoint forecasts', checkpoints.length);
      await rejectCompletedSave(turns);
      await checkRestorePass('checkpoint', checkpoints);
      await checkRestorePass('mission', missions);
      for (const row of missions) {
        await replayMission(row);
        console.log('Exact cancelled mission forecast', row.decision.tick, row.input.command);
      }
      summary.exactTicks = rows.reduce((count, row) => count + row.frames.length, 0);
      assert.equal(summary.exactTicks, 212);
      console.log('Verified forecast references', rows.length, 'exact ticks', summary.exactTicks);
    },
    { saveStart: true },
  );
}
