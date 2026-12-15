import { writeFileSync } from 'node:fs';
import { test, expect, afterAll } from 'vitest';
import { holdPhysics, STRUCTURAL_CALLS } from '../../test-support/hold-physics.js';
import { CpuStructuralWorld3D } from '../structural/structural-world-core.js';
import { createTacticalSessionCore3D } from './tactical-session-core.js';
holdPhysics(...STRUCTURAL_CALLS, 'solveStructure3D', 'volumeStep');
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
import { createHash } from 'node:crypto';
const hash=createHash('sha256');
const timings={};
function sample(name,run) {
  const times=[];
  for(let i=0;i<320;i++) {
    const t=performance.now();
    const output=run(i);
    const d=performance.now()-t;
    if(i>=64)times.push(d);
    hash.update(JSON.stringify(output));
  }
  timings[name]=times;
}
test('repeated inert results and resumable change jobs',async()=>{
  const terrain=new CpuStructuralWorld3D({width:8,height:8,depth:8,chunkSize:4}).snapshot();
  const s = createTacticalSessionCore3D({...initial,terrain,reservoirs:[]},()=>{throw Error('unexpected driver')},{},async()=>{},observe);
  const b=s.branch({horizonTicks:0});
  b.edit(Array.from({length:96},(_,i)=>({kind:'material',x:(5*i)%8,y:Math.floor(5*i/8)%8,z:Math.floor(5*i/64),material:MAT.SAND})));
  expect(b.changes().domains[0].channels.material.count).toBe(96);
  sample('tactical',i=>b.changes({maxRuns:[0,1,32,4096][i%4]}));
  const retained = s.commit(b);
  sample('committed',i=>retained.changes({maxRuns:[0,1,32,4096][i%4]}));
  const catalog=defaultReactiveMaterialCatalog3D();
  for(const m of catalog.propertiesCatalog.materials)m.properties.conductivity=0;
  const reg=await createReactiveMaterialRegistry3D(catalog);
  const block=createReactiveMaterialBlock3D(reg,{width:5,height:3,depth:2});
  const domains=createReactiveDomainsSnapshot3D(reg,createReactiveWorldSnapshot3D(reg,block,3),[]);
  const reactive=createReactiveSession3D(reg,{worldId:'observations',gameRulesVersion:'observations-1',domains,game:{ap:2}});
  const q=reactive.queries(), branch=reactive.branch({horizonTicks:0});
  branch.enqueue({kind:'edit',domain:null,edits:[29,16,15,14,5,4,1,0].map(i=>({kind:'place',material:MAT.WATER,x:i%5,y:Math.floor(i/5)%3,z:Math.floor(i/15),thermal:70}))});
  for(let n=0;branch.progress().status!=='ready';n++){ if(n>10000)throw Error('branch bound');branch.advance() }
  const end=branch.queries();
  const start=maxRuns=>createReactiveChangeJob3D(reg,q,end,{maxRuns});
  sample('reactive',i=>{
    const job=start([0,1,3,8192][i%4]);
    const work=i%3===0?1:64;
    for(let n=0;job.progress().status==='running';n++) {
      if(n>10000)throw Error('tiny job bound');
      job.advance(work);
    }
    return job.result();
  });
  expect(start(0).cancel()).toBe(true);
  writeFileSync('sample.json',JSON.stringify({sha256:hash.digest('hex'),timings}));
},60000);
