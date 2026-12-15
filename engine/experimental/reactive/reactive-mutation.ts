/** One guard per owner. Even if a callback swallows the nested error, the
 * outer operation must check again immediately before publishing its state. */
export function reactiveMutation3D(owner: 'world' | 'domain' | 'session') {
  let mutating = false,
    poisoned = false;
  const invalidated =
    owner === 'world'
      ? 'Reactive world mutation was invalidated by reentry.'
      : `Reactive ${owner} mutation invalidated by reentry.`;
  return <T>(operation: (ensure: () => void) => T): T => {
    if (mutating) {
      poisoned = true;
      throw Error(`Reactive ${owner} mutations cannot reenter.`);
    }
    mutating = true;
    try {
      return operation(() => {
        if (poisoned) throw Error(invalidated);
      });
    } finally {
      mutating = false;
      poisoned = false;
    }
  };
}
