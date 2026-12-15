from pathlib import Path
import subprocess,sys
def original(v,f):
    return subprocess.check_output(['git','show','HEAD:'+f],cwd=v).decode()

tests = ["engine/experimental/gameplay/change-reports.test.ts","engine/experimental/reactive/reactive-worker-observations.test.ts","engine/experimental/gameplay/gameplay-geometry.test.ts","engine/experimental/gameplay/action-journal.test.ts","engine/experimental/gameplay/path-journal.test.ts","engine/experimental/gameplay/translation-paths.test.ts","engine/experimental/motion-trace.test.ts","engine/experimental/tactical/tactical-renderer.test.ts","engine/experimental/tactical/tactical-worker-changes.test.ts","engine/experimental/tactical/tactical-worker-journal.test.ts","engine/experimental/gameplay/motion-paths.test.ts"]
observer = Path(__file__).with_name('observations.ts').read_text()
for path in ('prior','revised'):
    root=Path(path)
    for file in tests:
        p=root/file
        lines=original(sys.argv[1],file).splitlines()
        source='\n'.join(row.replace('expect(',f"globalThis.__observer('{file}',{i}, ") for i,row in enumerate(lines,1))
        if file.endswith('.test.ts'):
            source+='\n'+observer.replace('SUITE_FILE',p.name[:-8])
        p.write_text(source+'\n')


    for core in ['engine/experimental/gameplay/change-reports.ts','engine/experimental/reactive/reactive-changes.ts']:
        code=original(path,core)
        if 'gameplay/' in core:
            anchor='return {\n    rulesVersion: CHANGE_REPORT_RULES_VERSION_3D,'
            assert code.count(anchor)==1 and code.endswith('  };\n}\n')
            code=code.replace(anchor,'const report: GameplayChangeReport3D = {\n    rulesVersion: CHANGE_REPORT_RULES_VERSION_3D,')
            code=code[:-2]+"  globalThis.__observation?.('tactical',report);\n  return report;\n}\n"
        else:
            for old,new in [('return report;', "globalThis.__observation?.('reactive',report);"),
                            ('supportJob?.cancel();',"globalThis.__observation?.('cancel',progress);"),
                            ("if (progress.phase === 'scan') {","globalThis.__observation?.('step',[progress,work]);")]:
                assert code.count(old)==1
                code=code.replace(old,new+'\n'+old)
        (root/core).write_text(code)
