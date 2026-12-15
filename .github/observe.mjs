import strict from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const events = [];
function digest(value) {
  return createHash('sha256').update(JSON.stringify(value, (_,v) => {
    if (typeof v === 'bigint') return ['bigint',v.toString()];
    if (typeof v === 'number' && (Object.is(v,-0) || !Number.isFinite(v))) return ['number',Object.is(v,-0)?'-0':String(v)];
    if (typeof v === 'undefined') return ['undefined'];
    if (v instanceof RegExp) return ['regex',v.source,v.flags];
    if (typeof v === 'function') return ['callback'];
    return v;
  })).digest('hex');
}
export function event(...row) { events.push(row); }
export function site(id) {
  const check = (method) => (...args) => {
    const hash = digest(args);
    let error = null;
    if (method === 'throws') {
      const fn = args[0];
      args[0] = () => {
        try { return fn(); }
        catch (e) { error = [e.name, e.message]; throw e; }
      };
    }
    const result = (method === 'assert' ? strict : strict[method])(...args);
    event('check',id,method,hash,error);
    return result;
  };
  return Object.assign(check('assert'),{equal:check('equal'),deepEqual:check('deepEqual'),throws:check('throws')});
}
process.on('exit',() => writeFileSync('replay-trace.json', JSON.stringify(events)));
