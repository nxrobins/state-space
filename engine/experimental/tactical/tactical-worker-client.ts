/** Bounded asynchronous client; only acknowledged commits replace cached state. */
import { WorkerLifecycle } from '../worker-lifecycle.js';
import { browserTransport } from '../browser-transport.js';
import { copyPortableValue } from '../../portable-data.js';
import {
  queryRequestsData,
  queryBatchData,
  previewQueryBatchData,
  type TacticalWorkerQuery3D,
  type TacticalWorkerQueryBatch3D,
  type TacticalWorkerPreviewQueryBatch3D,
} from './tactical-worker-queries.js';
import { changeOptionsData, changeReportData } from './tactical-worker-changes.js';
import { captureData, motionJournalData } from './tactical-worker-motion.js';
import { pathJournalData } from './tactical-worker-paths.js';
import { actionJournalData } from './tactical-worker-journal.js';
import type { ActionJournal3D } from '../gameplay/action-journal.js';
import type { PathJournal3D } from '../gameplay/path-journal.js';
import type { MotionJournal3D } from '../motion-trace.js';
import type { TacticalPreviewCapture3D } from './tactical-preview-capture.js';
import type { ChangeReportOptions3D, GameplayChangeReport3D } from '../gameplay/change-reports.js';
import { checkedInteger } from '../../validation.js';
import {
  TACTICAL_PREVIEW_LIMITS_3D,
  type TacticalPreviewOutcome3D,
  type TacticalPreviewTicket3D,
} from './tactical-previews.js';
import {
  TACTICAL_WORKER_LIMITS_3D,
  channelName,
  isTacticalInspection,
  type TacticalInspection,
  envelope,
  fields,
  revisionOf,
  sameRevision,
  snapshotData,
  compatibleSnapshot,
  outcomeData,
  wire,
  workerError,
  type TacticalTransport3D,
} from './tactical-worker-wire.js';
import type {
  TacticalCommit3D,
  TacticalPreview3D,
  TacticalRevision3D,
  TacticalSessionSnapshot3D,
  TacticalValue,
} from './tactical-session-view.js';

export type TacticalWorkerCommit3D<T extends TacticalValue> = Pick<
  TacticalCommit3D<T>,
  'snapshot' | 'receipt'
>;
export type TacticalWorkerOptions3D = {
  channel: string;
  worldId: string;
  gameRulesVersion: string;
  timeoutMs?: number;
};
export interface TacticalWorkerClient3D<T extends TacticalValue, C extends TacticalValue> {
  readonly ready: Promise<void>;
  readonly state: Readonly<{
    status: 'connecting' | 'ready' | 'working' | 'closing' | 'closed' | 'failed';
    activeId: number | null;
    waitingId: number | null;
    readyId: number | null;
    uncertain: boolean;
    error: string | null;
  }>;
  snapshot(): TacticalSessionSnapshot3D<T>;
  query(requests: readonly TacticalWorkerQuery3D[]): Promise<TacticalWorkerQueryBatch3D>;
  queryPreview(
    ticket: TacticalPreviewTicket3D<T>,
    requests: readonly TacticalWorkerQuery3D[],
  ): Promise<TacticalWorkerPreviewQueryBatch3D>;
  changes(
    commit: TacticalWorkerCommit3D<T>,
    options?: ChangeReportOptions3D,
  ): Promise<GameplayChangeReport3D>;
  motion(commit: TacticalWorkerCommit3D<T>): Promise<MotionJournal3D>;
  paths(commit: TacticalWorkerCommit3D<T>): Promise<PathJournal3D>;
  journal(commit: TacticalWorkerCommit3D<T>): Promise<ActionJournal3D>;
  journalPreview(ticket: TacticalPreviewTicket3D<T>): Promise<ActionJournal3D>;
  request(
    command: C,
    horizonTicks: number,
    capture?: TacticalPreviewCapture3D,
  ): TacticalPreviewTicket3D<T>;
  commit(ticket: TacticalPreviewTicket3D<T>): Promise<TacticalWorkerCommit3D<T>>;
  restore(snapshot: TacticalSessionSnapshot3D<T>): Promise<TacticalSessionSnapshot3D<T>>;
  close(): Promise<void>;
}
type Request<T extends TacticalValue, C extends TacticalValue> = {
  capture: TacticalPreviewCapture3D;
  candidate?: TacticalPreview3D<T>;
  id: number;
  command?: C;
  horizon: number;
  base: Readonly<TacticalRevision3D>;
  wireSeq?: number;
  reason?: 'superseded' | 'cancelled' | 'closed';
  cancelSent?: boolean;
  settled: boolean;
  resolve: (value: TacticalPreviewOutcome3D<T>) => void;
};
type Pending = {
  seq: number;
  kind: string;
  timer: ReturnType<typeof setTimeout>;
  previewCurrent?: () => boolean;
  accept?: (raw: unknown) => void;
  reject?: (error: Error) => void;
};
function equalData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => equalData(v, b[i]));
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>,
    keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((k) => Object.hasOwn(right, k) && equalData(left[k], right[k]))
  );
}

