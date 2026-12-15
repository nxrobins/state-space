/** Internal lifecycle for jobs with flat progress records and a single publication. */
import { cloneReactiveData3D, reactiveInteger3D } from './reactive-registry.js';

// A shallow snapshot is sufficient only when every progress field is a primitive.
type Progress = Record<string, string | number> & { status: 'running' | 'complete' | 'cancelled' };
type Plan<R> = {
  work: 'pass' | 'step' | number;
  stopped: string;
  incomplete: string;
  copy: 'reactive' | 'structured';
  /** Return the validated output only on the publishing step. */
  step(work: number): R | undefined;
  cancel?(): void;
};

/** Only the active plan closes over scratch state. Drop it on either terminal transition.
 * Public readers get copies. The internal output() hand-off belongs to the owning stage.
 */
export function startReactiveJob3D<P extends Progress, R extends object>(state: P, plan: Plan<R>) {
  const { work, stopped, incomplete, copy } = plan;
  let active: Plan<R> | undefined = plan;
  let published: R | undefined;
  const progress = (): P => ({ ...state });
  const cancel = () => {
    if (!active) return false;
    if (Object.hasOwn(active, 'cancel')) active.cancel!();
    active = undefined;
    state.status = 'cancelled';
    return true;
  };
  const output = () => {
    if (!published || state.status !== 'complete') throw Error(incomplete);
    return published;
  };
  const { advance, result } = {
    advance(budget = 64) {
      // Reject invalid work before checking terminal state, without cancelling a live job.
      if (typeof work === 'number') reactiveInteger3D(budget, 1, work);
      if (!active) throw Error(stopped);
      try {
        const result = active.step(budget);
        if (result !== undefined) {
          published = result;
          active = undefined;
          state.status = 'complete';
        }
      } catch (error) {
        cancel();
        throw error;
      }
      return progress();
    },
    result() {
      const value = output();
      return copy === 'reactive' ? cloneReactiveData3D(value) : structuredClone(value);
    },
  };
  // Pass jobs have always enumerated advance before cancel.
  const job = Object.freeze(
    work === 'pass' ? { progress, advance, cancel, result } : { progress, cancel, advance, result },
  );
  return { job, output };
}
