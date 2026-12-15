import json,sys
from pathlib import Path
from collections import Counter
out=Path('traces')
def load(prefix,key):
    return json.loads((out/f'{prefix}.{key}').read_text())
files=list(out.glob('1.*.json'))
assert len(files)==11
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
            assert e['test'].startswith(('no-op and game-only','preview and committed reports','one budget covers','the last packed run')), e
            counts['added-'+e['kind']]+=1

    assert i==len(orig)
    for group in (orig,extra):
        print(key,Counter(e['kind'] for e in group), Counter(e['name'] for e in group if e['kind']=='observation'))
    counts.update(e['kind'] for e in orig)
print('Each pass',counts)
assert counts['case']>100 and counts['assertion']>800 and counts['observation']>60
assert counts['added-case']==1 and counts['added-assertion']==20
