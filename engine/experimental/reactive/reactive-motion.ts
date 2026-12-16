/** Live provenance for executed tick and command observations. Never imported as a save. */
import { reactiveFields3D, reactiveInteger3D } from './reactive-registry.js';
import {
  reactiveGeometrySource3D,
  type ReactiveGameplayGeometry3D,
  type ReactiveGeometryStamp3D,
} from './reactive-geometry.js';
import {
  REACTIVE_MOTION_RULES_3D,
  type ReactiveMotionReport3D,
} from './reactive-motion-capture.js';
export type ReactiveTickMovement3D = {
  rulesVersion: typeof REACTIVE_MOTION_RULES_3D;
  scope: 'reactive-tick-domain';
  from: Readonly<ReactiveGeometryStamp3D>;
  to: Readonly<ReactiveGeometryStamp3D>;
  status: 'disabled' | 'complete' | 'overflow';
  requiresReexecution: boolean;
  trace: ReactiveMotionReport3D | null;
};
type CommandKind = 'translation' | 'transport';

/** Adjacent preview boundaries advance exactly one tick or one command. */
export function movementBoundary3D(
  before: ReactiveGameplayGeometry3D,
  after: ReactiveGameplayGeometry3D,
  kind: 'movement' | CommandKind,
) {
  const tick = kind === 'movement';
  const a = reactiveGeometrySource3D(before),
    b = reactiveGeometrySource3D(after),
    from = before.stamp,
    to = after.stamp;
  if (
    from.kind !== 'preview' ||
    to.kind !== 'preview' ||
    from.domain !== to.domain ||
    (tick ? from.tick + 1 : from.tick) !== to.tick ||
    from.branchId !== to.branchId ||
    (tick ? from.completedCommands : from.completedCommands + 1) !== to.completedCommands ||
    (tick ? from.completedTicks + 1 : from.completedTicks) !== to.completedTicks ||
    from.horizonTicks !== to.horizonTicks ||
    JSON.stringify(from.base) !== JSON.stringify(to.base) ||
    from.worldRulesVersion !== to.worldRulesVersion ||
    a.shape.some((v, i) => v !== b.shape[i])
  )
    throw Error(`Reactive ${kind} boundaries differ.`);
  return { a, b, from, to };
}

/** Each command family owns its own map. Issuing another report copies
 * the public detail and preserves the original geometry tokens privately. */
export function commandObservations3D<P>(
  kind: CommandKind,
  limits: { defaultEntries: number; entries: number },
) {
  const sources = new WeakMap<
    object,
    {
      before: object;
      after: object;
      from: Readonly<ReactiveGeometryStamp3D>;
      to: Readonly<ReactiveGeometryStamp3D>;
      paths: P;
    }
  >();
  return {
    read(value: { paths: P }) {
      const source = sources.get(value);
      if (!source) throw Error(`Expected a live reactive ${kind} observation.`);
      return source;
    },
    capture(raw: { maxEntries?: number }) {
      reactiveFields3D(raw, [], ['maxEntries']);
      return {
        maxEntries: Object.hasOwn(raw, 'maxEntries')
          ? reactiveInteger3D(raw.maxEntries, 0, limits.entries)
          : limits.defaultEntries,
      };
    },
    bind<R extends string, S extends string>(
      { a, b, from, to }: ReturnType<typeof movementBoundary3D>,
      rulesVersion: R,
      scope: S,
      paths: P,
    ) {
      const source = { before: a.token, after: b.token, from, to, paths };
      return () => {
        const value = { rulesVersion, scope, from, to, paths: structuredClone(paths) };
        sources.set(value, source);
        return value;
      };
    },
  };
}

const sources = new WeakMap<
  ReactiveTickMovement3D,
  {
    before: object;
    after: object;
    from: Readonly<ReactiveGeometryStamp3D>;
    to: Readonly<ReactiveGeometryStamp3D>;
    trace: ReactiveMotionReport3D | null;
  }
>();
export function reactiveTickMovementSource3D(value: ReactiveTickMovement3D) {
  const source = sources.get(value);
  if (!source) throw Error('Expected a live reactive tick movement observation.');
  return source;
}
/** Internal coordinator boundary: no public records can supply observation provenance. */
export function bindReactiveTickMovement3D(
  before: ReactiveGameplayGeometry3D,
  after: ReactiveGameplayGeometry3D,
  status: ReactiveTickMovement3D['status'],
  trace: ReactiveMotionReport3D | null,
): ReactiveTickMovement3D {
  const { a, b, from, to } = movementBoundary3D(before, after, 'movement');
  if (
    status === 'complete' &&
    (!trace ||
      trace.status !== 'complete' ||
      trace.fromTick !== from.tick ||
      trace.toTick !== to.tick ||
      trace.materialCatalogHash !== from.base.materialCatalogHash ||
      trace.worldRulesVersion !== from.worldRulesVersion ||
      a.shape.some((v, i) => v !== [trace.width, trace.height, trace.depth][i]))
  )
    throw Error('Reactive movement trace differs from its boundaries.');
  const owned = status === 'complete' ? structuredClone(trace) : null;
  const value: ReactiveTickMovement3D = {
    rulesVersion: REACTIVE_MOTION_RULES_3D,
    scope: 'reactive-tick-domain',
    from,
    to,
    status,
    requiresReexecution: status !== 'complete',
    trace: structuredClone(owned),
  };
  sources.set(value, { before: a.token, after: b.token, from, to, trace: owned });
  return value;
}
