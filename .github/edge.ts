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
import { MAT, createReactiveMaterialRegistry3D, defaultReactiveMaterialCatalog3D, createReactiveMaterialBlock3D, createReactiveWorldSnapshot3D, createReactiveDomainsSnapshot3D, createReactiveSession3D, createReactiveChangeJob3D } from '../reactive-materials.js';
function observe(state) {
  const n=state.packedCells.length;
  const reactions = new Uint32Array(n);
  reactions[n-1]=state.packedCells[0];
  return { distances:new Int32Array(n), loads:new Uint32Array(n), capacities:new Uint32Array(n), reactions };
}
const budgets=[0,1,2,3,4,5,7,8,16,64,4096];
function rejection(fn) {
  try {fn()}catch(e){return [e.name,e.message]}
  throw Error('no rejection');
}
test('tactical disorder, spill across rows and slices, immutable targets and restore',()=>{
  const s = createTacticalSessionCore3D(initial,()=>{throw Error('unexpected driver')},{},async()=>{},observe);
  const saved=s.snapshot();
  const indexes=[0,1,2,4,5,14,15,16,19,32,63];
  const b=s.branch({horizonTicks:0,capturePaths:true,captureJournal:true,captureMotion:true});
  b.edit([...indexes].reverse().map(i=>({kind:'material',x:i%4,y:(i>>2)%4,z:i>>4,material:MAT.SAND})));
  for(const maxRuns of [-1,0.5,4097,NaN])rows.push(['invalid-tactical',String(maxRuns),rejection(()=>b.changes({maxRuns}))]);
  for(const maxRuns of budgets) {
    const r=b.changes({maxRuns}), m=r.domains[0].channels.material;
    expect(m.count).toBe(indexes.length);
    expect(m.bounds).toEqual({min:[0,0,0],max:[4,4,4]});
    if(maxRuns===0) expect(m.runs).toEqual([]);
    if(maxRuns===4096)expect(m.runs).toEqual([[0,3],[4,2],[14,3],[19,1],[32,1],[63,1]]);
    expect(r.domains[0].channels.support.count).toBe(1);
    expect(Object.isFrozen(r.to.base)).toBe(true);
    rows.push(['preview',r,b.queries().stamp,b.motion(),b.journal(),b.paths()]);
  }
  const c=s.commit(b);
  const r=c.changes();
  expect(Object.isFrozen(r.to.revision)).toBe(true);
  expect(c.changes().to.revision).not.toBe(r.to.revision);
  rows.push(['commit',r,s.snapshot(),s.queries().stamp]);
  s.restore(saved);
  expect(c.changes()).toEqual(r);
  rows.push(['restore',c.changes(),s.snapshot(),s.queries().stamp]);
});
test('reactive work boundaries and every terminal state',async()=>{
  const catalog=defaultReactiveMaterialCatalog3D();
  for(const m of catalog.propertiesCatalog.materials)m.properties.conductivity=0;
  const reg=await createReactiveMaterialRegistry3D(catalog);
  const block=createReactiveMaterialBlock3D(reg,{width:5,height:3,depth:2});
  const domains=createReactiveDomainsSnapshot3D(reg,createReactiveWorldSnapshot3D(reg,block,3),[]);
  const s=createReactiveSession3D(reg,{worldId:'observations',gameRulesVersion:'observations-1',domains,game:{ap:2}});
  const q=s.queries(), b=s.branch({horizonTicks:0});
  b.enqueue({kind:'edit',domain:null,edits:[29,16,15,14,5,4,1,0].map(i=>({kind:'place',material:MAT.WATER,x:i%5,y:Math.floor(i/5)%3,z:Math.floor(i/15),thermal:70}))});
  for(let n=0;b.progress().status!=='ready';n++){ if(n>10000)throw Error('branch bound');b.advance() }
  const end=b.queries();
  const start=maxRuns=>createReactiveChangeJob3D(reg,q,end,{maxRuns});
  for(const maxRuns of [-1,0.5,8193,NaN])rows.push(['invalid-reactive',String(maxRuns),rejection(()=>start(maxRuns))]);
  for(const maxRuns of [...budgets,8192]){
    let reference;
    for(const work of [1,2,7,29,30,64,256]){
      const j=start(maxRuns), progress=[j.progress()];
      while(j.progress().status==='running'){
        if(progress.length>10000)throw Error('job bound');
        progress.push(j.advance(work));
      }
      const r=j.result();
      const c=r.channels.packed;
      expect(c.count).toBe(8);
      expect(c.bounds).toEqual({min:[0,0,0],max:[5,3,2]});
      if(maxRuns===8192)expect(c.runs).toEqual([[0,2],[4,2],[14,3],[29,1]]);
      if(!reference)reference=r;
      expect(r).toEqual(reference);
      const copy=j.result(); copy.channels.packed.runs.length=0;
      expect(j.result()).toEqual(reference);
      rows.push(['work',work,maxRuns,progress,r,j.cancel(),rejection(()=>j.advance())]);
    }
  }
  for(const phase of ['scan','support-before','support-after','support-compare']){
    const j=start(1);
    for(let n=0;j.progress().phase!==phase;n++){if(n>10000)throw Error('phase bound');j.advance(1)}
    expect(j.cancel()).toBe(true);
    rows.push(['cancel',phase,j.progress(),j.cancel(),rejection(()=>j.result()),rejection(()=>j.advance())]);
  }
});
afterAll(()=>writeFileSync('edge-cases.json',JSON.stringify(rows)));
