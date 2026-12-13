/** Inert, clone-isolated tactical worker fixtures for both capture modes. */
import { expect, vi } from 'vitest';
import { createMicrotaskTransport } from './microtask-transport.js';
import { MAT } from '../experimental/3d.js';
import { seed, observe, type Spec } from '../experimental/terrain/terrain-motion.fixtures.js';
import { type StructuralSnapshot3D } from '../experimental/structural/structural-world-core.js';
import {
  createTacticalSessionCore3D,
  type TacticalSimulationFactory3D,
} from '../experimental/tactical/tactical-session-core.js';
import type {
  TacticalCommit3D,
  TacticalSessionPolicy3D,
} from '../experimental/tactical/tactical-session-view.js';
import { createTacticalWorkerClient3D } from '../experimental/tactical/tactical-worker-client.js';
import { createTacticalWorkerHost3D } from '../experimental/tactical/tactical-worker-host.js';
import type { Wire } from '../experimental/tactical/tactical-worker-wire.js';
import type { TacticalPreviewCapture3D } from '../experimental/tactical/tactical-preview-capture.js';

export type Game = { ap: number };
export function workerFixture(kind: 'motion' | 'paths') {
  function fixture(
    options: {
      spec?: Spec;
      terrain?: StructuralSnapshot3D;
      reservoir?: boolean;
      timeout?: number;
      netOverflow?: boolean;
      beforeStep?: () => Promise<void>;
      policy?: TacticalSessionPolicy3D<Game>;
    } = {},
  ) {
    const {
      ports,
      sent,
      closed,
      setRewrite: intercept,
      deliver,
    } = createMicrotaskTransport<Wire>();
    let failRead = false;
    const made = vi.fn(),
      cleaned = vi.fn(),
      read = vi.fn();
    const factory: TacticalSimulationFactory3D = (
      initial,
      domain,
      motion,
      motionLimit,
      paths,
      pathLimit,
    ) => {
      made({ domain, motion, motionLimit, paths, pathLimit });
      let state = structuredClone(initial),
        result: ReturnType<typeof observe>;
      return {
        load(s) {
          state = structuredClone(s);
        },
        async step() {
          await options.beforeStep?.();
          result = observe(state, options.spec);
          state = structuredClone(result.after);
        },
        snapshot: () => state,
        motion: () =>
          options.netOverflow
            ? {
                ...result.motion,
                status: 'overflow',
                requiresReexecution: true,
                moves: [],
                touched: [],
                fragments: [],
              }
            : result.motion,
        paths: () => result.paths,
        close() {
          cleaned(domain);
        },
      };
    };
    const terrain = options.terrain ?? seed([[1, 0, 1, MAT.SAND]]),
      reservoir = seed();
    reservoir.tick = terrain.tick;
    const session = createTacticalSessionCore3D(
      {
        worldId: kind + '-world',
        gameRulesVersion: kind + '-game',
        terrain,
        game: { ap: 2 },
        reservoirs: options.reservoir ? [{ id: 'flask', terrain: reservoir }] : [],
      },
      factory,
      options.policy,
      async () => {},
      kind === 'motion'
        ? (s) => ({
            distances: new Int32Array(s.packedCells.length).fill(-1),
            loads: new Uint32Array(s.packedCells.length),
            capacities: new Uint32Array(s.packedCells.length),
            reactions: new Uint32Array(s.packedCells.length),
          })
        : undefined,
    );
    let latest: TacticalCommit3D<Game>;
    const host = createTacticalWorkerHost3D(
      ports[1],
      {
        ...session,
        get revision() {
          return session.revision;
        },
        commit(branch) {
          latest = session.commit(branch);
          const committed = latest;
          if (kind === 'paths')
            return {
              ...committed,
              paths() {
                read();
                if (failRead) throw Error('fixture paths unavailable');
                return committed.paths();
              },
            };
          return {
            ...latest,
            motion() {
              read();
              if (failRead) throw Error('fixture report unavailable');
              return latest.motion();
            },
          };
        },
      },
      (e, c: Game) => {
        e.setGame(c);
      },
      kind + '-channel',
    );
    const client = createTacticalWorkerClient3D<Game, Game>(ports[0], {
      channel: kind + '-channel',
      worldId: kind + '-world',
      gameRulesVersion: kind + '-game',
      timeoutMs: options.timeout,
    });
    return {
      session,
      host,
      client,
      read,
      made,
      cleaned,
      sent,
      closed,
      latest: () => latest,
      intercept,
      deliver: (m: Wire) => deliver(0, m),
      failRead: (v: boolean) => {
        failRead = v;
      },
    };
  }
  async function commit(
    f: ReturnType<typeof fixture>,
    horizon = 1,
    capture: TacticalPreviewCapture3D = kind === 'motion' ? { motion: {} } : { paths: {} },
  ) {
    const t = f.client.request({ ap: 1 }, horizon, capture);
    expect((await t.result).status).toBe('ready');
    return f.client.commit(t);
  }
  async function finish(f: ReturnType<typeof fixture>) {
    if (f.client.state.status !== 'failed') await f.client.close();
    await f.host.close();
  }

  return { fixture, commit, finish };
}
