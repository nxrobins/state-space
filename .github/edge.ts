import { writeFileSync } from 'node:fs';
import { test, expect, afterAll } from 'vitest';
import { holdPhysics, STRUCTURAL_CALLS } from '../../test-support/hold-physics.js';
import { CpuStructuralWorld3D } from '../structural/structural-world-core.js';
import { createTacticalSessionCore3D } from './tactical-session-core.js';
holdPhysics(...STRUCTURAL_CALLS, 'solveStructure3D', 'volumeStep');
const rows = [];
function world() {
  return new CpuStructuralWorld3D({ width:4, height:4, depth:4, chunkSize:4 }).snapshot();
}
const initial = { worldId:'capture', gameRulesVersion:'v1', terrain:world(), game:{ap:4}, reservoirs:[{id:'flask',terrain:world()}] };
const absent = Symbol('absent');
function runOptions(s, values) {
  let reads=[];
  const options = {horizonTicks:0};
  for (const [k,v] of Object.entries(values)) if (v!==absent) options[k]=v;
  const proxy=new Proxy(options,{
    ownKeys(o){reads.push(['keys']);return Reflect.ownKeys(o)},
    getOwnPropertyDescriptor(o,k){reads.push(['descriptor',k]);return Reflect.getOwnPropertyDescriptor(o,k)},
    get(o,k){reads.push(['get',k]);return Reflect.get(o,k)}
  });
  let branch;
  try {
    branch=s.branch(proxy);
  } catch(e) {
    rows.push(['reject',reads,e.name,e.message]);
    return;
  }
  rows.push(['accept',reads,branch.inspect().preview,branch.motion().status,branch.journal().status,branch.paths().status]);
  branch.discard();
}
for (const requiresPaths of [false,true]) test('ordered capture reads '+requiresPaths,()=>{
  const s=createTacticalSessionCore3D(initial,()=>{throw Error('unexpected driver')},{requiresPaths,reduceTick:({game})=>game});
  const flags=[absent,undefined,false,true,null,0];
  for (const capturePaths of flags) for(const captureJournal of flags) for (const captureMotion of flags)
    runOptions(s,{capturePaths,captureJournal,captureMotion});
  for(const [flag,key] of [['capturePaths','pathMaxEntries'],['captureJournal','journalMaxRuns'],['captureMotion','motionMaxEntries']]) {
    for(const value of [absent,undefined,null,-1,0,1,1.5,4096,65536,Number.MAX_SAFE_INTEGER,'1'])
      for(const enabled of [true,false]) runOptions(s,{[flag]:enabled,[key]:value});
    let touched=0;
    for (const property of [flag,key]) {
      const object=Object.defineProperty({horizonTicks:0},property,{enumerable:true,get(){touched++;throw Error('getter executed')}});
      expect(()=>s.branch(object)).toThrow(/record fields/);
      const inherited=Object.assign(Object.create(object),{horizonTicks:0});
      s.branch(inherited).discard();
    }
    expect(touched).toBe(0);
  }
  expect(s.revision.revision).toBe(0);
});
test('charge edits and zero tick advances against one operation budget',async()=>{
  const s=createTacticalSessionCore3D(initial,()=>{throw Error('unexpected driver')});
  for(const failAdvance of [false,true]) {
    const b=s.branch({horizonTicks:0});
    for(let n=0;n<128;n++){b.setGame({ap:n});await b.advance(0)}
    expect(b.inspect().preview.operation).toBe(256);
    if(failAdvance) await expect(b.advance(0)).rejects.toThrow(/branch operations/);
    else expect(()=>b.setGame({ap:257})).toThrow(/branch operations/);
    expect(b.status).toBe('failed');
    expect(s.snapshot().game.ap).toBe(4);
    rows.push(['operation-budget',failAdvance,b.status,s.revision]);
  }
});
test('commit, restore, retained access and failed publication',async()=>{
  const retained=[],calls=[];
  let session;
  const factory=(input,id,...capture)=>{
    const s=structuredClone(input);
    calls.push(['driver',id,s.tick,...capture]);
    return {step(){s.tick++;}, snapshot(){return s;}, close(){calls.push(['close',id]);},load(){throw Error('unexpected reload')}};
  };
  session=createTacticalSessionCore3D(initial,factory,{
    reduceTick(c){retained.push(c);return {ap:c.game.ap-1}},
    validateGame({game}){
      if(session){
        calls.push(['check',game,session.revision]);
        expect(()=>session.branch({horizonTicks:0})).toThrow(/in progress/);
      }
      return game.ap>=0;
    }
  },async()=>{calls.push(['yield'])});
  const snapshot=session.snapshot();
  const sibling=session.branch({horizonTicks:0});
  const invalid=session.branch({horizonTicks:0});
  invalid.setGame({ap:-1});
  expect(()=>session.commit(invalid)).toThrow(/rejected/);
  expect(invalid.status).toBe('failed');
  expect(sibling.status).toBe('ready');
  expect(session.snapshot()).toEqual(snapshot);
  const b=session.branch({horizonTicks:3});
  await b.advance(2);await b.advance(1);
  const result=session.commit(b);
  expect(sibling.status).toBe('stale');
  expect(result.snapshot.game.ap).toBe(1);
  const second=session.branch({horizonTicks:0});
  const obsolete=session.snapshot();
  obsolete.game.ap=-1;
  expect(()=>session.restore(obsolete)).toThrow(/rejected/);
  expect(second.status).toBe('ready');
  expect(session.snapshot()).toEqual(result.snapshot);
  const restored=session.restore(snapshot);
  expect(restored.revision).toBe(2);
  expect(second.status).toBe('stale');
  expect(()=>session.commit(b)).toThrow(/committed/);
  expect(()=>session.commit(second)).toThrow(/stale/);
  rows.push(['publication',calls,result.snapshot,result.receipt,restored,result.motion(),result.paths(),result.journal()]);
  for(const [i,c] of retained.entries()) for(const domain of [null,'flask']){
    const left=c.beforeQueries({domain}),right=c.queries({domain});
    expect(left.stamp).toMatchObject({kind:'preview',domain,tick:i,completedTicks:i,operation:i<2?1:2});
    expect(right.stamp).toMatchObject({kind:'preview',domain,tick:i+1,completedTicks:i+1,operation:i<2?1:2});
    expect(left).toBe(c.beforeQueries({domain}));
    expect(right).toBe(c.queries({domain}));
    rows.push(['retained',i,domain,left.stamp,right.stamp]);
  }
});
afterAll(()=>writeFileSync('edge-cases.json',JSON.stringify(rows)));
