/** Test-only wiring for a real tactical host and client on clone-isolated ports. */
import { test } from 'vitest';
import { compareWorkerMessages, createMicrotaskTransport } from './microtask-transport.js';
import { createTacticalWorkerHost3D } from '../experimental/tactical/tactical-worker-host.js';
import { createTacticalWorkerClient3D } from '../experimental/tactical/tactical-worker-client.js';
import type { Wire } from '../experimental/tactical/tactical-worker-wire.js';
import type { TacticalPreviewEditor3D } from '../experimental/tactical/tactical-previews.js';
import type {
  TacticalSession3D,
  TacticalValue,
} from '../experimental/tactical/tactical-session-view.js';

export function workerPair<Game extends TacticalValue, Command extends TacticalValue>(
  name: string,
  session: TacticalSession3D<Game>,
  stage: (editor: TacticalPreviewEditor3D<Game>, command: Command) => void,
  timeoutMs?: number,
) {
  const { ports, sent, closed, setRewrite: intercept, deliver } = createMicrotaskTransport<Wire>();
  const channel = name + '-channel';
  const host = createTacticalWorkerHost3D(ports[1], session, stage, channel);
  const client = createTacticalWorkerClient3D<Game, Command>(ports[0], {
    channel,
    worldId: name + '-world',
    gameRulesVersion: name + '-game',
    timeoutMs,
  });
  return { host, client, sent, closed, intercept, deliver };
}

type WorkerFixture = {
  client: { readonly ready: Promise<void>; state: { status: string }; close(): Promise<void> };
  host: { close(): Promise<void> };
};

export async function finishWorker(f: WorkerFixture) {
  if (f.client.state.status !== 'failed') await f.client.close();
  await f.host.close();
}

/** Only tests that request f get an already connected pair. Timing and startup
 * tests still construct their own transport and control its lifetime. */
export function workerTests<F extends WorkerFixture>(
  suite: string,
  fixture: () => F,
  finish: (f: F) => Promise<void>,
) {
  compareWorkerMessages(suite);
  return test.extend<{ f: F }>({
    f: async ({}, use) => {
      const pair = fixture();
      try {
        await pair.client.ready;
        await use(pair);
      } finally {
        await finish(pair);
      }
    },
  });
}
