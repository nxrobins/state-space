/** Read-only validation of captured correspondence; endpoints never imply motion. */
import {
  previewCaptureOptions3D,
  type TacticalPreviewCapture3D,
} from './tactical-preview-capture.js';
import {
  MOTION_JOURNAL_RULES_3D,
  MOTION_TRACE_LIMITS_3D,
  readMotionTraceDomain3D,
  motionTraceEntries3D,
  type MotionJournal3D,
  type MotionJournalFrame3D,
  type MaterialMotionTrace3D,
} from '../motion-trace.js';
import { assertDenseArray } from '../../portable-data.js';
import {
  readMotionPathsDomain3D,
  MOTION_PATH_LIMITS_3D,
  type MaterialMotionPaths3D,
} from '../gameplay/motion-paths.js';
import {
  motionPathEntries3D,
  PATH_JOURNAL_RULES_3D,
  PATH_JOURNAL_LIMITS_3D,
  type PathJournalFrame3D,
} from '../gameplay/path-journal.js';
import { TACTICAL_SESSION_LIMITS_3D } from './tactical-session-core.js';
import { checkedInteger } from '../../validation.js';
import { fields, sameRevision } from './tactical-worker-wire.js';
import type {
  TacticalRevision3D,
  TacticalSessionSnapshot3D,
  TacticalValue,
} from './tactical-session-view.js';

export function captureData(value: unknown): TacticalPreviewCapture3D {
  const options = previewCaptureOptions3D(value as TacticalPreviewCapture3D);
  return {
    ...(options.captureMotion ? { motion: { maxEntries: options.motionMaxEntries } } : {}),
    ...(options.capturePaths ? { paths: { maxEntries: options.pathMaxEntries } } : {}),
    ...(options.captureJournal ? { journal: { maxRuns: options.journalMaxRuns } } : {}),
  };
}

/** Both reports cover the same ordered tick/domain pairs. Only path
 * reports charge for the frame itself and its subpass detail. */
