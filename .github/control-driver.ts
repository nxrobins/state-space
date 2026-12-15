import { createRigidStep3D as referenceStep } from './rigid-main.js';
import strict from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll } from 'vitest';
const compared = [], differences = [], killed = [];
const digest = (x) => createHash('sha256').update(JSON.stringify(x, (_,v)=> Object.is(v,-0)?'~negative-zero':v)).digest('hex');

function paired(parcels, options, bonds, anchors, legacy = false, family = 'suite') {
  const original = structuredClone([parcels, options, bonds, anchors]);
  function trace(create) {
    const steps = [];
    try {
      const job = create(parcels, bonds, anchors, options, undefined, legacy);
      for (;;) {
        const event = job.next();
        if (event.done) return {steps, result:event.value};
        steps.push([event.value.phase,event.value.work]);
      }
    } catch (error) {return {steps, failure:[error.name,error.message], error};}
  }
  const a = trace(referenceStep);
  const b = trace(createRigidStep3D);
  try {
    strict.deepStrictEqual(original, [parcels,options,bonds,anchors]);
    strict.deepStrictEqual(b.steps,a.steps);
    strict.deepStrictEqual(b.failure,a.failure);
    strict.deepStrictEqual(b.result,a.result);
    strict.equal(digest(b.result ?? b.failure),digest(a.result ?? a.failure));
  } catch (e) { differences.push([compared.length, String(e).slice(0,500)]); throw e; }
  const counts = {};
  for (const [phase, work] of a.steps) counts[phase]=(counts[phase]||0)+1;
  compared.push({ family, legacy, steps:a.steps.length, counts, input:digest(original), sequence:digest(a.steps),
                  failure:a.failure, outcome:digest(a.result ?? a.failure) });
  if (b.error) throw b.error;
  return b.result;
}

test('fresh cache per solver, both rule variants, three impact times and six moving poses', () => {
  for(const legacy of [false,true]) for(const t of [0.01,0.05,0.09]) for(let i=0;i<6;i++){
    const speed=1+i/4, g=10, restitution=i%2?0.5:1;
    const source=parcel('falling',[0,1+speed*t+g*t*t/2,0],[0,-speed,0]);
    const floor=parcel('floor',[0,0,0],[0,0,0],[4,0.5,4]);
    const result=paired(i%2?[source,floor]:[floor,source],{dt:0.1,gravity:[0,-g,0],friction:0,restitution},[],['floor'],legacy,'ballistic');
    const dy=(speed+g*t)*restitution*(0.1-t)-g*(0.1-t)**2/2;
    expect(result.parcels.find(p=>p.id==='falling').center[1]).toBeCloseTo(1+dy,6);
  }
});

afterAll(()=>{
  writeFileSync('dist/verification/rigid-control.json',JSON.stringify({compared,differences,killed}));
  expect(differences).toEqual([]);
  expect(compared.filter(r=>r.family==='ballistic')).toHaveLength(36);
  expect(compared.filter(r=>r.family==='suite' && r.failure).length).toBeGreaterThan(0);
  expect(killed).toHaveLength(10);
});
