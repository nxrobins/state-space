import { afterAll, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const events = [];
let title;
let enabled = true;

// Snapshot only own descriptors, including key order and local object identity.
// No getter calls, even on the malformed input case.
function digest(value) {
  const seen = new WeakMap();
  let next = 0;
  function encode(v) {
    if (v === undefined) return ['undefined'];
    if (Object.is(v, -0)) return ['number', '-0'];
    if (typeof v === 'bigint') return ['bigint', String(v)];
    if (typeof v === 'number' && !Number.isFinite(v)) return ['number', String(v)];
    if (typeof v === 'function') return ['function'];
    if (typeof v === 'symbol') return ['symbol', String(v)];
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof RegExp) return ['regex', String(v)];
    if (seen.has(v)) return ['ref',seen.get(v)];
    seen.set(v, ++next);
    const descriptors = Object.getOwnPropertyDescriptors(v);
    return [Array.isArray(v) ? 'array' : 'object', Reflect.ownKeys(descriptors).map(k=>{
      const d = descriptors[k];
      return [String(k), d.enumerable, d.configurable,
        'value' in d ? [d.writable,encode(d.value)] : ['accessor',!!d.get,!!d.set]];
    })];
  }
  return createHash('sha256').update(JSON.stringify(encode(value))).digest('hex');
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

globalThis.__fluidRecord = (name,id,args,value,error) => {
  logEvent(0, 'job', name, id, digest(args), digest(value));
  const e = events.at(-1);
  if (error) e.error = [error.name, error.message];
  if (name === 'input') {
    const scene = args[0];
    const descriptor=Object.getOwnPropertyDescriptor(scene, 'dt');
    if (descriptor?.get) e.accessor = true;
    e.xVelocities=scene.particles.map(p=>{
      const x=p.parcel.velocity[0];
      return Object.is(x,-0) ? '-0' : String(x);
    });
    e.volume=scene.boundaries.map(b=>b.volume);
    e.samples=scene.boundaries.map(b=>b.position.slice());
    e.points=scene.contacts?.map(c=>c.point.slice()) ?? [];
  }
  if (name === 'advance') e.budget = args[0] ?? 'default';
};
afterAll(() => {
  delete globalThis.__fluidRecord;
  writeFileSync('observed-fluids.json', JSON.stringify(events));
});
