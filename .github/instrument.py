import subprocess,sys
from pathlib import Path
probe=Path('probe/.github/observations.ts').read_text()
def original(v,path):
    return subprocess.check_output(['git','show','HEAD:'+path],cwd=v).decode()
for v in ('prior','revised'):
    for path,domain in ([
        ('engine/experimental/tactical/tactical-worker-queries.ts','id'),
        ('engine/experimental/reactive/reactive-worker-queries.ts','domain')
    ] if v=='prior' else [('engine/experimental/gameplay/geometry-queries.ts','domain')]):
        get='view = getView('+domain+');'
        src=original(v,path)
        assert src.count(get)==1
        (Path(v)/path).write_text(src.replace(get,"globalThis.__wireObservation?.('view',0,-1,"+domain+"); "+get))

    p=Path(v)/'engine/test-support/microtask-transport.ts'
    s=original(v,p.relative_to(v).as_posix())
    watch='globalThis.__wireObservation?.'
    for old,new in [
        ("events?.push(['open', id]);", "events?.push(['open', id]); "+watch+"('open',id,-1);"),
        ('const output = rewrite ? rewrite(message, side) : message;', """
        globalThis.__wireObservation?.('send',id,side,message);
        let output;
        try { output = rewrite ? rewrite(message, side) : message; }
        catch(e){ globalThis.__wireObservation?.('sendError',id,side,e); throw e; }
        globalThis.__wireObservation?.(output===null ? 'withheld':'outgoing',id,side,output??message);
        """),
        ('if (!closed[1 - side]) callbacks[1 - side](structuredClone(output));',
         "if (!closed[1 - side]) { "+watch+"('receive',id,1-side,output); callbacks[1 - side](structuredClone(output)); }"),
        ('callbacks[side] = receive;', watch+"('subscribe',id,side); callbacks[side] = receive;"),
        ('callbacks[side] = () => {};',watch+"('unsubscribe',id,side); callbacks[side] = () => {};"),
        ('closed[side] = true;', watch+"('close',id,side); closed[side] = true;"),
        ('=> callbacks[side](structuredClone(value)),',"=> { "+watch+"('manual',id,side,value); return callbacks[side](structuredClone(value)); },"),
        ("=> faults[side](Error('Disconnected')),","=> { "+watch+"('fault',id,side); return faults[side](Error('Disconnected')); },"),
    ]:
        assert s.count(old)==1,old
        s=s.replace(old,new)
    p.write_text(s)
    p=Path(v)/'engine/test-support/worker-bus.ts'
    s=original(v,p.relative_to(v).as_posix())
    for old,new in [
        ('const tasks: Task[] = [],',watch+"('open',0,-1); const tasks: Task[] = [],"),
        ('if (!closed[side]) receive[side](structuredClone(value));',
         "if (!closed[side]) { "+watch+"('receive',0,side,value); receive[side](structuredClone(value)); }"),
        ('const message = structuredClone(raw) as M;', 'const message = structuredClone(raw) as M; '+watch+"('send',0,side,message);"),
        ('if (mapped === null) return;',watch+"(mapped===null?'withheld':'outgoing',0,side,mapped??message); if (mapped === null) return;"),
        ('receive[side] = next;',watch+"('subscribe',0,side); receive[side] = next;"),
        ('removed[side] = true;',watch+"('unsubscribe',0,side); removed[side] = true;"),
        ('closed[side] = true;',watch+"('close',0,side); closed[side] = true;"),
        ('const task = tasks.shift();','const task = tasks.shift(); '+watch+"('poll',0,-1,task?.kind);"),
    ]:
        assert s.count(old)==1,old
        s=s.replace(old,new)
    p.write_text(s)
    for file in ["engine/experimental/tactical/tactical-worker-queries.test.ts","engine/experimental/tactical/tactical-worker-preview-queries.test.ts","engine/experimental/reactive/reactive-worker-observations.test.ts","engine/test-support/tactical-query-fixture.ts"]:
        p=Path(v)/file
        lines=original(sys.argv[1],file).splitlines()
        s='\n'.join(row.replace('expect(',f"globalThis.__observer('{file}',{i}, ") for i,row in enumerate(lines,1))
        if file.endswith('.test.ts'):
            s+='\n'+probe.replace('SUITE_FILE',p.name[:-8])
        p.write_text(s)
