from pathlib import Path
import shutil
root=Path('engine/experimental/multiphysics')
shutil.copyfile(Path('../A')/root/'rigid.ts',root/'rigid-main.ts')
old=(root/'rigid.test.ts').read_text()
start=old.index('  const job = createRigidStep3D(parcels, bonds, anchors, options);')
end=old.index('  return next.value;',start)+len('  return next.value;')
text=old[:start]+'  return paired(parcels, options, bonds, anchors);'+old[end:]
text+='\n'+Path('../diagnostic/.github/control-driver.ts').read_text()
template=(root/'rigid-contact-cache.test.ts').read_text()
code=(root/'rigid-contact-cache.ts').read_text()
assert template.endswith('});\n')
text+='\nimport { cacheRigidContactGeometry as genuine } from "./rigid-contact-cache.js";\n'
text+='function checkCache(cacheRigidContactGeometry) {'+template.split('() => {',1)[1][:-4]+'}\n'
text+="test('sensitivity to ten specific faults', () => {checkCache(genuine);});\n"
# Exercise the very same cache test with each targeted mutant.
mutations=[(x,'      last.'+x+' === '+obj+'.'+prop+' &&','') for prop in ['center','orientation','halfExtents'] for obj in ['a','b'] for x in [dict(center='center',orientation='rotation',halfExtents='extents')[prop]+obj.upper()]]
mutations += [('pair identity','last.pair === pair &&',''),('positive tolerance','last.tolerance === tolerance &&',''),('null reuse','last &&','last && last.contact !== null &&'),('slot replacement','slots[slot] = {','if (!last || last.pair === pair) slots[slot] = {')]
for i,(fault,anchor,patch) in enumerate(mutations):
    if fault=='extentsB':
        anchor='last.extentsA === a.halfExtents &&\\n      last.extentsB === b.halfExtents'.replace('\\n','\n')
        patch='last.extentsA === a.halfExtents'
    assert code.count(anchor)==1,(fault,anchor)
    (root/f'mutant-{i}.ts').write_text(code.replace(anchor,patch))
    text+=f'import {{ cacheRigidContactGeometry as mutant{i} }} from "./mutant-{i}.js";\n'
    text+=f'''test('cache fault {fault}',()=>{{
      let caught;
      try{{checkCache(mutant{i});}}catch(e){{caught=e;}}
      expect(caught?.name).toBe('AssertionError');
      killed.push({{fault:'{fault}', message:caught.message.slice(0,220)}});
    }});\n'''
(root/'paired-rigid.test.ts').write_text(text)
