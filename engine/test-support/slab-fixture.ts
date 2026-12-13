import { beforeEach } from 'vitest';
import { recordComparison } from './comparison.js';

// Each case can own multiple sessions. Compare their final states in creation
// order after cleanup, including driver lifetimes and any ordered UI messages.
let observations: (() => unknown)[];
beforeEach(({ task, onTestFinished }) => {
  observations = [];
  onTestFinished(() => {
    if (observations.length)
      recordComparison(
        `slab-${encodeURIComponent(task.name)}`,
        observations.map((read) => read()),
      );
  });
});

export function traceSlab(read: () => unknown) {
  observations.push(read);
}
