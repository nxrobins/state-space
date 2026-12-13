function tracedFreeze(object) {
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(object))) {
    const raw = descriptor.value;
    if (typeof raw !== 'function') continue;
    object[name] = function (...args) {
      let result, failure;
      try { return result = Reflect.apply(raw, this, args); }
      catch (e) { failure = [e?.name, e?.message]; throw e; }
      finally {
        // Only inspect owned data. Raw rejected commands can contain traps or cycles.
        globalThis.__reactiveObservation?.(object, name, name === 'advance' ? args : [], [result, failure]);
        if (failure) globalThis.__reactiveObservation?.(object, 'error:' + name, [], failure);
      }
    };
  }
  return Object.freeze(object);
}
