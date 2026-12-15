import json,sys
from pathlib import Path
from collections import Counter
out=Path('traces')
def load(prefix,key):
    return json.loads((out/f'{prefix}.{key}').read_text())
files=list(out.glob('1.*.json'))
assert len(files)==3
counts=Counter()
for f in files:
    key=f.name[2:]
    orig=load(1,key)
    extra=load(5,key)
    for n in range(1,9):
        data=load(n,key)
        assert all(e['test'] for e in data)
        expected=orig if n<=4 else extra
        if data!=expected:
            print(key,n,len(data),len(expected))
            for a,b in zip(data,expected):
                if a!=b:
                    print(a,b)
                    break
            raise AssertionError('Revision mismatch')
    def identity(e):
        return {k:v for k,v in e.items() if k!='line'}
    i=0
    for e in extra:
        if i<len(orig) and identity(e)==identity(orig[i]):
            i+=1
        else:
            assert e['kind']=='assertion' and e['name']=='toThrow',e
            counts['added']+=1
            print(key,'extra rejection',e['test'],e['file'],e['line'])
    assert i==len(orig)
    for group in (orig,extra):
        print(key,Counter(e['kind'] for e in group), Counter(e['name'] for e in group if e['kind']=='transport'))
    counts.update(e['kind'] if e['kind']!='transport' or e['name']!='view' else 'view' for e in orig)
print('Each pass',counts)
assert counts['case']==86 and counts['assertion']==404 and counts['added']==3
assert counts['transport']==10202 and counts['view']>0
