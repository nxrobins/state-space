/** Complete endpoint comparisons. Motion requires an execution trace, not a diff. */
import { assertRecordFields } from '../../portable-data.js';
import { buildColdTable } from '../../generated/materials.js';
import { solveStructure3D } from '../structural-mechanics.js';
import { overlayHolds3D } from '../tactical/tactical-actions.js';
import { createChangeScan3D, type ChangedCells3D } from './change-scan.js';
import { freezeTarget3D, type ChangeTarget3D } from './observation-target.js';
import type { StructuralSnapshot3D } from '../structural/structural-world-core.js';
import type {
  TacticalRevision3D,
  TacticalSessionSnapshot3D,
  TacticalValue,
} from '../tactical/tactical-session-view.js';

export const CHANGE_REPORT_RULES_VERSION_3D = 'gameplay-changes-1';
export const CHANGE_REPORT_LIMITS_3D = Object.freeze({ defaultRuns: 2048, maxRuns: 4096 });
export type ChangeReportOptions3D = { maxRuns?: number };
export type ChangeChannel3D =
  'material' | 'phase' | 'energy' | 'temperature' | 'structure' | 'constraints' | 'support';
export type { ChangedCells3D } from './change-scan.js';
export type { ChangeTarget3D } from './observation-target.js';
export type DomainChangeReport3D = {
  domain: string | null;
  width: number;
  height: number;
  depth: number;
  fromTick: number;
  toTick: number;
  channels: Record<ChangeChannel3D, ChangedCells3D>;
};
export type GameplayChangeReport3D = {
  rulesVersion: typeof CHANGE_REPORT_RULES_VERSION_3D;
  scope: 'endpoints';
  from: Readonly<TacticalRevision3D>;
  to: Readonly<ChangeTarget3D>;
  domains: DomainChangeReport3D[];
  gameChanged: boolean;
  accountingChanged: boolean;
  supportMeaning: 'global-endpoint-assessment';
  motion: {
    status: 'not-observed';
    reason: 'endpoint-states-do-not-identify-matter';
    requiresExecutionTrace: true;
  };
  runBudget: number;
};

/** Internal observation seam for inert tests. Not an alternative physics API. */
export type SupportObservation3D = {
  distances: Int32Array;
  loads: Uint32Array;
  capacities: Uint32Array;
  reactions: Uint32Array;
};
export type SupportObserver3D = (snapshot: StructuralSnapshot3D) => SupportObservation3D;
export const observeSupport3D: SupportObserver3D = (snapshot) => {
  // This is the existing global solve on private input. Its proposed state and
  // motion are discarded; no physical tick is advanced or published.
  const plan = solveStructure3D(
    {
      grid: Uint32Array.from(snapshot.packedCells),
      energyQ: Uint32Array.from(snapshot.energyQ),
      structure: Uint32Array.from(snapshot.structure),
    },
    snapshot,
  );
  return {
    distances: plan.distances,
    loads: plan.loads,
    capacities: plan.capacities,
    reactions: plan.reactions,
  };
};
const cold = buildColdTable();
function options(value: ChangeReportOptions3D): number {
  assertRecordFields(value, [], ['maxRuns'], 'Invalid change report options.', 'legacy-plain');
  const maximum =
    Object.hasOwn(value, 'maxRuns') && value.maxRuns !== undefined
      ? value.maxRuns
      : CHANGE_REPORT_LIMITS_3D.defaultRuns;
  if (!Number.isSafeInteger(maximum) || maximum < 0 || maximum > CHANGE_REPORT_LIMITS_3D.maxRuns)
    throw Error('Invalid change report run budget.');
  return maximum;
}
function observation(value: SupportObservation3D, n: number): void {
  if (
    !(value?.distances instanceof Int32Array) ||
    ['loads', 'capacities', 'reactions'].some(
      (k) => !(value[k as keyof SupportObservation3D] instanceof Uint32Array),
    ) ||
    Object.values(value).some((a) => a.length !== n) ||
    value.distances.some((d) => d < -1 || d >= n)
  )
    throw Error('Invalid global support observation.');
}

/** Trusted, isolated session endpoints only. The public API supplies identities. */
export function compareGameplayChanges3D<T extends TacticalValue>(
  before: TacticalSessionSnapshot3D<T>,
  after: TacticalSessionSnapshot3D<T>,
  from: Readonly<TacticalRevision3D>,
  to: ChangeTarget3D,
  request: ChangeReportOptions3D = {},
  observe: SupportObserver3D = observeSupport3D,
): GameplayChangeReport3D {
  const runBudget = options(request),
    budget = { remaining: runBudget };
  const left = [{ id: null, terrain: before.terrain }, ...before.reservoirs],
    right = [{ id: null, terrain: after.terrain }, ...after.reservoirs];
  if (left.length !== right.length) throw Error('Change report domain topology differs.');
  const domains: DomainChangeReport3D[] = [];
  for (let domain = 0; domain < left.length; domain++) {
    const a = left[domain].terrain,
      b = right[domain].terrain;
    if (
      left[domain].id !== right[domain].id ||
      [
        'width',
        'height',
        'depth',
        'chunkSize',
        'schemaVersion',
        'rulesVersion',
        'worldVersion',
        'materialCatalogHash',
      ].some((k) => a[k as keyof StructuralSnapshot3D] !== b[k as keyof StructuralSnapshot3D])
    )
      throw Error('Change report domain identity differs.');
    const n = a.packedCells.length;
    if (
      [a.energyQ, a.structure, b.packedCells, b.energyQ, b.structure].some(
        (values) => values.length !== n,
      )
    )
      throw Error('Change report state lengths differ.');
    const beforeHolds = domain === 0 ? before.holds : [],
      afterHolds = domain === 0 ? after.holds : [];
    const scan = createChangeScan3D(a, b, beforeHolds, afterHolds, cold, budget);
    for (let i = 0; i < n; i++) scan.cell(i);
    if (scan.supportChanged) {
      const pa = observe(overlayHolds3D(a, beforeHolds));
      observation(pa, n);
      const pb = observe(overlayHolds3D(b, afterHolds));
      observation(pb, n);
      // Global scan is essential: support can change far beyond edited cells.
      for (let i = 0; i < n; i++) scan.support(i, pa, pb);
    }
    domains.push({
      domain: left[domain].id,
      width: a.width,
      height: a.height,
      depth: a.depth,
      fromTick: a.tick,
      toTick: b.tick,
      channels: scan.channels,
    });
  }
  return {
    rulesVersion: CHANGE_REPORT_RULES_VERSION_3D,
    scope: 'endpoints',
    from: Object.freeze({ ...from }),
    to: freezeTarget3D(to),
    domains,
    gameChanged: JSON.stringify(before.game) !== JSON.stringify(after.game),
    accountingChanged:
      before.accounting.initialQ !== after.accounting.initialQ ||
      before.accounting.externalQ !== after.accounting.externalQ,
    supportMeaning: 'global-endpoint-assessment',
    motion: {
      status: 'not-observed',
      reason: 'endpoint-states-do-not-identify-matter',
      requiresExecutionTrace: true,
    },
    runBudget,
  };
}
