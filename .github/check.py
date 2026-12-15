import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

case=sys.argv[1]
names={'mission':'crossing_mission','multi':'multi_turn_crossing','team':'two_unit_crossing'}
driver=f"scripts/verify_{names[case]}.mjs"
helper="scripts/crossing_order_replay.mjs"
controller="scripts/commanded_crossing_turn.mjs"
reports=Path("evidence")
reports.mkdir(exist_ok=True)
command=["uv","run","python","-B","-m","scripts.verification_guard","--kind","cpu","--timeout","600","--stall","150","--","node",driver]
def once(s,a,b):
    assert s.count(a)==1, (a,s.count(a))
    return s.replace(a,b)

def instrument(version):
    shutil.copyfile("probe/.github/observe.mjs",f"{version}/scripts/observe.mjs")
    for name in [helper,driver]:
        path=Path(version,name)
        lines=path.read_text().splitlines(True)
        for i, line in enumerate(lines):
            lines[i]=re.sub(r'\bassert(?=[.(])',f"site('{path.name}:{i+1}')",line)
        s=once("".join(lines),"import assert from 'node:assert/strict';","import {site,event} from './observe.mjs';")
        if name==helper:
            s=once(s,"while (plan.status() === 'running')", """let advances = 0;
  event('start',budget);
  while (plan.status() === 'running')""")
            s=once(s,"if (frame) visit(frame);", """advances++;
    if (frame) {
      event('frame',advances,frame.result.snapshot.tick);
      visit(frame);
    }""")
            s=once(s,"return plan.result();","event('end',advances); return plan.result();")
            s=once(s,"if (boundaries.includes(i))","if (boundaries.includes(i) && (event('restore',i),true))")
            s=once(s,"let world = api.createMultiphysicsWorld3D","event('replay', frames.length,boundaries); let world = api.createMultiphysicsWorld3D")
        path.write_text(s)

records=[]
def run(version, label, failure=None):
    print(case, version, label, flush=True)
    root=Path(version)
    paths=set(root.glob("dist/verification/*/*/summary.json"))
    t=time.monotonic()
    r=subprocess.run(command,cwd=root,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    elapsed=time.monotonic()-t
    target=reports/(version+'-'+label)
    target.with_suffix('.log').write_bytes(r.stdout)
    print(r.stdout.decode(errors="replace")[-1150:], flush=True)
    new=set(root.glob("dist/verification/*/*/summary.json"))-paths
    assert len(new)==1,new
    f=new.pop()
    summary=json.loads(f.read_text())
    assert summary['revision']==subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
    records.append(dict(version=version,run=label,code=r.returncode,elapsed=elapsed,status=summary['status'],progress=summary.get('progress',summary.get('preview')),error=summary.get('error','')[:240]))
    (reports/'runs.json').write_text(json.dumps(records,indent=2))
    if failure:
        assert r.returncode!=0 and summary['status']=='failed' and failure in summary['error'], records[-1]
    else:
        assert r.returncode==0 and summary['status']=='complete', records[-1]
    shutil.copytree(f.parent,target)
    if label=='trace':
        shutil.copyfile(root/'replay-trace.json',reports/(version+'.json'))

def original(version):
    for name in [driver,helper,controller]:
        p=Path(version,name)
        p.write_bytes(subprocess.check_output(['git','show','HEAD:'+name],cwd=version))

order=['prior','revised'] if case!='multi' else ['revised','prior']
for v in order:
    run(v,'clean')
for v in reversed(order):
    instrument(v)
    try:
        run(v,'trace')
    finally:
        original(v)

def stream(v):
    for row in json.loads((reports/(v+'.json')).read_text()):
        if row[0]=='check':
            if v=='revised' and row[1]=='verify_two_unit_crossing.mjs:151':
                continue
            del row[1]
        yield row
prior=list(stream('prior'))
revised=list(stream('revised'))
assert len(prior)==len(revised),(len(prior),len(revised))
for i,(a,b) in enumerate(zip(prior,revised)):
    assert a==b, (i,a,b)
print('Compared', len(prior),'ordered observations')
faults={
'mission': [
 ('cancel',controller,'plans.delete(handle);\n        return true;', 'plans.delete(handle);\n        return false;', 'p.cancel()'),
 ('publish',controller,'return { edits, result };','live = fork; return { edits, result };','preview modified the live save'),
 ('bad-save','examples/crossing-mission/mission.mjs','save?.schema !== schema ||','save == null ||','Missing expected exception')
],
'multi': [
 ('count',helper,'if (frame) visit(frame);','if (frame && frame.result.snapshot.tick !== 1) visit(frame);','249 !== 250'),
 ('early',controller,'return { edits, result };','live = fork; return { edits, result };','preview escaped at tick 1')
],
'team': [
 ('log',helper,'world.prepare(copyfn(expected.edits), 1)','world.prepare([], 1)','log preview tick 1'),
 ('replayed',helper,'if (frame) visit(frame);','if (frame) visit(budget === 1 ? {...frame, fault:true} : frame);','serialized order replay tick 1')
]}
for label,name,a,b,message in faults[case]:
    for v in order:
        p=Path(v,name)
        old=p.read_bytes()
        match=a.replace("copyfn", "jsonCopy" if v=='prior' else "copy")
        try:
            p.write_text(once(old.decode(),match,b))
            run(v,label,message)
        finally:
            p.write_bytes(old)
    assert records[-1]['progress']==records[-2]['progress'],records[-2:]
    print('Detected',label,flush=True)
