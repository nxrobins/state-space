/** Resumable global endpoint diagnostics. Proposed support-solver state is discarded. */
import { startReactiveJob3D } from './reactive-job.js';
import {
  createChangeScan3D,
  emptyChanges3D,
  type ChangedCells3D,
} from '../gameplay/change-scan.js';
import {
  reactiveFields3D,
  reactiveInteger3D,
  reactiveRegistrySource3D,
  type ReactiveMaterialRegistry3D,
} from './reactive-registry.js';
import {
  reactiveGeometrySource3D,
  type ReactiveGameplayGeometry3D,
  type ReactiveGeometryStamp3D,
} from './reactive-geometry.js';
import { readReactiveWorldSnapshot3D, reactiveSnapshotHolds3D } from './reactive-world-tick.js';
import { overlayReactiveHolds3D } from './reactive-holds.js';
import {
  createReactiveStructureJob3D,
  type ReactiveStructureJob3D,
  type ReactiveStructureReport3D,
} from './reactive-structure.js';
export const REACTIVE_CHANGE_RULES_3D = 'reactive-changes-1';
export const REACTIVE_CHANGE_LIMITS_3D = Object.freeze({ defaultRuns: 256, runs: 8192, work: 256 });
export const REACTIVE_CHANGE_CHANNELS_3D = Object.freeze([
  'packed',
  'material',
  'phase',
  'energy',
  'temperature',
  'structure',
  'constraints',
  'support',
] as const);
export type ReactiveChangeChannel3D = (typeof REACTIVE_CHANGE_CHANNELS_3D)[number];
export type ReactiveChangeOptions3D = { maxRuns?: number };
export type ReactiveChangedCells3D = ChangedCells3D;
export type ReactiveChangeReport3D = {
  rulesVersion: typeof REACTIVE_CHANGE_RULES_3D;
  scope: 'endpoints';
  from: Readonly<ReactiveGeometryStamp3D>;
  to: Readonly<ReactiveGeometryStamp3D>;
  width: number;
  height: number;
  depth: number;
  channels: Record<ReactiveChangeChannel3D, ReactiveChangedCells3D>;
  runBudget: number;
  supportMeaning: 'global-endpoint-assessment';
  motion: { status: 'not-observed'; requiresExecutionTrace: true };
};
export type ReactiveChangeProgress3D = {
  status: 'running' | 'complete' | 'cancelled';
  phase: 'scan' | 'support-before' | 'support-after' | 'support-compare' | 'complete';
  scannedCells: number;
  comparedSupportCells: number;
  totalCells: number;
};
export interface ReactiveChangeJob3D {
  progress(): ReactiveChangeProgress3D;
  advance(work?: number): ReactiveChangeProgress3D;
  cancel(): boolean;
  result(): ReactiveChangeReport3D;
}
export function readReactiveChangeOptions3D(raw: ReactiveChangeOptions3D = {}) {
  reactiveFields3D(raw, [], ['maxRuns']);
  return {
    maxRuns: Object.hasOwn(raw, 'maxRuns')
      ? reactiveInteger3D(raw.maxRuns, 0, REACTIVE_CHANGE_LIMITS_3D.runs)
      : REACTIVE_CHANGE_LIMITS_3D.defaultRuns,
  };
}
export function createReactiveChangeJob3D(
  registry: ReactiveMaterialRegistry3D,
  before: ReactiveGameplayGeometry3D,
  after: ReactiveGameplayGeometry3D,
  options: ReactiveChangeOptions3D = {},
): ReactiveChangeJob3D {
  const { maxRuns } = readReactiveChangeOptions3D(options),
    sourceA = reactiveGeometrySource3D(before),
    sourceB = reactiveGeometrySource3D(after);
  const from = structuredClone(before.stamp),
    to = structuredClone(after.stamp);
  const ra = from.kind === 'committed' ? from.revision : from.base,
    rb = to.kind === 'committed' ? to.revision : to.base;
  if (
    from.domain !== to.domain ||
    ra.worldId !== rb.worldId ||
    ra.gameRulesVersion !== rb.gameRulesVersion ||
    ra.materialCatalogHash !== rb.materialCatalogHash ||
    sourceA.shape.some((v, i) => v !== sourceB.shape[i])
  )
    throw Error('Reactive change endpoints differ.');
  const a = readReactiveWorldSnapshot3D(registry, sourceA.token),
    b = readReactiveWorldSnapshot3D(registry, sourceB.token);
  const [width, height, depth] = sourceA.shape,
    totalCells = width * height * depth,
    cold = reactiveRegistrySource3D(registry).cold;
  const packed = emptyChanges3D();
  const scan = createChangeScan3D(
    a.block,
    b.block,
    reactiveSnapshotHolds3D(a),
    reactiveSnapshotHolds3D(b),
    cold,
    { remaining: maxRuns },
    packed,
  );
  let supportJob: ReactiveStructureJob3D | null = null,
    sa: ReactiveStructureReport3D | null = null,
    sb: ReactiveStructureReport3D | null = null;
  const complete = (): ReactiveChangeReport3D => {
    const report: ReactiveChangeReport3D = {
      rulesVersion: REACTIVE_CHANGE_RULES_3D,
      scope: 'endpoints',
      from,
      to,
      width,
      height,
      depth,
      channels: { packed, ...scan.channels },
      runBudget: maxRuns,
      supportMeaning: 'global-endpoint-assessment',
      motion: { status: 'not-observed', requiresExecutionTrace: true },
    };
    progress.phase = 'complete';
    return report;
  };
  const progress: ReactiveChangeProgress3D = {
    status: 'running',
    phase: 'scan',
    scannedCells: 0,
    comparedSupportCells: 0,
    totalCells,
  };
  return startReactiveJob3D(progress, {
    work: REACTIVE_CHANGE_LIMITS_3D.work,
    copy: 'structured',
    stopped: 'Reactive change job is not running.',
    incomplete: 'Reactive change report is incomplete.',
    cancel() {
      supportJob?.cancel();
    },
    step(work): ReactiveChangeReport3D | undefined {
      if (progress.phase === 'scan') {
        const end = Math.min(totalCells, progress.scannedCells + work);
        for (; progress.scannedCells < end; progress.scannedCells++)
          scan.cell(progress.scannedCells);
        if (progress.scannedCells === totalCells) {
          if (scan.supportChanged) progress.phase = 'support-before';
          else {
            progress.comparedSupportCells = totalCells;
            return complete();
          }
        }
      } else if (progress.phase === 'support-before' || progress.phase === 'support-after') {
        if (!supportJob) {
          const s = progress.phase === 'support-before' ? a : b;
          supportJob = createReactiveStructureJob3D(
            registry,
            overlayReactiveHolds3D(s.block, reactiveSnapshotHolds3D(s)),
          );
        } else if (supportJob.advance(work).status === 'complete') {
          if (progress.phase === 'support-before') {
            sa = supportJob.result().report;
            progress.phase = 'support-after';
          } else {
            sb = supportJob.result().report;
            progress.phase = 'support-compare';
          }
          supportJob = null;
        }
      } else if (progress.phase === 'support-compare') {
        const end = Math.min(totalCells, progress.comparedSupportCells + work);
        for (; progress.comparedSupportCells < end; progress.comparedSupportCells++)
          scan.support(progress.comparedSupportCells, sa!, sb!);
        if (progress.comparedSupportCells === totalCells) return complete();
      }
    },
  }).job;
}
