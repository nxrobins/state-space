import { expect, test } from 'vitest';
import { wire, channelName, envelope } from './experimental/tactical/tactical-worker-wire.js';
import { workerMessage, workerName, workerEnvelope } from './experimental/reactive/reactive-worker-wire.js';

for (const [protocol, make, read, name] of [
  ['reactive-worker-2', workerMessage, workerEnvelope, workerName],
  ['tactical-worker-7', wire, envelope, channelName],
] as const) {
  test(protocol+' format and validation', () => {
    const payload = { tick: 9, data: [null, false] };
    const packet = make('demo',1,'query',payload);
    expect(packet).toStrictEqual({protocol, channel:'demo', seq:1, kind:'query', payload});
    expect(Object.keys(packet)).toStrictEqual(['protocol','channel','seq','kind','payload']);
    expect(packet.payload).toBe(payload);
    expect(read(packet,'demo')).toBe(packet);
    expect(read({...packet,seq:Number.MAX_SAFE_INTEGER},'demo').seq).toBe(Number.MAX_SAFE_INTEGER);
    for (const patch of [
      {seq:0}, {seq:-1}, {seq:1.25}, {seq:Number.MAX_SAFE_INTEGER+1}, {seq:'1'}, {kind:1},
      {protocol:'wrong'}, {channel:'other'}, {extra:true}
    ]) expect(() => read({...packet,...patch},'demo')).toThrow();
    for (const key of Object.keys(packet)) {
      const bad={...packet};
      Reflect.deleteProperty(bad,key);
      expect(()=>read(bad,'demo')).toThrow();
    }
    expect(name('w'.repeat(128))).toHaveLength(128);
    for(const bad of ['','/x','w'.repeat(129),'a b']) expect(()=>name(bad)).toThrow();
    if (protocol==='reactive-worker-2') expect(name('a/b')).toBe('a/b');
    else expect(()=>name('a/b')).toThrow();
  });
}
