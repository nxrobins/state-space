import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import {
  createMultiphysicsProfiles3D,
  createMultiphysicsWorld3D,
} from 'state-space-engine/experimental/3d/multiphysics';
import { choiceChannel, choicePass, forecastTimings, lateralOrder } from './choice-client.mjs';
import { createChoiceSession } from './choices.mjs';
import { createSliceSession, pack, sliceTicks, startTick } from './slice.mjs';

// Independent of the speculative implementation. This digest predates this PR, from
// the original #129 worker on the Mac, using all original edits plus the lateral orders.
export const mixedSHA256 = '37e4cbe4321da8272db6bd049de241c32652e76172794c8ca6048fb816f5bf0c';

async function referencePacket(packet) {
  const direct = await createSliceSession();
  direct({ kind: 'init', snapshot: packet.initial });
  const slices = packet.slices.map((s, i) => {
    const edits = structuredClone(s.edits);
    edits[0].push(...lateralOrder(i % 2 === 0 ? 1 : -1)[0]);
    const { views } = direct({ kind: 'preview', tick: s.tick, edits });
    assert.deepEqual(direct({ kind: 'commit', tick: s.tick }), views.at(-1));
    return { tick: s.tick, edits, views };
  });
  const { history } = direct({ kind: 'audit', tick: slices.at(-1).tick + sliceTicks });
  for (const [i, s] of slices.entries())
    s.results = history.slice(i * sliceTicks, (i + 1) * sliceTicks);
  const modified = { ...packet, slices };
  assert.equal(createHash('sha256').update(pack(modified)).digest('hex'), mixedSHA256);
  return modified;
}

async function staleControls(initial, expected) {
  // Park both speculative and foreground continuations so restore/cancel races are reproducible.
  const paused = [];
  const session = await createChoiceSession(() => new Promise((resolve) => paused.push(resolve)));
  const menu = [-1, 1].map(lateralOrder);
  const init = (snapshot) => session({ kind: 'init', snapshot, prepare: true, choices: menu });
  let { generation } = await init(initial);
  const send = (kind, opts = {}) => session({ kind, tick: startTick, generation, ...opts });
  const preview = (id) => send('preview', { requestId: id, edits: lateralOrder(1) });
  // Both choices get a turn even when the client picks the second one immediately.
  for (let turn = 0; turn < 2; turn++) {
    assert.equal(paused.length, 1);
    paused.shift()();
    await Promise.resolve();
  }
  const secondChoice = preview(1);
  while (paused.length) {
    for (const resume of paused.splice(0)) resume();
    await Promise.resolve();
  }
  const early = await secondChoice;
  assert.ok(['in-flight', 'prepared'].includes(early.path));
  assert.deepEqual(early.views, expected.views);
  ({ generation } = await init(initial));
  const first = preview(1);
  await send('cancel', { requestId: 1 });
  const cancelled = assert.rejects(first, /Superseded/);
  const second = preview(2);
  const superseded = assert.rejects(second, /Superseded/);
  const third = preview(3);
  const restored = assert.rejects(third, /Superseded/);
  await assert.rejects(send('commit', { requestId: 1 }), /Stale/);
  await assert.rejects(send('commit', { requestId: 2 }), /Stale/);
  assert.deepEqual(await send('audit'), { live: initial, history: [] });
  const oldGeneration = generation;
  const changed = createMultiphysicsWorld3D(await createMultiphysicsProfiles3D(), initial);
  const edit = changed.prepare(lateralOrder(-1)[0], 0);
  while (edit.advance(256).status === 'running') {
    /* public zero-tick edit */
  }
  const other = changed.commit(edit).result.snapshot;
  assert.equal(other.tick, initial.tick);
  assert.notDeepEqual(other, initial);
  ({ generation } = await init(other));
  assert.notEqual(generation, oldGeneration);
  for (const resume of paused.splice(0)) resume();
  await Promise.all([cancelled, superseded, restored]);
  await assert.rejects(send('commit', { generation: oldGeneration, requestId: 3 }), /Stale/);
  await assert.rejects(
    send('preview', { generation: oldGeneration, requestId: 4, edits: lateralOrder(1) }),
    /Stale/,
  );
  assert.deepEqual((await send('audit')).live, other);
  ({ generation } = await init(initial));
  assert.deepEqual((await send('audit')).history, []);
  // Release the scheduler till both branches are complete.
  while (paused.length) {
    for (const resume of paused.splice(0)) resume();
    await Promise.resolve();
  }
  assert.equal((await send('status')).prepared, 2);
  const hit = await preview(1);
  assert.equal(hit.path, 'prepared');
  assert.deepEqual(hit.views, expected.views);
  await assert.rejects(send('commit', { requestId: 2 }), /Stale/);
  await send('cancel', { requestId: 1 });
  await assert.rejects(send('commit', { requestId: 1 }), /Stale/);
  await assert.rejects(preview(1), /Invalid/);
  assert.deepEqual((await send('audit')).live, initial);
  const replacing = preview(2);
  const obsolete = assert.rejects(replacing, /Superseded/);
  const previous = generation;
  const wait = [[], [], [], []];
  ({ generation } = await send('set-choices', { choices: [wait, menu[0]] }));
  await assert.rejects(send('commit', { generation: previous, requestId: 2 }), /Stale/);
  while (paused.length) {
    for (const resume of paused.splice(0)) resume();
    await Promise.resolve();
  }
  await obsolete;
  const waitPreview = await send('preview', { requestId: 1, edits: wait });
  assert.equal(waitPreview.path, 'prepared');
  const waitReference = await createSliceSession();
  waitReference({ kind: 'init', snapshot: initial });
  assert.deepEqual(
    waitPreview.views,
    waitReference({ kind: 'preview', tick: startTick, edits: wait }).views,
  );
  await send('commit', { requestId: 1 });
  assert.equal(
    (await session({ kind: 'audit', tick: startTick + sliceTicks, generation })).history.length,
    sliceTicks,
  );
}

