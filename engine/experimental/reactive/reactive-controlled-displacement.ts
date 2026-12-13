/** Shared exact actor response to controlled material paths. Internal adapters supply provenance. */
import { controlledDisplacement3D } from '../gameplay/controlled-displacement.js';
import {
  reactiveGeometrySource3D,
  type ReactiveGameplayGeometry3D,
  type ReactiveGeometryStamp3D,
} from './reactive-geometry.js';
import {
  createDisplacementKernel3D,
  type DisplacementOptions3D,
  type DisplacementResult3D,
} from '../gameplay/displacement-kernel.js';
import { readReactiveBody3D, type ReactiveBody3D } from './reactive-body.js';
import type { ReactiveMotionSegment3D } from './reactive-motion-capture.js';
type V = [number, number, number];
export type ReactiveControlledDisplacementResult3D<R extends string> = Omit<
  DisplacementResult3D<R, Readonly<ReactiveGeometryStamp3D>, ReactiveBody3D>,
  'supportFragments'
> & {
  carries: { pass: number; requestedQ: V; origins: number[] }[];
};
export interface ReactiveControlledDisplacement3D<R extends string> {
  readonly rulesVersion: R;
  readonly from: Readonly<ReactiveGeometryStamp3D>;
  readonly to: Readonly<ReactiveGeometryStamp3D>;
  resolve(
    body: ReactiveBody3D,
    options?: DisplacementOptions3D & { maxCarryEntries?: number },
  ): ReactiveControlledDisplacementResult3D<R>;
}
export function createReactiveControlledDisplacement3D<R extends string>(
  before: ReactiveGameplayGeometry3D,
  after: ReactiveGameplayGeometry3D,
  observed: {
    before: object;
    after: object;
    from: Readonly<ReactiveGeometryStamp3D>;
    to: Readonly<ReactiveGeometryStamp3D>;
    paths: {
      status: string;
      stepsObserved: number;
      passes: { index: number; delta: V; segments: ReactiveMotionSegment3D[] }[];
    };
  },
  rulesVersion: R,
  controlledAt: (pass: number) => ReadonlySet<number>,
): ReactiveControlledDisplacement3D<R> {
  const paths = observed.paths,
    source = reactiveGeometrySource3D(before),
    complete = paths.status === 'complete';
  const solver = createDisplacementKernel3D(
    before,
    after,
    {
      ...observed,
      rulesVersion,
      complete,
      members: new Map<number, number>(),
      passes: paths.passes,
      lastPass: paths.stepsObserved - 1,
    },
    source,
    reactiveGeometrySource3D(after).token,
    readReactiveBody3D,
  );
  return controlledDisplacement3D(solver, source, paths.passes, controlledAt, 'displacement');
}
