/** Bounded subpass history for one acknowledged action; never authoritative state. */
import { readWorkerJournal } from './tactical-worker-motion.js';
import { PATH_JOURNAL_RULES_3D, type PathJournal3D } from '../gameplay/path-journal.js';
import type { TacticalPreviewCapture3D } from './tactical-preview-capture.js';
import type {
  TacticalRevision3D,
  TacticalSessionSnapshot3D,
  TacticalValue,
} from './tactical-session-view.js';

export function pathJournalData(
  value: unknown,
  from: Readonly<TacticalRevision3D>,
  to: Readonly<TacticalRevision3D>,
  snapshot: TacticalSessionSnapshot3D<TacticalValue>,
  capture: TacticalPreviewCapture3D,
): PathJournal3D {
  const { status, recordsObserved, entries, pathFrames } = readWorkerJournal(
    'path',
    value,
    from,
    to,
    snapshot,
    capture,
  );
  return {
    rulesVersion: PATH_JOURNAL_RULES_3D,
    scope: 'simulation-ticks',
    from: Object.freeze({ ...from }),
    to: Object.freeze({ kind: 'committed', revision: Object.freeze({ ...to }) }),
    status,
    requiresReexecution: status !== 'complete',
    includesInterventions: false,
    includesSubpassPaths: true,
    recordsObserved,
    entries,
    frames: pathFrames,
  };
}
