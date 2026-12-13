import json,subprocess,re
from pathlib import Path
prior,preview,reactive,helper=["engine/experimental/tactical/tactical-worker-queries.test.ts","engine/experimental/tactical/tactical-worker-preview-queries.test.ts","engine/experimental/reactive/reactive-worker-observations.test.ts","engine/test-support/tactical-query-fixture.ts"]
tactical='engine/experimental/tactical/tactical-worker-queries.ts'
client='engine/experimental/reactive/reactive-worker-client.ts'
def original(folder,file):
    return subprocess.check_output(['git','show','HEAD:'+file],cwd=folder)
controls=[
    ('order',tactical,'    base,\n    results,\n  }) as TacticalWorkerQueryBatch3D;', '    base,\n    results: results.reverse(),\n  }) as TacticalWorkerQueryBatch3D;',
        [prior],['all five query operations match direct fixed-point'],'Worker query result order or domain differs'),
    ('boundary',tactical,'preview: { base, branchId, operation, horizonTicks, completedTicks },',
        'preview: { base, branchId, operation, horizonTicks, completedTicks: completedTicks + 1 },',
        [preview],['all operations match direct preview'],'Worker preview query boundary differs'),
    ('getter',tactical,'  const owned = portable(value);',
        "  if (Object.getOwnPropertyDescriptor(value[0] ?? {},'request')?.get) void value[0].request;\n  const owned = portable(value);",
        [prior],['empty, oversized, sparse'],'to not be called at all, but actually been called 1 times'),
    ('getter-preview',tactical,'  const owned = portable(value);',
        "  if (Object.getOwnPropertyDescriptor(value[0] ?? {},'request')?.get) void value[0].request;\n  const owned = portable(value);",
        [preview],['invalid batches fail before sending'],'to not be called at all, but actually been called 1 times'),
    ('revision',tactical,'    base,\n    results,\n  }) as TacticalWorkerQueryBatch3D;', '    base: { ...base, revision: base.revision + 1 },\n    results,\n  }) as TacticalWorkerQueryBatch3D;',
        [prior],['all five query operations match direct fixed-point'],'Worker query batch identity differs'),
    ('swap',tactical,'    base,\n    results,\n  }) as TacticalWorkerQueryBatch3D;', '    base,\n    results: [results[1],results[0],...results.slice(2)],\n  }) as TacticalWorkerQueryBatch3D;',
        [prior],['all five query operations match direct fixed-point'],'Worker query result order or domain differs'),
    ('commit',client,'    commit(ticket) {\n      usable();',
        '    commit(ticket) {\n      usable();\n      if (!active) return Promise.resolve({ snapshot: current() });',
        [reactive],['cancelling the parent ticket'],'to throw an error'),
]
out=Path('traces').resolve()
failures=[]
for v in [Path('prior'),Path('revised')]:
    for file in [prior,preview,reactive,helper,'engine/test-support/microtask-transport.ts','engine/test-support/worker-bus.ts']:
        (v/file).write_bytes(original(v,file))
    lost=out/(v.name+'-lost.json')
    run=subprocess.run(['uv','run','python','-B','-m','scripts.verification_guard','--kind','cpu','--timeout','150','--','node','node_modules/vitest/vitest.mjs','run','--reporter=json','--outputFile='+str(lost),'engine/experimental/tactical/tactical-worker.test.ts','engine/experimental/reactive/reactive-worker.test.ts','--config','engine/vitest.bounded.config.ts','-t','lost commit response is uncertain|dropped commit reply times out'],cwd=v)
    assert run.returncode==0 and json.loads(lost.read_bytes())['numPassedTests']==2
    for key,file,a,b,tests,targets,pattern in controls:
        data=original(v,file)
        source=data.decode().replace('\r\n','\n')
        assert source.count(a)==1, key
        (v/file).write_text(source.replace(a,b))
        base=out/f'{v.name}-{key}'
        result=subprocess.run(['uv','run','python','-B','-m','scripts.verification_guard','--kind','cpu','--timeout','150','--','node','node_modules/vitest/vitest.mjs','run','--reporter=json','--outputFile='+str(base)+'.json',*tests,'--config','engine/vitest.bounded.config.ts','-t','|'.join(targets)],cwd=v,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        (v/file).write_bytes(data)
        base.with_suffix('.log').write_bytes(result.stdout)
        report=base.with_suffix('.json')
        if not report.exists():
            print(result.stdout.decode(errors='replace')[-1200:])
            failures.append([str(base),'no report'])
            continue
        r=json.loads(report.read_bytes())
        cases=[e for x in r['testResults'] for e in x['assertionResults'] if e['status']=='failed']
        print(v,key,result.returncode,r['numFailedTests'],r['numPassedTests'])
        for e in cases:
            print(e['title'],e['failureMessages'][0][:160])
        if not (result.returncode==1 and len(cases)==len(targets)==r['numFailedTests'] and r['numPassedTests']==0 and
                all(sum(e['title'].startswith(t) for e in cases)==1 for t in targets) and
                all(re.search(pattern,' '.join(e['failureMessages']),re.I) for e in cases)):
            failures.append([str(base),'unexpected failures'])
assert not failures,failures
