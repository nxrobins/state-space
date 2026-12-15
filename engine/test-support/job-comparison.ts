import { recordComparison } from './comparison.js';

type Job = {
  progress(): { status: string };
  advance(work?: number): unknown;
  cancel(): boolean;
  result(): object;
};

function observe(call: () => unknown) {
  try {
    return call();
  } catch (error) {
    return [(error as Error).name, (error as Error).message];
  }
}

// Exercise detached methods, partial cancellation, publication and terminal error precedence.
// Pass jobs ignore extra arguments. Budgeted jobs reject zero without consuming any work.
export function recordJob(name: string, create: () => Job) {
  const partial = create();
  const cancelled = [
    partial.advance(1),
    partial.cancel(),
    partial.progress(),
    partial.cancel(),
    observe(partial.result),
    observe(partial.advance),
    observe(() => partial.advance(0)),
  ];
  const job = create();
  const steps = [
    job.progress(),
    observe(job.result),
    observe(() => job.advance(0)),
    job.progress(),
  ];
  const budgets = [1, 2, undefined, 256];
  for (let i = 0; job.progress().status === 'running'; i++) {
    if (i >= 1000) throw Error('Tiny job exceeded its bound.');
    steps.push(job.advance(budgets[i % budgets.length]));
  }
  const first = job.result();
  recordComparison('reactive-job-' + name, [
    Object.keys(job),
    Object.isFrozen(job),
    cancelled,
    steps,
    job.progress(),
    first,
    job.cancel(),
    observe(job.advance),
    observe(() => job.advance(0)),
    first === job.result(),
  ]);
}