export async function withChoiceWorker(run) {
  const worker = new Worker(new URL('./node-worker.mjs', import.meta.url), {
    workerData: { twoChoice: true },
  });
  const channel = choiceChannel((data) => worker.postMessage(data));
  worker.on('message', channel.receive);
  worker.on('error', channel.fail);
  worker.on('exit', (code) => channel.fail(Error('Choice worker exited ' + code)));
  try {
    return await run(channel.request);
  } finally {
    await worker.terminate();
  }
}

export async function verifyChoices(packet) {
  const reference = await referencePacket(packet);
  await staleControls(packet.initial, reference.slices[0]);
  const runs = {};
  await withChoiceWorker(async (request) => {
    for (const prepare of [false, true]) {
      const send = choicePass(request, prepare);
      const rows = [];
      for (let round = 0; round < 2; round++) {
        await send({ kind: 'init', snapshot: reference.initial });
        for (const { tick, edits, views } of reference.slices) {
          const before = performance.now();
          if (prepare) {
            // A controlled prepared-hit measurement. Report the waiting time separately.
            while ((await send({ kind: 'status', tick })).prepared !== 2) {
              if (performance.now() - before > 10000) throw Error('Preparation deadline');
              await delay(5);
            }
          }
          const submitted = performance.now();
          const result = await send({ kind: 'preview', tick, edits });
          const replyMs = performance.now() - submitted;
          assert.deepEqual(result.views, views);
          assert.equal(result.path, prepare && tick !== 104 ? 'prepared' : 'fresh');
          assert.deepEqual(await send({ kind: 'commit', tick }), views.at(-1));
          await assert.rejects(send({ kind: 'commit', tick }), /Stale/);
          if (round)
            rows.push({
              tick,
              path: result.path,
              prepareWaitMs: submitted - before,
              workerMs: result.workerMs,
              replyMs,
            });
        }
        const audit = await send({
          kind: 'audit',
          tick: reference.slices.at(-1).tick + sliceTicks,
        });
        assert.deepEqual(
          audit.history,
          reference.slices.flatMap((s) => s.results),
        );
        assert.deepEqual(audit.live, reference.slices.at(-1).results.at(-1).snapshot);
      }
      runs[prepare ? 'twoChoice' : 'fresh'] = {
        raw: rows,
        timings: forecastTimings(rows, 'replyMs'),
      };
    }
  });
  return {
    reference,
    report: {
      packetSHA256: mixedSHA256,
      exactTicks: reference.slices.length * sliceTicks,
      staleControls: true,
      runs,
    },
  };
}
