import { choiceChannel } from './choice-client.mjs';
import { cameraAt, framesPerSlice } from './scene.mjs';
import { firstDifference, sliceTicks, viewOf } from './slice.mjs';

function freshWorker() {
  const worker = new Worker('./restore-worker.js', { type: 'module' });
  const channel = choiceChannel((message) => worker.postMessage(message));
  worker.onmessage = ({ data }) => channel.receive(data);
  worker.onerror = (event) => channel.fail(Error(event.message));
  return { request: channel.request, close: () => worker.terminate() };
}

function exact(expected, actual) {
  const difference = firstDifference(expected, actual);
  if (difference) throw Error('Restore mismatch: ' + JSON.stringify(difference));
}

export async function measureRestores({
  mode,
  inputs,
  expected,
  draw,
  boundary,
  clock,
  counts,
  open = freshWorker,
  progress,
}) {
  const frames = [],
    queries = [];
  const mission = mode === 'mission';
  if (inputs.length !== (mission ? 5 : 24) || expected.length !== inputs.length)
    throw Error('Incomplete restore roster');
  for (const [index, { state, command }] of inputs.entries()) {
    const snapshot = mission ? state.world : state;
    const tick = snapshot.tick,
      current = viewOf(snapshot);
    const before = clock(),
      client = open();
    try {
      const ready = await client.request({ kind: 'load', mode, state });
      // Start on readiness, before any frame boundary, delay or extra message.
      const submitted = clock();
      if (ready.tick !== tick || ready.ticks !== 0) throw Error('Invalid load boundary');
      let reply, received, fault, shown;
      client.request({ kind: 'preview', command }).then(
        (value) => {
          received = clock();
          reply = value;
        },
        (error) => {
          fault = error;
        },
      );
      for (let n = 0; n < 120; n++) {
        const stamp = await boundary(),
          callback = clock();
        if (fault) throw fault;
        if (++counts.frames > 4096) throw Error('Battlefield frame bound exceeded');
        const prediction = reply && shown === undefined ? reply.views.at(-1) : null;
        const key = index * framesPerSlice + Math.min(n, framesPerSlice - 1);
        const stages = await draw(current, prediction, cameraAt(key));
        const completed = clock();
        frames.push({
          index,
          tick,
          key,
          visibleTick: current.tick,
          forecastTick: prediction?.tick ?? null,
          stamp,
          callback,
          completed,
          completionMs: completed - stamp,
          workMs: completed - callback,
          ...stages,
        });
        if (prediction) {
          shown = completed;
          const audit = await client.request({ kind: 'finish' });
          const truth = expected[index];
          if (
            reply.path !== 'fresh' ||
            truth.length !== sliceTicks ||
            reply.ticks !== sliceTicks ||
            !(reply.firstTickAt >= reply.receivedAt) ||
            prediction.tick !== tick + sliceTicks
          )
            throw Error('Invalid fresh fourth-tick forecast');
          const views = truth.map(({ result }) => viewOf(result.snapshot));
          exact(views, reply.views);
          if (mission) {
            exact(true, audit.cancelled);
            exact(state, audit.live);
            exact(truth, audit.frames);
          } else {
            exact(views.at(-1), audit.committed);
            exact(truth.at(-1).result.snapshot, audit.live);
            exact(
              truth.map(({ result }) => result),
              audit.history,
            );
          }
          queries.push({
            index,
            tick,
            path: reply.path,
            loadToReadyMs: submitted - before,
            submitted,
            ticksAtReady: ready.ticks,
            receivedAt: reply.receivedAt,
            firstTickAt: reply.firstTickAt,
            workerMs: reply.workerMs,
            transportPreviewMs: received - submitted,
            predictionVisibleMs: completed - submitted,
            exactTicks: reply.ticks,
            outcome: mission ? 'cancelled' : 'committed',
          });
        }
        if (shown !== undefined && n + 1 >= framesPerSlice) break;
      }
      if (shown === undefined) throw Error('Restore frame deadline');
    } finally {
      client.close();
    }
    progress?.(index + 1);
  }
  return { queries, frames };
}
