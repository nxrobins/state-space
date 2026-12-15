from pathlib import Path
import subprocess,json,re
tests=["engine/experimental/gameplay/change-reports.test.ts","engine/experimental/reactive/reactive-worker-observations.test.ts","engine/experimental/gameplay/gameplay-geometry.test.ts","engine/experimental/gameplay/action-journal.test.ts","engine/experimental/gameplay/path-journal.test.ts","engine/experimental/gameplay/translation-paths.test.ts","engine/experimental/motion-trace.test.ts","engine/experimental/tactical/tactical-renderer.test.ts","engine/experimental/tactical/tactical-worker-changes.test.ts","engine/experimental/tactical/tactical-worker-journal.test.ts","engine/experimental/gameplay/motion-paths.test.ts"]
tactical,reactive,scan,_,_,target=["engine/experimental/gameplay/change-reports.ts","engine/experimental/reactive/reactive-changes.ts","engine/experimental/gameplay/change-scan.ts","engine/experimental/gameplay/change-reports.test.ts","engine/experimental/reactive/reactive-worker-observations.test.ts","engine/experimental/gameplay/observation-target.ts"]
def original(v,f):
    return subprocess.check_output(['git','show','HEAD:'+f],cwd=v)
out=Path('traces').resolve()
failures=[]
for v in [Path('prior'),Path('revised')]:
    prior=v.name=='prior'
    for f in tests+[tactical,reactive]:
        (v/f).write_bytes(original(v,f))
    t=tactical if prior else scan
    r=reactive if prior else scan
    faults=[
        ('merge',0,'adjacent changed indices',t,'last[0] + last[1] === i','last[0] + last[1] === i + 1','to match object|to match'),
        ('partial',0,'overflow keeps the exact count',t,'result.runs = [];','/* retain partial runs */','deeply equal'),
        ('temperature',0,'one quantum changes exact temperature',t,'(va !== vb || qa !== qb) && temperatureQ','(va !== vb) && temperatureQ','deeply equal'),
        ('holds',0,'hold lifetime changes',t,'ha?.id !== hb?.id || ha?.expiresAtTick !== hb?.expiresAtTick','ha?.id !== hb?.id','deeply equal'),
        ('support',0,'temporary anchors reach',t,'pa.distances[i] !== pb.distances[i]','false','deeply equal'),
        ('spill',0,'one budget covers all channels',tactical,'const n = a.packedCells.length;', 'budget.remaining = runBudget; const n = a.packedCells.length;', 'to match object|to match'),
        ('reactive-budget',1,'work budgets produce identical reports',reactive,'progress.scannedCells + work','progress.scannedCells + work + 1','to be'),
        ('reactive-bounds',1,'zero run budget retains',r,'result.count++;','if (budget.remaining > 0) result.count++;','to be'),
        ('reactive-packing',1,'one shared budget bounds',r,'if (pa !== pb) records.packed.add(i);' if prior else 'if (packed && va !== vb) add(packed, i);','/* drop packed */','to match object|to match'),
    ]
    if not prior:
        faults.extend([
            ('early-return',1,'the last packed run',scan,'if (last && last[0] + last[1] === i)', 'if (budget.remaining > 0 && last && last[0] + last[1] === i)','deeply equal'),
            ('refund',0,'one budget covers all channels',scan,'result.runs = [];','budget.remaining += result.runs.length; result.runs = [];','deeply equal|to be'),
            ('preview',0,'no-op and game-only',target,'Object.freeze({ ...value.base })','{ ...value.base }','to be'),
            ('commit',0,'preview and committed reports',target,'Object.freeze({ ...value.revision })','{ ...value.revision }','to be'),
        ])
    for key,index,title,file,a,b,pattern in faults:
        data=original(v,file)
        source=data.decode().replace('\r\n','\n')
        assert source.count(a)==1,(key,source.count(a))
        (v/file).write_text(source.replace(a,b))
        base=out/f'{v.name}-{key}'
        command=['uv','run','python','-B','-m','scripts.verification_guard','--kind','cpu','--timeout','150','--','node','node_modules/vitest/vitest.mjs','run','--reporter=json','--outputFile='+str(base)+'.json',tests[index],'--config','engine/vitest.bounded.config.ts','-t',title]
        result=subprocess.run(command,cwd=v,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        (v/file).write_bytes(data)
        base.with_suffix('.log').write_bytes(result.stdout)
        report=base.with_suffix('.json')
        if not report.exists():
            print(result.stdout.decode(errors='replace')[-1200:])
            failures.append([v.name,key,'no report'])
            continue
        r=json.loads(report.read_bytes())
        cases=[e for x in r['testResults'] for e in x['assertionResults'] if e['status'] in ['failed','passed']]
        shouldFail=True
        print(v,key,result.returncode,r['numFailedTests'],r['numPassedTests'])
        for e in cases:
            print(e['title'],(e['failureMessages'] or ['pass'])[0][:200])
        if not (result.returncode==int(shouldFail) and len(cases)==1 and cases[0]['title'].startswith(title) and
                r['numFailedTests']==int(shouldFail) and r['numPassedTests']==int(not shouldFail) and
                (not shouldFail or re.search(pattern,' '.join(cases[0]['failureMessages']),re.I))):
            failures.append([v.name,key,'unexpected result'])
assert not failures,failures