export function createTacticalWorkerClient3D<T extends TacticalValue, C extends TacticalValue>(
  transport: TacticalTransport3D,
  options: TacticalWorkerOptions3D,
): TacticalWorkerClient3D<T, C> {
  const lifecycle = new WorkerLifecycle();
  fields(options, ['channel', 'worldId', 'gameRulesVersion'], ['timeoutMs']);
  const channel = channelName(options.channel),
    worldId = options.worldId,
    gameRulesVersion = options.gameRulesVersion;
  for (const value of [worldId, gameRulesVersion])
    if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value))
      throw Error('Invalid worker identity.');
  const timeout = checkedInteger(
    options.timeoutMs ?? TACTICAL_WORKER_LIMITS_3D.timeoutMs,
    1,
    TACTICAL_WORKER_LIMITS_3D.maxTimeoutMs,
    'worker timeout',
  );
  let serial = 0,
    requestSerial = 0,
    confirmed: TacticalSessionSnapshot3D<T> | undefined;
  let uncertain = false,
    flight: Pending | undefined,
    cancellation: Pending | undefined;
  let active: Request<T, C> | undefined,
    waiting: Request<T, C> | undefined,
    readyRecord: Request<T, C> | undefined;
  let unsubscribe = () => {};
  const tickets = new WeakMap<TacticalPreviewTicket3D<T>, Request<T, C>>();
  type CommitStamp = {
    from: Readonly<TacticalRevision3D>;
    to: Readonly<TacticalRevision3D>;
    capture: TacticalPreviewCapture3D;
    operation: number;
    externalQ: bigint;
  };
  const commits = new WeakMap<TacticalWorkerCommit3D<T>, CommitStamp>();
  let latestCommit: CommitStamp | undefined;
  const current = () => {
    if (!confirmed) throw Error('Worker handshake is incomplete.');
    return confirmed;
  };
  const usable = () => {
    if (lifecycle.stopped || lifecycle.closing)
      throw Error(lifecycle.error ?? 'Worker client is closed.');
    current();
  };
  function terminal(
    r: Request<T, C> | undefined,
    status: 'superseded' | 'cancelled' | 'closed' | 'failed',
    error: string | null = null,
  ) {
    if (!r) return;
    r.command = undefined;
    r.candidate = undefined;
    if (!r.settled) {
      r.settled = true;
      r.resolve({ id: r.id, base: r.base, horizonTicks: r.horizon, status, error });
    }
  }
  function dispose() {
    try {
      unsubscribe();
    } catch (error) {
      lifecycle.error ??= workerError(error);
    }
    try {
      transport.close();
    } catch (error) {
      lifecycle.error ??= workerError(error);
    }
  }
  function fail(error: unknown) {
    if (lifecycle.stopped) return;
    lifecycle.error = workerError(error);
    uncertain ||= flight?.kind === 'commit' || flight?.kind === 'restore';
    const failure = Error(lifecycle.error);
    for (const p of [flight, cancellation])
      if (p) {
        clearTimeout(p.timer);
        p.reject?.(failure);
      }
    flight = undefined;
    cancellation = undefined;
    terminal(active, 'failed', lifecycle.error);
    terminal(waiting, 'failed', lifecycle.error);
    terminal(readyRecord, 'failed', lifecycle.error);
    active = undefined;
    waiting = undefined;
    readyRecord = undefined;
    latestCommit = undefined;
    lifecycle.reject(failure);
    dispose();
  }
  function send(
    kind: string,
    payload: unknown,
    extra: Omit<Pending, 'seq' | 'kind' | 'timer'> = {},
  ) {
    const seq = checkedInteger(serial + 1, 1, Number.MAX_SAFE_INTEGER, 'worker message sequence');
    serial = seq;
    const pending: Pending = {
      seq,
      kind,
      ...extra,
      timer: setTimeout(
        () => fail(Error('Worker request timed out; no automatic retry.')),
        timeout,
      ),
    };
    if (kind === 'cancel') cancellation = pending;
    else flight = pending;
    if (kind === 'preview' && active) active.wireSeq = seq;
    try {
      transport.send(wire(channel, seq, kind, payload));
    } catch (error) {
      fail(error);
    }
  }
  // Keep reply validation in the request's closure. The flight stays live until
  // validation succeeds, so a malformed mutation reply still means uncertainty.
  function call<R>(
    kind: TacticalInspection | 'commit' | 'restore',
    payload: unknown,
    read: (raw: unknown) => R,
    previewCurrent?: () => boolean,
  ) {
    return new Promise<R>((resolve, reject) =>
      send(kind, payload, {
        previewCurrent,
        reject,
        accept(raw) {
          const result = read(raw);
          if (previewCurrent && !previewCurrent()) reject(Error('Preview is no longer current.'));
          else resolve(result);
        },
      }),
    );
  }
  function pump() {
    if (lifecycle.stopped) return;
    if (flight?.kind === 'preview' && active?.reason && !active.cancelSent && !cancellation) {
      active.cancelSent = true;
      send('cancel', { target: flight.seq });
    }
    if (flight || cancellation) return;
    if (lifecycle.closing) {
      send('close', null);
      return;
    }
    if (waiting) {
      const next = waiting;
      active = next;
      waiting = undefined;
      const payload = {
        base: next.base,
        command: next.command,
        horizonTicks: next.horizon,
        capture: next.capture,
      };
      next.command = undefined;
      send('preview', payload);
    }
  }
  function invalidate(r: Request<T, C>, reason: 'superseded' | 'cancelled' | 'closed') {
    r.reason ??= reason;
    r.candidate = undefined;
    if (waiting === r) {
      waiting = undefined;
      terminal(r, r.reason);
    }
    if (readyRecord === r) readyRecord = undefined;
  }
  function receive(raw: unknown) {
    if (lifecycle.stopped) return;
    try {
      const m = envelope(raw, channel),
        p = m.seq === flight?.seq ? flight : m.seq === cancellation?.seq ? cancellation : undefined;
      if (!p) throw Error('Unexpected or duplicate worker reply.');
      if (m.kind === 'error') {
        fields(m.payload, ['message', 'fatal']);
        if (
          typeof m.payload.message !== 'string' ||
          m.payload.message.length > 4096 ||
          typeof m.payload.fatal !== 'boolean'
        )
          throw Error('Malformed worker error.');
        if (m.payload.fatal || (p.kind !== 'commit' && !isTacticalInspection(p.kind)))
          throw Error(m.payload.message);
        clearTimeout(p.timer);
        flight = undefined;
        if (p.kind === 'commit') readyRecord = undefined;
        p.reject?.(
          Error(
            p.previewCurrent && !p.previewCurrent()
              ? 'Preview is no longer current.'
              : m.payload.message,
          ),
        );
        pump();
        return;
      }
      if (m.kind !== p.kind) throw Error('Worker reply operation differs.');
      if (p.kind === 'hello') {
        const s = snapshotData<T>(m.payload);
        if (s.worldId !== worldId || s.gameRulesVersion !== gameRulesVersion)
          throw Error('Worker handshake identity differs.');
        confirmed = s;
        lifecycle.connected();
      } else if (p.kind === 'cancel') {
        fields(m.payload, ['target']);
        if (m.payload.target !== active?.wireSeq)
          throw Error('Cancellation acknowledgement differs.');
      } else if (p.kind === 'preview') {
        if (!active) throw Error('Missing active preview.');
        const r = active,
          outcome = outcomeData<T>(m.payload, r.base, r.horizon, r.id);
        if (outcome.status === 'ready') compatibleSnapshot(current(), outcome.preview);
        if (r.reason) terminal(r, r.reason);
        else {
          r.settled = true;
          if (outcome.status === 'ready') {
            r.candidate = outcome.preview;
            readyRecord = r;
          }
          r.resolve(structuredClone(outcome));
        }
        // Retain active until an outstanding cancellation acknowledgement arrives.
        if (!cancellation) active = undefined;
      } else if (p.accept) {
        p.accept(m.payload);
      } else if (p.kind === 'close') {
        if (m.payload !== null) throw Error('Invalid close acknowledgement.');
        lifecycle.closed = true;
        dispose();
        lifecycle.finishClose();
      } else throw Error('Unsupported worker reply.');
      clearTimeout(p.timer);
      if (p === cancellation) {
        cancellation = undefined;
        if (!flight || flight.kind !== 'preview') active = undefined;
      } else flight = undefined;
      pump();
    } catch (error) {
      fail(error);
    }
  }
  function idle(operation: string) {
    usable();
    if (flight || cancellation || waiting) throw Error(operation + ' require an idle worker.');
  }
  function committedReport(commit: TacticalWorkerCommit3D<T>, report: string) {
    const stamp = commits.get(commit);
    if (!stamp || stamp !== latestCommit || !sameRevision(stamp.to, revisionOf(current())))
      throw Error('Only the latest acknowledged commit from this client has ' + report + '.');
    return stamp;
  }
  function previewReport(ticket: TacticalPreviewTicket3D<T>, reason: string) {
    const r = tickets.get(ticket);
    if (
      !r ||
      readyRecord !== r ||
      r.reason ||
      !r.candidate ||
      !sameRevision(r.base, revisionOf(current()))
    )
      throw Error('Only the latest ready preview from this client ' + reason + '.');
    const candidate = r.candidate;
    return {
      candidate,
      base: r.base,
      target: r.wireSeq!,
      capture: r.capture,
      current: () =>
        !lifecycle.closing &&
        !r.reason &&
        readyRecord === r &&
        r.candidate === candidate &&
        sameRevision(r.base, revisionOf(current())),
    };
  }
  const client = Object.freeze<TacticalWorkerClient3D<T, C>>({
    ready: lifecycle.ready,
    get state() {
      return Object.freeze({
        status: lifecycle.status(!!confirmed, !!(flight || cancellation)),
        activeId: active?.id ?? null,
        waitingId: waiting?.id ?? null,
        readyId: readyRecord?.id ?? null,
        uncertain,
        error: lifecycle.error,
      });
    },
    snapshot: () => structuredClone(current()),
    journal(commit) {
      idle('Action journals');
      const { from, to, operation, capture, externalQ } = committedReport(
        commit,
        'an action journal',
      );
      return call('journal', { from, to }, (raw) =>
        actionJournalData(
          raw,
          from,
          { kind: 'committed', revision: to },
          current(),
          operation,
          capture,
          externalQ,
        ),
      );
    },
    journalPreview(ticket) {
      idle('Preview journals');
      const report = previewReport(ticket, 'has an action journal');
      const { base, target, candidate, capture } = report;
      return call(
        'journal-preview',
        { base, target },
        (raw) => {
          fields(raw, ['target', 'journal']);
          if (raw.target !== target) throw Error('Action preview target differs.');
          const preview = { kind: 'preview' as const, ...candidate.preview };
          return actionJournalData(
            raw.journal,
            preview.base,
            preview,
            candidate,
            preview.operation,
            capture,
            BigInt(candidate.accounting.externalQ) - BigInt(current().accounting.externalQ),
          );
        },
        report.current,
      );
    },
    paths(commit) {
      idle('Path reports');
      const { from, to, capture } = committedReport(commit, 'a path report');
      return call('paths', { from, to }, (raw) =>
        pathJournalData(raw, from, to, current(), capture),
      );
    },
    motion(commit) {
      idle('Motion reports');
      const { from, to, capture } = committedReport(commit, 'a motion report');
      return call('motion', { from, to }, (raw) =>
        motionJournalData(raw, from, to, current(), capture),
      );
    },
    changes(commit, options = {}) {
      idle('Change reports');
      const parsed = changeOptionsData(options);
      const { from, to } = committedReport(commit, 'a report');
      return call('changes', { from, to, options: parsed }, (raw) =>
        changeReportData(raw, from, to, current(), parsed.maxRuns),
      );
    },
    query(value) {
      idle('Queries');
      const queries = queryRequestsData(value, current()),
        base = revisionOf(current());
      return call('query', { base, queries }, (raw) =>
        queryBatchData(raw, queries, base, current()),
      );
    },
    queryPreview(ticket, value) {
      idle('Preview queries');
      const report = previewReport(ticket, 'can be queried');
      const { base, target, candidate } = report;
      const queries = queryRequestsData(value, candidate);
      return call(
        'query-preview',
        { base, target, queries },
        (raw) => previewQueryBatchData(raw, queries, target, candidate),
        report.current,
      );
    },
    request(command, horizonTicks, capture = {}) {
      usable();
      if (flight && flight.kind !== 'preview') throw Error('Worker mutation is in flight.');
      checkedInteger(horizonTicks, 0, TACTICAL_PREVIEW_LIMITS_3D.horizonTicks, 'preview horizon');
      const parsed = captureData(capture),
        copied = copyPortableValue(command),
        id = checkedInteger(requestSerial + 1, 1, Number.MAX_SAFE_INTEGER, 'preview identity');
      checkedInteger(
        current().terrain.tick + horizonTicks,
        0,
        Number.MAX_SAFE_INTEGER,
        'preview end tick',
      );
      if (waiting) invalidate(waiting, 'superseded');
      if (active) invalidate(active, 'superseded');
      if (readyRecord) invalidate(readyRecord, 'superseded');
      let resolve!: Request<T, C>['resolve'];
      const result = new Promise<TacticalPreviewOutcome3D<T>>((done) => {
        resolve = done;
      });
      const r: Request<T, C> = {
        id,
        command: copied,
        horizon: horizonTicks,
        capture: parsed,
        base: revisionOf(current()),
        settled: false,
        resolve,
      };
      const ticket = Object.freeze<TacticalPreviewTicket3D<T>>({
        id,
        result,
        cancel() {
          if (lifecycle.stopped || r.reason) return;
          const wasReady = readyRecord === r;
          invalidate(r, 'cancelled');
          if (wasReady && !cancellation) {
            active = r;
            r.cancelSent = true;
            send('cancel', { target: r.wireSeq });
          }
          pump();
        },
      });
      requestSerial = id;
      tickets.set(ticket, r);
      waiting = r;
      pump();
      return ticket;
    },
    commit(ticket) {
      usable();
      const r = tickets.get(ticket);
      if (
        flight ||
        cancellation ||
        waiting ||
        !r ||
        readyRecord !== r ||
        r.reason ||
        !sameRevision(r.base, revisionOf(current()))
      )
        throw Error('Only the latest idle ready preview can commit.');
      const { base, horizon, capture } = r;
      const operation = r.candidate!.preview.operation;
      readyRecord = undefined;
      r.candidate = undefined;
      return call('commit', { target: r.wireSeq, base }, (raw) => {
        fields(raw, ['snapshot', 'receipt']);
        fields(raw.receipt, ['base', 'revision', 'horizonTicks', 'endTick', 'externalEnergyQ']);
        const s = snapshotData<T>(raw.snapshot),
          receipt = raw.receipt;
        compatibleSnapshot(current(), s);
        if (
          !sameRevision(receipt.base, base) ||
          s.revision !== base.revision + 1 ||
          receipt.revision !== s.revision ||
          receipt.horizonTicks !== horizon ||
          receipt.endTick !== s.terrain.tick ||
          s.terrain.tick !== base.tick + horizon ||
          s.accounting.initialQ !== current().accounting.initialQ ||
          receipt.externalEnergyQ !==
            (BigInt(s.accounting.externalQ) - BigInt(current().accounting.externalQ)).toString()
        )
          throw Error('Worker commit receipt differs.');
        const committed = {
          snapshot: structuredClone(s),
          receipt: structuredClone(receipt),
        } as TacticalWorkerCommit3D<T>;
        latestCommit = {
          from: base,
          to: revisionOf(s),
          capture,
          operation,
          externalQ: BigInt(receipt.externalEnergyQ as string),
        };
        commits.set(committed, latestCommit);
        confirmed = s;
        return committed;
      });
    },
    restore(value) {
      usable();
      if (flight || cancellation || waiting) throw Error('Restore requires an idle worker.');
      const saved = snapshotData<T>(value);
      compatibleSnapshot(current(), saved);
      if (readyRecord) invalidate(readyRecord, 'superseded');
      const base = revisionOf(current());
      return call('restore', { base, snapshot: saved }, (raw) => {
        const s = snapshotData<T>(raw);
        compatibleSnapshot(current(), s);
        if (!equalData(s, { ...saved, revision: base.revision + 1 }))
          throw Error('Worker restore differs from the requested state.');
        latestCommit = undefined;
        confirmed = s;
        return structuredClone(s);
      });
    },
    close() {
      return lifecycle.close(() => {
        if (waiting) invalidate(waiting, 'closed');
        if (active) invalidate(active, 'closed');
        if (readyRecord) invalidate(readyRecord, 'closed');
        latestCommit = undefined;
        pump();
      });
    },
  });
  try {
    unsubscribe = transport.subscribe(receive, fail);
    if (lifecycle.error) unsubscribe();
    else send('hello', null);
  } catch (error) {
    fail(error);
  }
  return client;
}

/** Takes ownership of this Worker; failures and close terminate it. No Worker is launched here. */
export function tacticalBrowserWorkerTransport3D(worker: Worker): TacticalTransport3D {
  return browserTransport(worker, 'Worker transport failed.');
}
