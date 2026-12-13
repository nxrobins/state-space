import type { MotionJournal3D } from '../experimental/motion-trace.js';
import type { PathJournal3D } from '../experimental/gameplay/path-journal.js';
import { expect, vi } from 'vitest';
import type { Wire } from '../experimental/tactical/tactical-worker-wire.js';
import { workerFixture } from './tactical-worker-fixture.js';
import { recordComparison } from './comparison.js';

type Reports = { motion: MotionJournal3D; paths: PathJournal3D };

/** Same handle, isolation and failure rules on each independently run report endpoint. */
export function captureContract<K extends keyof Reports>(kind: K) {
  const { fixture, commit, finish } = workerFixture(kind);
  return {
    fixture,
    commit,
    finish,
    async reportIdentity() {
      const f = fixture({ reservoir: true });
      await f.client.ready;
      const c = await commit(f, 1);
      const report = await f.client[kind](c);
      recordComparison(`${kind}-domains`, [c.snapshot, report]);
      expect(report).toStrictEqual(f.latest()[kind]());
      expect(Object.isFrozen(report.from)).toBe(true);
      expect(Object.isFrozen(report.to)).toBe(kind === 'paths');
      if (report.to.kind !== 'committed') throw Error('Expected a committed report.');
      expect(Object.isFrozen(report.to.revision)).toBe(true);
      expect(report.frames.map((frame) => frame.domain)).toEqual([null, 'flask']);
      expect(report.frames.map(Object.keys)).toEqual(
        Array(2).fill(
          kind === 'paths'
            ? ['domain', 'operation', 'motion', 'paths']
            : ['domain', 'operation', 'trace'],
        ),
      );
      await finish(f);
    },
    async malformedHistory(detail: ((report: Reports[K]) => void)[]) {
      const motion = kind === 'motion';
      const mutations: ((r: Reports[K]) => void)[] = [
        (r) => {
          r.from = { ...r.from, [motion ? 'tick' : 'revision']: 999 };
        },
        (r) => {
          r.rulesVersion = 'wrong' as never;
        },
        (r) => {
          r.to = { kind: 'committed', revision: { ...r.from, [motion ? 'revision' : 'tick']: 99 } };
        },
        (r) => {
          r.includesInterventions = true as never;
        },
        (r) => {
          r.includesSubpassPaths = motion;
        },
        (r) => {
          r.requiresReexecution = true;
        },
        (r) => {
          r.recordsObserved--;
        },
        (r) => {
          if (motion) r.entries++;
          else r.entries--;
        },
        (r) => {
          r.frames.pop();
        },
        (r) => {
          r.frames[0].domain = 'flask';
        },
        (r) => {
          r.frames[1].operation++;
        },
        (r) => {
          r.frames[2].operation++;
        },
        ...detail,
        (r) => {
          r.status = 'overflow';
          r.requiresReexecution = true;
        },
        (r) => {
          r.status = 'disabled';
          r.requiresReexecution = true;
          r.recordsObserved = 0;
          r.frames = [];
          r.entries = 0;
        },
      ];
      for (const mutate of mutations) {
        const f = fixture({ reservoir: true });
        await f.client.ready;
        const c = await commit(f, 2),
          before = f.client.snapshot();
        f.intercept((m, side) => {
          if (side === 1 && m.kind === kind) mutate(m.payload as Reports[K]);
          return m;
        });
        await expect(f.client[kind](c)).rejects.toThrow();
        expect(f.client.state).toMatchObject({ status: 'failed', uncertain: false });
        expect(f.client.snapshot()).toEqual(before);
        await finish(f);
      }
    },
    async staleHandles() {
      const f = fixture(),
        other = fixture();
      await f.client.ready;
      await other.client.ready;
      const old = await commit(f, 0);
      expect(() => other.client[kind](old)).toThrow(/latest/);
      expect(() => f.client[kind]({ ...old })).toThrow(/latest/);
      const current = await commit(f, 0);
      expect(() => f.client[kind](old)).toThrow(/latest/);
      await f.client.restore(current.snapshot);
      expect(() => f.client[kind](current)).toThrow(/latest/);
      await finish(f);
      expect(() => f.client[kind](current)).toThrow(/closed/);
      await finish(other);
    },
    async readFailure() {
      const f = fixture();
      await f.client.ready;
      const c = await commit(f, 0),
        before = f.client.snapshot();
      const t = f.client.request({ ap: 0 }, 0);
      await t.result;
      f.failRead(true);
      await expect(f.client[kind](c)).rejects.toThrow(/unavailable/);
      recordComparison(`${kind}-read-failure`, [f.client.state, f.client.snapshot()]);
      expect(f.client.state).toMatchObject({ status: 'ready', readyId: t.id, uncertain: false });
      expect(f.client.snapshot()).toEqual(before);
      f.failRead(false);
      expect(await f.client[kind](c)).toEqual(f.latest()[kind]());
      expect((await f.client.commit(t)).snapshot.game.ap).toBe(0);
      await finish(f);
    },
    async externalRevision() {
      const f = fixture();
      await f.client.ready;
      const c = await commit(f, 0),
        before = f.client.snapshot();
      f.session.restore(f.session.snapshot());
      await expect(f.client[kind](c)).rejects.toThrow(/Stale/);
      expect(f.client.snapshot()).toEqual(before);
      expect(f.client.state.uncertain).toBe(false);
      await finish(f);
    },
    async pendingRead() {
      const f = fixture();
      await f.client.ready;
      const c = await commit(f, 0),
        t = f.client.request({ ap: 0 }, 0);
      await t.result;
      let held: Wire | undefined;
      f.intercept((m, side) => {
        if (side === 1 && m.kind === kind) {
          held = m;
          return null;
        }
        return m;
      });
      const pending = f.client[kind](c);
      await Promise.resolve();
      await Promise.resolve();
      expect(() => f.client.paths(c)).toThrow(/idle/);
      expect(() => f.client.motion(c)).toThrow(/idle/);
      expect(() => f.client.changes(c)).toThrow(/idle/);
      expect(() => f.client.request({ ap: 0 }, 0)).toThrow(/in flight/);
      expect(() => f.client.commit(t)).toThrow(/idle/);
      expect(() => f.client.restore(c.snapshot)).toThrow(/idle/);
      expect(held?.kind).toBe(kind);
      f.deliver(held!);
      await pending;
      expect(f.client.state.readyId).toBe(t.id);
      await finish(f);
    },
    async timeout() {
      vi.useFakeTimers();
      const f = fixture({ timeout: 30 });
      await f.client.ready;
      const c = await commit(f, 0),
        before = f.client.snapshot();
      f.intercept((m, side) => (side === 1 && m.kind === kind ? null : m));
      const pending = expect(f.client[kind](c)).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(31);
      await pending;
      expect(f.client.state).toMatchObject({ status: 'failed', uncertain: false });
      expect(f.client.snapshot()).toEqual(before);
      expect(f.sent[0].filter((m) => m.kind === kind)).toHaveLength(1);
      await finish(f);
    },
    async closeDuringRead() {
      const f = fixture();
      await f.client.ready;
      const c = await commit(f, 0),
        pending = f.client[kind](c),
        close = f.client.close();
      expect(f.closed[0]).toBe(false);
      await pending;
      await close;
      expect(f.closed[0]).toBe(true);
      expect(() => f.client[kind](c)).toThrow(/closed/);
      await f.host.close();
    },
  };
}
