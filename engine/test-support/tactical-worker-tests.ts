/** Test-only wiring for a real tactical host and client on clone-isolated ports. */
import { test } from 'vitest';
import { MAT } from '../experimental/3d.js';
import type { StructuralSnapshot3D } from '../experimental/structural/structural-world-core.js';
import { structuralCube } from './tactical-fixtures.js';
import { compareWorkerMessages, createMicrotaskTransport } from './microtask-transport.js';
import { createTacticalWorkerHost3D } from '../experimental/tactical/tactical-worker-host.js';
import { createTacticalWorkerClient3D } from '../experimental/tactical/tactical-worker-client.js';
import type { Wire } from '../experimental/tactical/tactical-worker-wire.js';
import type { TacticalPreviewEditor3D } from '../experimental/tactical/tactical-previews.js';
import type {
  TacticalSession3D,
  TacticalValue,
} from '../experimental/tactical/tactical-session-view.js';

export function stoneWorld(thermal: number, integrity?: number) {
  const world = structuralCube(4);
  world.setCell(1, 1, 1, MAT.STONE, thermal);
  if (integrity !== undefined) world.setIntegrity(1, 1, 1, integrity);
  return world;
}

export function reportInput(
  name: string,
  terrain: StructuralSnapshot3D,
  flask?: StructuralSnapshot3D,
) {
  return {
    worldId: name + '-world',
    gameRulesVersion: name + '-game',
    terrain,
    game: { ap: 2 },
    reservoirs: flask ? [{ id: 'flask', terrain: flask }] : [],
  };
}

// Interceptors run on a cloned wire message, after recording the original send.
// Installing one replaces the previous interceptor. Tests choose the delivery order.
export function workerTransport() {
  const transport = createMicrotaskTransport<Wire>();
  function reply(kind: string, change: (message: Wire) => Wire | null) {
    transport.setRewrite((m, side) => (side === 1 && m.kind === kind ? change(m) : m));
  }
  return {
    ...transport,
    holdReplies(...kinds: string[]) {
      const held = new Map<string, Wire>();
      transport.setRewrite((m, side) => {
        if (side !== 1 || !kinds.includes(m.kind)) return m;
        held.set(m.kind, m);
        return null;
      });
      return held;
    },
    dropReply(kind: string) {
      reply(kind, () => null);
    },
    replyWithProtocol(kind: string, protocol: string) {
      reply(kind, (m) => ({ ...m, protocol }) as Wire);
    },
    changeReply<T>(kind: string, change: (payload: T) => void) {
      reply(kind, (m) => {
        change(m.payload as T);
        return m;
      });
    },
  };
}

export function workerPair<Game extends TacticalValue, Command extends TacticalValue>(
  name: string,
  session: TacticalSession3D<Game>,
  overrides: Partial<Pick<TacticalSession3D<Game>, 'queries' | 'branch' | 'commit'>>,
  stage: (editor: TacticalPreviewEditor3D<Game>, command: Command) => void,
  timeoutMs?: number,
) {
  const transport = workerTransport();
  const { ports } = transport;
  const channel = name + '-channel';
  const host = createTacticalWorkerHost3D(
    ports[1],
    {
      ...session,
      get revision() {
        return session.revision;
      },
      ...overrides,
    },
    stage,
    channel,
  );
  const client = createTacticalWorkerClient3D<Game, Command>(ports[0], {
    channel,
    worldId: name + '-world',
    gameRulesVersion: name + '-game',
    timeoutMs,
  });
  return {
    ...transport,
    host,
    client,
    session,
    intercept: transport.setRewrite,
    deliver: (message: Wire | undefined) => transport.deliver(0, message),
  };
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
