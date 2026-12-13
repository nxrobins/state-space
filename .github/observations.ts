import { afterAll, beforeEach, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const events = [];
let title;
let enabled = true;
const identities = new WeakMap();
let serial = 0;
function identity(object) {
  if (!identities.has(object)) identities.set(object, ++serial);
  return identities.get(object);
}

function digest(value) {
  const bytes = JSON.stringify(value, (_, v) => {
    if (v === undefined) return ['undefined'];
    if (Object.is(v, -0)) return ['number', '-0'];
    if (typeof v === 'bigint') return ['bigint', String(v)];
    if (typeof v === 'number' && !Number.isFinite(v)) return ['number', String(v)];
    if (typeof v === 'function') return ['function'];
    if (v instanceof RegExp) return ['regex', String(v)];
    if (typeof v === 'symbol') return ['symbol', String(v)];
    if (ArrayBuffer.isView(v))
      return [v.constructor.name, v.byteLength, createHash('sha256').update(v).digest('hex')];
    return v;
  });
  return createHash('sha256').update(bytes).digest('hex');
}
function logEvent(line, kind, name, target, input, output) {
  if (enabled) events.push({ test: title, line, kind, name, target, input, output });
}
function observeExpect(line, value) {
  const actual = digest(value);
  function intercept(assertion, prefix = '') {
    return new Proxy(assertion, {
      get(target, key) {
        const matcher = Reflect.get(target, key);
        if (key === 'not') return intercept(matcher, 'not.');
        return (...args) => {
          logEvent(line, 'assertion', prefix + key, 0, actual, digest(args));
          return Reflect.apply(matcher, target, args);
        };
      },
    });
  }
  return intercept(expect(value));
}
function observeCalls(prototype, names, kind, state) {
  for (const name of names) {
    const original = prototype[name];
    if (typeof original !== 'function') throw Error('Missing method ' + name);
    prototype[name] = function (...args) {
      if (!enabled) return original.apply(this, args);
      const receiver = identity(this);
      const input = digest([args, state(this)]);
      const output = original.apply(this, args);
      logEvent(0, kind, name, receiver, input, digest([output, state(this)]));
      if (name === 'startRun') {
        logEvent(0, 'run', args[0], receiver, args[1] ?? 'default', digest(this.profile));
      }
      return output;
    };
  }
}

vi.setSystemTime(new Date('2026-05-30T00:00:00.000Z'));
beforeEach((ctx) => { title = ctx.task.name; });
observeCalls(MemoryStorage.prototype, ['getItem', 'setItem', 'removeItem'], 'storage',
  (store) => [...store.values.entries()]);
if (typeof GameModel !== 'undefined') {
  observeCalls(GameModel.prototype, [
    'startRun', 'subscribe', 'update', 'togglePause', 'playCard', 'chooseReward', 'chooseRoute',
    'startWave', 'useAxisTechnique', 'setAxisFocus', 'save',
  ], 'action', (model) => {
    const run = model.run;
    return {
      profile: model.profile,
      storage: identity(model.storage),
      rng: model.rng.fork('observation').next(),
      run: run && { ...run, stateSpace: run.stateSpace.packedSnapshot() },
    };
  });
}
afterAll(() => {
  vi.useRealTimers();
  writeFileSync(process.env.TRACE_PREFIX + '.SUITE_NAME.json', JSON.stringify(events, null, 2));
});
