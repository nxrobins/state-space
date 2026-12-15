import { expect } from 'vitest';

/** A rejected operation must leave the caller's previously captured state intact. */
export function expectRollback<S>(
  owner: { snapshot(): S },
  before: NoInfer<S>,
  operation: () => unknown,
  ...reason: [expected?: RegExp | string]
) {
  expect(operation).toThrow(...reason);
  expect(owner.snapshot()).toEqual(before);
}

// Try each nested operation once, even when the previous one threw. The outer
// operation must detect reentry despite the caller swallowing those errors.
export function reenterOnKeys<T extends object>(input: T, ...attempts: (() => unknown)[]) {
  let attempted = false;
  return new Proxy(input, {
    ownKeys(target) {
      if (!attempted) {
        attempted = true;
        for (const attempt of attempts) {
          try {
            attempt();
          } catch {
            // Deliberately swallowed by the caller.
          }
        }
      }
      return Reflect.ownKeys(target);
    },
  });
}
