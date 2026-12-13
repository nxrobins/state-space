import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from '@typescript/typescript6';

const entries = JSON.parse(readFileSync('package.json', 'utf8')).exports;
const program = ts.createProgram(Object.values(entries).map(e => resolve(e.types)), {
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ES2022, skipLibCheck: true,
});
const checker = program.getTypeChecker();
const inventory = {};
for (const [name, entry] of Object.entries(entries)) {
  const file = program.getSourceFile(resolve(entry.types));
  const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(file));
  const names = k => symbols.filter(s => {
    const sym = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
    return sym.flags & k;
  }).map(s => s.name).sort();
  const runtime = await import(pathToFileURL(resolve(entry.import)).href);
  inventory[name] = {
    types: names(ts.SymbolFlags.Type),
    values: names(ts.SymbolFlags.Value),
    runtime: Object.keys(runtime).sort().map(key => [key, typeof runtime[key]]),
  };
}
writeFileSync(process.argv[2], JSON.stringify(inventory, null, 2));
console.log('SDK inventories', Object.keys(inventory).length);