export function readWorkerJournal(
  kind: 'motion' | 'path',
  value: unknown,
  from: Readonly<TacticalRevision3D>,
  to: Readonly<TacticalRevision3D>,
  snapshot: TacticalSessionSnapshot3D<TacticalValue>,
  capture: TacticalPreviewCapture3D,
) {
  const isPath = kind === 'path';
  const maxEntries = isPath
    ? PATH_JOURNAL_LIMITS_3D.entries
    : MOTION_TRACE_LIMITS_3D.journalEntries;
  fields(value, [
    'rulesVersion',
    'scope',
    'from',
    'to',
    'status',
    'recordsObserved',
    'entries',
    'frames',
    'includesInterventions',
    'includesSubpassPaths',
    'requiresReexecution',
  ]);
  fields(value.to, ['kind', 'revision']);
  if (
    value.rulesVersion !== (isPath ? PATH_JOURNAL_RULES_3D : MOTION_JOURNAL_RULES_3D) ||
    value.scope !== 'simulation-ticks' ||
    !sameRevision(value.from, from) ||
    value.to.kind !== 'committed' ||
    !sameRevision(value.to.revision, to) ||
    value.includesInterventions !== false ||
    value.includesSubpassPaths !== isPath ||
    !['disabled', 'complete', 'overflow'].includes(value.status as string) ||
    value.requiresReexecution !== (value.status !== 'complete')
  )
    throw Error(`Worker ${kind} journal identity differs.`);
  const horizon = checkedInteger(
    to.tick - from.tick,
    0,
    TACTICAL_SESSION_LIMITS_3D.horizonTicks,
    `${kind} horizon`,
  );
  const domains = [{ id: null, terrain: snapshot.terrain }, ...snapshot.reservoirs],
    expectedRecords = horizon * domains.length;
  const recordsObserved = checkedInteger(
    value.recordsObserved as number,
    0,
    expectedRecords,
    `observed ${kind} records`,
  );
  const entries = checkedInteger(value.entries as number, 0, maxEntries, `${kind} journal entries`);
  const input: unknown[] = [];
  assertDenseArray(
    value.frames,
    isPath ? PATH_JOURNAL_LIMITS_3D.records : MOTION_TRACE_LIMITS_3D.journalRecords,
    `Invalid bounded worker ${kind} frames.`,
    `Invalid worker ${kind} frame data.`,
    input,
  );
  const required = !isPath && Boolean(capture.motion || capture.paths || capture.journal);
  if (value.status === 'disabled') {
    if ((isPath ? capture.paths : required) || recordsObserved || entries || input.length)
      throw Error(`Requested ${kind} capture is missing.`);
  } else if (recordsObserved !== expectedRecords)
    throw Error(`Worker ${kind} horizon coverage differs.`);
  if (value.status === 'overflow' && (!expectedRecords || entries || input.length))
    throw Error(`Overflow ${isPath ? 'paths' : 'motion'} must not expose partial detail.`);
  if (value.status === 'complete' && input.length !== expectedRecords)
    throw Error(`Incomplete worker ${kind} domain coverage.`);
  let used = 0,
    previousOperation = 0;
  const motionFrames: MotionJournalFrame3D[] = [],
    pathFrames: PathJournalFrame3D[] = [];
  for (let i = 0; i < input.length; i++) {
    const raw = input[i];
    fields(
      raw,
      isPath ? ['domain', 'operation', 'motion', 'paths'] : ['domain', 'operation', 'trace'],
    );
    const domainIndex = i % domains.length,
      tickIndex = Math.floor(i / domains.length),
      { id, terrain } = domains[domainIndex];
    const operation = checkedInteger(
      raw.operation as number,
      1,
      TACTICAL_SESSION_LIMITS_3D.operations,
      `${kind} operation`,
    );
    // Preparation is synchronous, then each 32-tick request consumes one operation.
    if (
      raw.domain !== id ||
      (i > 0 &&
        operation !==
          previousOperation +
            Number(domainIndex === 0 && tickIndex % TACTICAL_SESSION_LIMITS_3D.requestTicks === 0))
    )
      throw Error(`Worker ${kind} domain or operation order differs.`);
    previousOperation = operation;
    if (isPath && ++used > maxEntries)
      throw Error('Worker path history exceeds its shared budget.');
    const domain = { ...terrain, cellCount: terrain.packedCells.length },
      tick = from.tick + tickIndex;
    const motion = readMotionTraceDomain3D(
      (isPath ? raw.motion : raw.trace) as MaterialMotionTrace3D,
      domain,
      tick,
      tick + 1,
      Math.min(
        capture.motion?.maxEntries ?? MOTION_TRACE_LIMITS_3D.defaultEntries,
        maxEntries - used,
      ),
    );
    if (motion.status !== 'complete')
      throw Error(
        isPath
          ? 'Complete path journal contains incomplete motion.'
          : 'Complete journal contains incomplete motion.',
      );
    used += motionTraceEntries3D(motion);
    if (!isPath) {
      motionFrames.push({ domain: id, operation, trace: motion });
      continue;
    }
    const paths = readMotionPathsDomain3D(
      raw.paths as MaterialMotionPaths3D,
      motion,
      domain,
      tick,
      tick + 1,
      Math.min(
        capture.paths?.maxEntries ?? MOTION_PATH_LIMITS_3D.defaultEntries,
        maxEntries - used,
      ),
    );
    if (paths.status !== 'complete')
      throw Error('Complete path journal contains incomplete paths.');
    used += motionPathEntries3D(paths);
    pathFrames.push({ domain: id, operation, motion, paths });
  }
  if (used !== entries) throw Error(`Worker ${kind} entry count differs.`);
  return {
    status: value.status as MotionJournal3D['status'],
    recordsObserved,
    entries,
    motionFrames,
    pathFrames,
  };
}

export function motionJournalData(
  value: unknown,
  from: Readonly<TacticalRevision3D>,
  to: Readonly<TacticalRevision3D>,
  snapshot: TacticalSessionSnapshot3D<TacticalValue>,
  capture: TacticalPreviewCapture3D,
): MotionJournal3D {
  const { status, recordsObserved, entries, motionFrames } = readWorkerJournal(
    'motion',
    value,
    from,
    to,
    snapshot,
    capture,
  );
  return {
    rulesVersion: MOTION_JOURNAL_RULES_3D,
    scope: 'simulation-ticks',
    from: Object.freeze({ ...from }),
    to: { kind: 'committed', revision: Object.freeze({ ...to }) },
    status,
    requiresReexecution: status !== 'complete',
    includesInterventions: false,
    includesSubpassPaths: false,
    recordsObserved,
    entries,
    frames: motionFrames,
  };
}
