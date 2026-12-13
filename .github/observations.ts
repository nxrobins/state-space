import { afterAll, beforeEach } from 'vitest';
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
    if (v instanceof Error) return ['error', v.name, v.message];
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

beforeEach(ctx => {
  title = ctx.task.name;
  logEvent(0, 'case', title, 0, null, null);
});
globalThis.__reactiveObservation = (object, name, args, output) => {
  logEvent(0, 'session', name, identity(object), digest(args), digest(output));
};
afterAll(() => {
  delete globalThis.__reactiveObservation;
  writeFileSync('observed-SUITE_NAME.json', JSON.stringify(events));
});
