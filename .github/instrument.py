from pathlib import Path
import subprocess,sys
def original(v,f):
    return subprocess.check_output(['git','show','HEAD:'+f],cwd=v).decode()

tests = ["engine/experimental/gameplay/change-reports.test.ts","engine/experimental/gameplay/material-reservoirs.test.ts","engine/experimental/gameplay/material-transport-coupling.test.ts","engine/experimental/gameplay/translation-paths.test.ts","engine/experimental/tactical/tactical-actions.test.ts","engine/experimental/tactical/tactical-session.test.ts","engine/experimental/tactical/tactical-snapshot-reuse.test.ts"]
helper = 'engine/test-support/transaction-checks.ts'
core = 'engine/experimental/tactical/tactical-session-core.ts'
observer = Path(__file__).with_name('observations.ts').read_text()
for path in ('prior','revised'):
    root=Path(path)
    for file in tests+[helper]:
        p=root/file
        lines=original(sys.argv[1],file).splitlines()
        source='\n'.join(row.replace('expect(',f"globalThis.__observer('{file}',{i}, ") for i,row in enumerate(lines,1))
        if file.endswith('.test.ts'):
            source+='\n'+observer.replace('SUITE_FILE',p.name[:-8])
        p.write_text(source+'\n')

    p=root/core
    source=original(path,core)
    def replace(old,new,n=1):
        global source
        assert source.count(old)==n,(old,source.count(old))
        source=source.replace(old,new)
    def before(stmt,obs,n=1):
        replace(stmt,obs+'\n'+stmt,n)
    before('const validate = (s: TacticalSessionSnapshot3D<T>) => {',"""
      const sessionID=globalThis.__newProbeSession?.();
      const logSession=(name:string,...values:unknown[])=>globalThis.__sessionObservation?.(sessionID,name,values);
      logSession('create',live);
    """)
    before("if (\n      validateGame &&","logSession('validate',s,!!validateGame);")
    replace('snapshot: () => copySnapshot(live),',"snapshot: () => (logSession('snapshot',live),copySnapshot(live)),")
    before('unlocked();\n      fields(\n        options,',"logSession('branch-request',live.revision);")
    before('active.add(r);',"logSession('open',r.previewId,r.horizon,r.base,r.draft,r.capturePaths,r.pathMaxEntries,r.captureJournal,r.journalMaxRuns,r.captureMotion,r.motionMaxEntries);")
    before('r.status = status;',"logSession('stop',r.previewId,r.status,status,r.completed,r.inFlightCompleted,live);")
    before('const next = work(r.draft!);',"logSession('edit',r.previewId,kind,r.operations);")
    before('r.draft = reuse.retain(next.draft);',"logSession('edited',r.previewId,kind,next.draft);")
    before('return compareGameplayChanges3D(before, after, base, target, options, supportObserver);',"logSession('report',before,after,base,target);")
    before('if (reduceTranslation)\n          game =',"logSession('translation',!!reduceTranslation,game,terrain.tick);")
    before('if (advancing) throw Error(\'A tactical advancement is already in flight.\');',"logSession('advance',r.previewId,ticks,r.completed);")
    before('drivers.push(\n                  await factory(' if path=='prior' else 'drivers.push(\n                  await openDriver(', "logSession('create-driver',r.previewId,null,working.terrain);")
    before('drivers.push(\n                    await factory(' if path=='prior' else 'drivers.push(await openDriver(', "logSession('create-driver',r.previewId,reservoir.id,reservoir.terrain);")
    before('await drivers[0].load(overlayHolds3D(working.terrain, working.holds));',"logSession('reload',r.previewId,working.terrain,working.holds);")
    before('await drivers[i].step();',"logSession('step',r.previewId,i,k);")
    before('const published = validTerrain(await drivers[i].snapshot());',"logSession('driver-snapshot',r.previewId,i,k);")
    before('const previous = i ? working.reservoirs[i - 1].terrain : working.terrain;', "logSession('driver-result',r.previewId,i,k,published);")
    before('const game = reduceTick\n',"logSession('reducer',r.previewId,!!reduceTick,k,next,reservoirs,working.game);")
    before('working = boundary;',"logSession('boundary',r.previewId,k,boundary);")
    before('await driver.close();',"logSession('close',r.previewId,drivers.length);")
    before('errors.push(error);',"logSession('close-error',r.previewId,drivers.length,error);")
    before('r.draft = working;',"logSession('advanced',r.previewId,working);")
    before('r.pending = false;',"logSession('settled',r.previewId,r.status,r.completed,live);")
    before('if (r.status === \'committed\') throw Error(\'Committed branch cannot be discarded.\');',"logSession('discard',r.previewId,r.status);")
    before('const r = records.get(branch);',"logSession('commit-request',live);")
    before('fields(saved, [',"logSession('restore-request',live);")
    before('live = next;', "logSession('publish',next);",2 if path=='prior' else 1)
    p.write_text(source)
