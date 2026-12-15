from pathlib import Path
import subprocess,json,re
tests=["engine/experimental/gameplay/change-reports.test.ts","engine/experimental/gameplay/material-reservoirs.test.ts","engine/experimental/gameplay/material-transport-coupling.test.ts","engine/experimental/gameplay/translation-paths.test.ts","engine/experimental/tactical/tactical-actions.test.ts","engine/experimental/tactical/tactical-session.test.ts","engine/experimental/tactical/tactical-snapshot-reuse.test.ts"]
core='engine/experimental/tactical/tactical-session-core.ts'
checks='engine/test-support/transaction-checks.ts'
# Each run selects exactly one existing case under the unchanged bail-one supervisor.
faults=[
 ('getter',0,'invalid options reject before observation','return compareGameplayChanges3D(before, after, base, target, options, supportObserver);',"if (options) void options.maxRuns; return compareGameplayChanges3D(before, after, base, target, options, supportObserver);",'to not be called'),
 ('partial',1,'partial driver creation failure','while (drivers.length) {','while (drivers.length > 1) {','deeply equal'),
 ('close',1,'cleanup visits every driver','const driver = drivers.pop()!;','const driver = drivers.shift()!;','deeply equal'),
 ('transport',2,'a throwing final game reducer',"if (r.status === 'running') stop(r, 'failed');\n      throw error;\n    } finally {\n      mutating = false;", "r.status = 'ready';\n      throw error;\n    } finally {\n      mutating = false;", "to be 'failed'"),
 ('validation',3,'commit validation can reject the combined candidate','validate(next);\n        const result = {','live = next;\n        validate(next);\n        const result = {','deeply equal'),
 ('load',4,'driver reload failure discards','await drivers[0].load(overlayHolds3D(working.terrain, working.holds));',"throw Error('wrong reload diagnostic');",'load failure'),
 ('advance',5,'a later simulation failure cannot commit','const cleanup = await closeAll();\n                if (cleanup.length)','live = working;\n                const cleanup = await closeAll();\n                if (cleanup.length)','deeply equal'),
 ('stale',5,'an external commit supersedes pending work','live = next;\n        invalidateOthers();\n        return result;\n      } catch (error)','live = next;\n        return result;\n      } catch (error)',"to be 'stale'"),
 ('alias',6,'initial and public nested arrays','...copySnapshot(r.draft!),\n            preview:', '...r.draft!,\n            preview:', 'read only|non-extensible|frozen|deeply equal'),
]
def original(v,f):
    return subprocess.check_output(['git','show','HEAD:'+f],cwd=v)
out=Path('traces').resolve()
failures=[]
for v in [Path('prior'),Path('revised')]:
    for f in tests+[core,checks]:
        (v/f).write_bytes(original(v,f))
    prior=v.name=='prior'
    pause=('pause',1,'discard during a reservoir tick','if (domain) await pause.wait();','if (!domain) await pause.wait();','deeply equal')
    extra=[] if prior else [
        ('drop-cache',6,'all retained policy arguments','views.set(domain, view);','/* drop memoization */','to be|Object.is'),
        ('wrong-boundary',6,'all retained policy arguments','tickQueries(beforeBoundary, beforeIdentity)','tickQueries(beforeBoundary, tickIdentity)',r'Geometry identity differs from its snapshot\.'),
        ('wrong-progress',6,'all retained policy arguments','tickQueries(beforeBoundary, beforeIdentity)','tickQueries(beforeBoundary, { ...beforeIdentity, completedTicks: tickIdentity.completedTicks })','to match object|to match'),
        ('wrong-domain',6,'all retained policy arguments','let view = views.get(domain);','let view = views.get(null);','to match object|to match')
    ]
    for key,index,title,a,b,pattern in [*faults,pause,*extra]:
        if not prior and key=='validation':
            a='validate(next);\n        const committed = () =>'
            b='live = next;\n        '+a
        if not prior and key=='stale':
            a='live = next;\n    invalidateOthers();'
            b='live = next;'
        if not prior and key=='alias':
            a='...copySnapshot(r.draft!), preview:'
            b='...r.draft!, preview:'
        file=tests[1] if key=='pause' else core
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
