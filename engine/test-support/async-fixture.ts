/* Test-controlled completion, with no timers or native work. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

/** Keep the same finite microtask bound and each suite's diagnostic. */
export function waitForBoundary(message: string) {
  return async (reached: () => boolean) => {
    for (let i = 0; i < 400; i++) {
      if (reached()) return;
      await Promise.resolve();
    }
    throw Error(message);
  };
}
