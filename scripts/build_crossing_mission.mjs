// Compile the crossing mission page against the public SDK; never starts a worker, simulation or GPU.
import { build } from 'esbuild';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'examples/crossing-mission');

/** Bundle the page and its Worker into `outdir`, beside the page's markup and styles. */
export async function buildCrossingMission(outdir = join(root, 'dist/crossing-mission')) {
  await mkdir(outdir, { recursive: true });
  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      app: join(source, 'browser-entry.mjs'),
      worker: join(source, 'worker-entry.mjs'),
    },
    outdir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    metafile: true,
    // The mission shares its turn scripts with the Node client; they import Node's assert.
    alias: { 'node:assert/strict': join(source, 'browser-assert.mjs') },
  });
  for (const file of ['index.html', 'style.css'])
    await copyFile(join(source, file), join(outdir, file));
  await writeFile(
    join(outdir, 'bundle-inputs.json'),
    JSON.stringify(result.metafile, null, 2) + '\n',
  );
  return result.metafile;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(resolve(process.argv[1]))) {
  await buildCrossingMission();
  console.log('Built crossing mission in dist/crossing-mission');
}
