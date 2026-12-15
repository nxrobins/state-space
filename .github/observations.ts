import { afterAll, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const events = [];
let title;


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
    if (v instanceof Error) return ['error',v.name,v.message];
    if (v instanceof Promise) return ['promise'];
    if (ArrayBuffer.isView(v)) return [v.constructor.name,v.byteLength,
      createHash('sha256').update(new Uint8Array(v.buffer,v.byteOffset,v.byteLength)).digest('hex')];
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

let sequence=0;
globalThis.__newProbeSession=()=>++sequence;
globalThis.__sessionObservation = (id, name, value) => {
  events.push({test:title, kind:'session', id, name, digest:digest(value)});
};
globalThis.__observer = (file,line,value) => {
  const actual=digest(value);
  const intercept=(subject,prefix='')=>new Proxy(subject,{
    get(target, key){
      const matcher=Reflect.get(target,key);
      if(['not','rejects','resolves'].includes(key))return intercept(matcher,prefix+key+'.');
      return (...args)=>{
        events.push({test:title,kind:'assertion',file,line,name:prefix+key,actual,expected:digest(args)});
        return Reflect.apply(matcher,target,args);
      }
    }
  });
  return intercept(expect(value));
};
beforeEach(({ task })=>{
  title=task.name;
  events.push({test:title,kind:'case'});
});
afterAll(()=>{
  delete globalThis.__sessionObservation;
  delete globalThis.__newProbeSession;
  delete globalThis.__observer;
  writeFileSync('observed-SUITE_FILE.json',JSON.stringify(events));
});
