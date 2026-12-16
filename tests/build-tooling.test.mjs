import { frozenDifference } from '../scripts/liquid_contact_engine.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import ts from '@typescript/typescript6';
import { sources as volumeSources } from '../scripts/volume_evidence.mjs';
import { sources as volumeM2Sources } from '../scripts/volume_m2_evidence.mjs';
import { sources as volumeM3Sources } from '../scripts/volume_m3_evidence.mjs';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  copyFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import {
  SDK_ENTRIES,
  SDK_ROOT,
  SHARED_ENTRIES,
  sdkConfig,
  sdkEntries,
} from '../engine/sdk-build.mjs';
import { lintProject, lintSource } from '../engine/lint_ts.mjs';
import { STREAMING_REPORTER, VITEST, selectChecks } from '../scripts/verify_checks.mjs';
import { CHECKOUT, pythonInterpreter } from '../engine/test-support/python-interpreter.mjs';
import { DEMOS, assemble, collect, references } from '../scripts/build_site.mjs';
import { assertRuntimeNotBlocked } from '../scripts/verification_guard.mjs';

test('SDK entries preserve existing build targets and reject unknown entries', () => {
  for (const entry of SDK_ENTRIES) {
    const legacyTarget = [
      '.',
      './experimental/3d',
      './experimental/3d/gpu',
      './experimental/3d/world',
      './experimental/3d/world/gpu',
    ].includes(entry.key);
    assert.equal(sdkConfig(entry.key).build.target, legacyTarget ? 'es2022' : undefined);
  }
  assert.throws(() => sdkConfig('missing'), /Unknown/);
});

test('shared entries build second, stay external to every other bundle and import as siblings', () => {
  const [shared] = SHARED_ENTRIES;
  assert.equal(shared.key, './experimental/3d/rock-textures');
  assert.equal(SDK_ENTRIES[1].key, shared.key);
  const importer = join(SDK_ROOT, 'engine/experimental/cavern-appearance.ts');
  const { external, output } = sdkConfig('./experimental/3d/world/gpu').build.rollupOptions;
  assert.equal(external('./rock-textures.js', importer, false), false);
  assert.equal(external(shared.resolved, importer, true), true);
  assert.equal(external(shared.resolved.replaceAll('/', '\\'), importer, true), true);
  assert.equal(
    external(join(SDK_ROOT, 'engine/experimental/cavern-haze.ts'), importer, true),
    false,
  );
  assert.equal(output.paths(shared.resolved), './state-space-rock-textures.js');
  assert.equal(output.paths('/elsewhere/module.ts'), '/elsewhere/module.ts');
  const own = sdkConfig(shared.key).build.rollupOptions;
  assert.equal(own.external(shared.resolved, importer, true), false);
});

test('SDK metadata rejects missing roots, collisions and paths outside the package', () => {
  const root = { types: './dist/sdk/types/index.d.ts', import: './dist/sdk/state-space.js' };
  const added = { types: './dist/sdk/types/new/module.d.ts', import: './dist/sdk/new-module.js' };
  assert.throws(() => sdkEntries({}), /root SDK/);
  assert.throws(() => sdkEntries({ '.': root, './duplicate': root }), /Duplicate/);
  assert.throws(
    () => sdkEntries({ '.': root, './duplicate': { ...added, import: root.import } }),
    /Duplicate/,
  );
  assert.throws(
    () =>
      sdkEntries({ '.': root, './bad': { ...added, types: './dist/sdk/types/../outside.d.ts' } }),
    /Invalid/,
  );
  assert.throws(() => sdkEntries({ '.': { ...root, import: './outside.js' } }), /Invalid/);
});

test('build CLI publishes new exports and declarations, ignores unrelated roots, and fails on type errors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'state-space sdk-'));
  try {
    for (const dir of ['engine/new', 'scripts']) mkdirSync(join(root, dir), { recursive: true });
    for (const path of [
      'engine/sdk-build.mjs',
      'engine/tsconfig.json',
      'engine/tsconfig.sdk.json',
      'scripts/build_sdk.mjs',
    ])
      copyFileSync(new URL('../' + path, import.meta.url), join(root, path));
    symlinkSync(
      fileURLToPath(new URL('../node_modules', import.meta.url)),
      join(root, 'node_modules'),
      // Junctions exercise directory links without Windows symlink privileges.
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    assert.ok(lstatSync(join(root, 'node_modules')).isSymbolicLink());
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        type: 'module',
        exports: {
          './new': {
            types: './dist/sdk/types/new/module.d.ts',
            import: './dist/sdk/new-module.js',
          },
          '.': { types: './dist/sdk/types/index.d.ts', import: './dist/sdk/state-space.js' },
        },
      }),
    );
    writeFileSync(join(root, 'engine/index.ts'), 'export const first = 1;');
    writeFileSync(join(root, 'engine/new/module.ts'), 'export const added = 2;');
    writeFileSync(join(root, 'engine/unrelated.ts'), 'const invalid: string = 3;');
    const emit = (typesOnly = false) =>
      spawnSync(
        process.execPath,
        [join(root, 'scripts/build_sdk.mjs'), ...(typesOnly ? ['--types-only'] : [])],
        { cwd: tmpdir(), encoding: 'utf8' },
      );
    const result = emit();
    assert.equal(result.status, 0, result.stderr);
    assert.equal((await import(pathToFileURL(join(root, 'dist/sdk/new-module.js')))).added, 2);
    assert.equal((await import(pathToFileURL(join(root, 'dist/sdk/state-space.js')))).first, 1);
    assert.equal(
      readFileSync(join(root, 'dist/sdk/types/new/module.d.ts'), 'utf8').trim(),
      'export declare const added = 2;',
    );
    const bundle = readFileSync(join(root, 'dist/sdk/new-module.js'), 'utf8');
    writeFileSync(join(root, 'engine/new/module.ts'), 'export const added: string = 2;');
    const failed = emit(true);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /TS2322/);
    assert.equal(
      readFileSync(join(root, 'dist/sdk/types/new/module.d.ts'), 'utf8').trim(),
      'export declare const added = 2;',
    );
    writeFileSync(join(root, 'engine/new/module.ts'), 'export const added = 3;');
    const typesOnly = emit(true);
    assert.equal(typesOnly.status, 0, typesOnly.stderr);
    assert.equal(
      readFileSync(join(root, 'dist/sdk/types/new/module.d.ts'), 'utf8').trim(),
      'export declare const added = 3;',
    );
    assert.equal(readFileSync(join(root, 'dist/sdk/new-module.js'), 'utf8'), bundle);
    rmSync(join(root, 'engine/new/module.ts'));
    const missing = emit(true);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /TS6053/);
    writeFileSync(join(root, 'engine/tsconfig.sdk.json'), '{');
    const invalidConfig = emit(true);
    assert.notEqual(invalidConfig.status, 0);
    assert.match(invalidConfig.stderr, /TS1005/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('new nested TS and JS files enter lint automatically; generated trees and links do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'state-space-lint-'));
  try {
    for (const path of [
      'engine/deep',
      'examples/new-demo',
      'engine/dist',
      'examples/node_modules',
      'engine/.cache',
    ])
      mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, 'engine/deep/new.ts'), 'input[0] = 7;');
    writeFileSync(join(root, 'examples/new-demo/new.js'), "import './missing-extension';");
    for (const path of ['engine/dist', 'examples/node_modules', 'engine/.cache'])
      writeFileSync(join(root, path, 'ignored.ts'), 'input[0] = 7;');
    symlinkSync(
      join(root, 'engine'),
      join(root, 'engine', 'loop'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    assert.ok(lstatSync(join(root, 'engine', 'loop')).isSymbolicLink());
    const result = lintProject(root);
    assert.equal(result.files.length, 2);
    assert.equal(result.errors.length, 2);
    assert.ok(result.errors.some((error) => error.includes('SS009')));
    assert.ok(result.errors.some((error) => error.includes('SS021')));
    writeFileSync(join(root, 'engine/deep/new.ts'), 'const output = input[0];');
    writeFileSync(join(root, 'examples/new-demo/new.js'), "import './valid.js';");
    assert.deepEqual(lintProject(root).errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lint distinguishes browser module URLs and tooling tests from application SDK imports', () => {
  assert.deepEqual(lintSource("import './view.js?revision=1#render';", 'examples/app.js'), []);
  assert.ok(
    lintSource("import '../../engine/internal.js';", 'examples/lab/app.js').some((error) =>
      error.startsWith('SS046'),
    ),
  );
  assert.deepEqual(
    lintSource("import '../../engine/lint_ts.mjs';", 'examples/lab/lab.test.mjs'),
    [],
  );
});

// Example pages show data from files a visitor loads, such as parcel ids in a saved world.
test('example lint rejects HTML string sinks and accepts node construction', () => {
  for (const source of [
    "select.innerHTML = ids.map((id) => `<option>${id}</option>`).join('');",
    "panel.innerHTML += '<p>' + label + '</p>';",
    'panel.outerHTML = markup;',
    "list.insertAdjacentHTML('beforeend', markup);",
  ])
    assert.ok(
      lintSource(source, 'examples/app/page.ts').some((error) => error.startsWith('SS050')),
      source,
    );
  assert.deepEqual(
    lintSource(
      'select.replaceChildren(...ids.map((id) => new Option(id, id)));',
      'examples/app/page.ts',
    ),
    [],
  );
  assert.deepEqual(lintSource('const markup = panel.innerHTML;', 'examples/app/page.ts'), []);
  // Engine modules render nothing from imported files, so the rule is scoped to examples.
  assert.deepEqual(lintSource("host.innerHTML = '';", 'engine/view.ts'), []);
});

test('structural lint rejects syntax its compatibility parser cannot understand', () => {
  assert.ok(lintSource('export const =').some((issue) => issue.startsWith('SS049')));
  assert.deepEqual(lintSource('export const valid = 1;'), []);
});

// Source-hash reports are retained evidence: nested implementation inputs must remain bound.
test('volume evidence hashes use portable paths and include moved modules', () => {
  for (const capture of [volumeSources, volumeM2Sources, volumeM3Sources]) {
    const report = capture();
    assert.ok(Object.keys(report).every((path) => !path.includes('\\')));
    for (const source of [
      'engine/experimental/reactive/reactive-session.ts',
      'engine/experimental/tactical/tactical-session-core.ts',
      'engine/experimental/terrain/terrain-motion.ts',
      'engine/experimental/volume/chunk-operations.ts',
      'engine/experimental/gameplay/geometry-queries.ts',
      'engine/experimental/gameplay/change-scan.ts',
      'engine/experimental/gameplay/observation-target.ts',
      'engine/experimental/worker-message.ts',
      'scripts/verify_volume_replay.py',
    ]) {
      const expected = createHash('sha256')
        .update(readFileSync(new URL('../' + source, import.meta.url)))
        .digest('hex');
      assert.equal(report[source], expected, source);
    }
  }
});

test('CPU verification includes every portable collision tooling suite exactly once', () => {
  const suites = readdirSync(new URL('./', import.meta.url))
    .filter((name) => /^collision.*\.test\.mjs$/.test(name))
    .map((name) => 'tests/' + name)
    .sort();
  const { checks, kind } = selectChecks('unit');
  assert.equal(kind, 'cpu');
  const selected = checks.flat().filter((arg) => /^tests\/collision.*\.test\.mjs$/.test(arg));
  assert.deepEqual(selected.sort(), suites);
});

// The unit suite's limit is sized for a host where the supervisor caps the job's CPU.
// Changing it must not move the smoke limit or the GPU and legacy demo limits.
test('only the unit suite has the long supervisor limit', () => {
  const native = ['node', 'verify_checks.mjs', '--suite', 'native', '--file', 'engine/sdk.test.ts'];
  const demos = selectChecks('demos', [], { STATE_SPACE_RUN_LEGACY_DEMOS: 'isolated-host' });
  assert.equal(selectChecks('smoke').timeout, 30);
  assert.equal(selectChecks('unit').timeout, 240);
  assert.equal(selectChecks('native', native).timeout, 120);
  assert.equal(demos.timeout, 120);
});

test('supervised vitest checks select a reporter that streams one mark per completed test', () => {
  for (const suite of ['smoke', 'unit']) {
    const vitest = selectChecks(suite).checks.filter((args) => args[0] === VITEST);
    assert.ok(vitest.length > 0, suite);
    for (const args of vitest)
      assert.ok(args.includes(STREAMING_REPORTER), `${suite}: node ${args.join(' ')}`);
  }
  const native = selectChecks('native', [
    'node',
    'verify_checks.mjs',
    '--suite',
    'native',
    '--file',
    'engine/sdk.test.ts',
  ]);
  assert.equal(native.kind, 'gpu');
  assert.ok(native.checks[0].includes(STREAMING_REPORTER));
  assert.throws(
    () =>
      selectChecks('native', [
        'node',
        'verify_checks.mjs',
        '--suite',
        'native',
        '--file',
        'engine/nope.test.ts',
      ]),
    /Choose one native fixture/,
  );
  assert.throws(() => selectChecks('demos', [], {}), /quarantined/);
  assert.throws(() => selectChecks('bogus'), /Unknown verification suite/);
  // The supervisor stops a child that is silent for 40 s and reads it through a pipe.
  // The selected reporter must emit a progress mark per test before the summary; the
  // default reporter is the executed negative control and prints none to a pipe.
  const run = (reporter) =>
    spawnSync(
      process.execPath,
      [
        VITEST,
        'run',
        ...(reporter ? [reporter] : []),
        'engine/validation.test.ts',
        '--config',
        'engine/vitest.bounded.config.ts',
      ],
      { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 120_000 },
    );
  const marks = (output) => (output.match(/\u00b7/g) ?? []).length;
  const streamed = run(STREAMING_REPORTER);
  assert.equal(streamed.status, 0, streamed.stderr);
  assert.ok(marks(streamed.stdout) >= 1, streamed.stdout);
  assert.ok(
    streamed.stdout.indexOf('\u00b7') < streamed.stdout.indexOf('Test Files'),
    streamed.stdout,
  );
  const control = run(null);
  assert.equal(control.status, 0, control.stderr);
  assert.equal(marks(control.stdout), 0, control.stdout);
});

test('Python-backed checks resolve one interpreter: override, supervisor, checkout venv, then bare names', () => {
  const root = mkdtempSync(join(tmpdir(), 'state-space-python-'));
  try {
    const never = () => false;
    assert.equal(CHECKOUT, fileURLToPath(new URL('../', import.meta.url)));
    assert.equal(
      pythonInterpreter(
        { PYTHON: '/opt/py', STATE_SPACE_PYTHON: '/venv/py' },
        'darwin',
        root,
        never,
      ),
      '/opt/py',
    );
    assert.equal(
      pythonInterpreter({ STATE_SPACE_PYTHON: '/venv/py' }, 'linux', root, never),
      '/venv/py',
    );
    assert.equal(pythonInterpreter({}, 'darwin', root, never), 'python');
    assert.equal(
      pythonInterpreter({}, 'darwin', root, (name) => name === 'python3'),
      'python3',
    );
    assert.equal(
      pythonInterpreter({}, 'win32', root, (name) => name === 'python'),
      'python',
    );
    mkdirSync(join(root, '.venv/bin'), { recursive: true });
    writeFileSync(join(root, '.venv/bin/python'), '');
    assert.equal(pythonInterpreter({}, 'darwin', root, never), join(root, '.venv/bin/python'));
    assert.equal(pythonInterpreter({}, 'win32', root, never), 'python');
    mkdirSync(join(root, '.venv/Scripts'), { recursive: true });
    writeFileSync(join(root, '.venv/Scripts/python.exe'), '');
    assert.equal(
      pythonInterpreter({}, 'win32', root, never),
      join(root, '.venv/Scripts/python.exe'),
    );
    assert.equal(pythonInterpreter({ PYTHON: 'py' }, 'win32', root, never), 'py');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('site references cover pages, styles and modules and skip external targets', () => {
  const html =
    '<link rel="stylesheet" href="style.css"><a href="https://example.test/">x</a>' +
    '<a href="#top">t</a><link rel="icon" href="data:,">' +
    '<script type="module" src=\'./app.js?v=1\'></script>';
  assert.deepEqual(
    references('demo/index.html', html).map((reference) => reference.specifier),
    ['style.css', './app.js?v=1'],
  );
  const css = '@import "base.css"; a { background: url(img/a.png) } b { background: url("b.png") }';
  assert.deepEqual(
    references('demo/style.css', css)
      .map((reference) => reference.specifier)
      .sort(),
    ['b.png', 'base.css', 'img/a.png'],
  );
  const source = [
    "import value from './x.js';",
    'export * from "../y.js";',
    "const worker = new Worker(new URL('./worker.js', import.meta.url));",
    "const lazy = () => import('./lazy.js');",
    "fetch('../verification/safety-hold.json');",
    "const fs = () => import('node:fs');",
    "new URL('./other.js', location.href);",
    'const dynamic = (name) => import(name);',
  ].join('\n');
  assert.deepEqual(references('demo/app.js', source), [
    { specifier: './x.js', module: true },
    { specifier: '../y.js', module: true },
    { specifier: './worker.js', module: false },
    { specifier: './lazy.js', module: true },
  ]);
});

test('site assembly publishes only referenced, allowed files and reports every broken reference', () => {
  const root = mkdtempSync(join(tmpdir(), 'state-space-site-'));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const demos = [
    { entry: 'examples/demo/index.html' },
    { entry: 'dist/reactive-chamber/index.html', whole: 'dist/reactive-chamber' },
  ];
  try {
    write(
      'site/index.html',
      '<link rel="stylesheet" href="site.css"><a href="examples/demo/">Demo</a>' +
        '<a href="dist/reactive-chamber/?scene=1">Chamber</a>',
    );
    write('site/site.css', 'body {}');
    write('site/dist/verification/safety-hold.json', '{"blockRecovery":false}');
    write(
      'examples/demo/index.html',
      '<a href="../../">Home</a><a href="./README.md">Guide</a>' +
        '<script type="module" src="app.js"></script>',
    );
    write(
      'examples/demo/app.js',
      "import '../../web/pump.js'; import '../../dist/sdk/state-space.js';" +
        " new Worker(new URL('./worker.js', import.meta.url));",
    );
    write('examples/demo/worker.js', '');
    write('examples/demo/README.md', '# Demo');
    write('examples/demo/unused.test.mjs', '');
    write('web/pump.js', '');
    write('dist/sdk/state-space.js', "import './chunk.js';");
    write('dist/sdk/chunk.js', '');
    write('dist/reactive-chamber/index.html', '<script type="module" src="./app.js"></script>');
    write('dist/reactive-chamber/app.js', "fetch('../verification/safety-hold.json');");
    write('dist/reactive-chamber/worker.js', '');
    write('dist/reactive-chamber/bundle-inputs.json', '{}');
    write('dist/verification/safety-hold.json', '{"blockRecovery":true}');
    write('engine/private.js', '');
    assert.deepEqual([...collect(root, demos).keys()].sort(), [
      'dist/reactive-chamber/app.js',
      'dist/reactive-chamber/index.html',
      'dist/reactive-chamber/worker.js',
      'dist/sdk/chunk.js',
      'dist/sdk/state-space.js',
      'dist/verification/safety-hold.json',
      'examples/demo/README.md',
      'examples/demo/app.js',
      'examples/demo/index.html',
      'examples/demo/worker.js',
      'index.html',
      'site.css',
      'web/pump.js',
    ]);
    const output = join(root, 'out');
    assert.equal(assemble(root, output, demos).files, 13);
    assert(existsSync(join(output, 'index.html')));
    assert(existsSync(join(output, 'examples/demo/worker.js')));
    // The site's own hold status is published; the checkout's hold never is.
    assert.equal(
      readFileSync(join(output, 'dist/verification/safety-hold.json'), 'utf8'),
      '{"blockRecovery":false}',
    );
    assert(!existsSync(join(output, 'examples/demo/unused.test.mjs')));
    assert.throws(() => assemble(root, output, demos), /not empty/);

    write('site/index.html', '<a href="examples/demo/">Demo</a>');
    write(
      'examples/demo/app.js',
      "import '/web/pump.js'; import 'state-space-engine'; import '../../engine/private.js';" +
        " import './missing.js'; import '../../../outside.js';" +
        " new URL('../../dist/verification/receipt.json', import.meta.url);",
    );
    assert.throws(
      () => collect(root, demos),
      (error) => {
        for (const expected of [
          /\/web\/pump\.js \(in examples\/demo\/app\.js\) is root-absolute/,
          /state-space-engine \(in examples\/demo\/app\.js\) is a bare module specifier/,
          /engine\/private\.js \(referenced by examples\/demo\/app\.js\) is outside the published trees/,
          /examples\/demo\/missing\.js \(referenced by examples\/demo\/app\.js\) does not exist/,
          /outside\.js \(in examples\/demo\/app\.js\) leaves the site root/,
          /dist\/verification\/receipt\.json \(referenced by examples\/demo\/app\.js\) is outside the published trees/,
          /dist\/reactive-chamber\/index\.html is not linked from the landing page/,
        ])
          assert.match(error.message, expected);
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The page is on the hosted site and one click from the showcase.
test('the full-frame benchmark waits for a visitor and the harness asks for autostart', () => {
  const page = readFileSync(new URL('../web/benchmark.html', import.meta.url), 'utf8'),
    script = page.slice(page.indexOf('<script type="module">'), page.indexOf('</script>'));
  assert.match(page, /<button id="start" type="button">/);
  // One start is behind the query parameter and the other is a click; nothing else calls run.
  assert.ok(script.includes("if (new URLSearchParams(location.search).has('autostart')) run();"));
  assert.ok(script.includes("else start.addEventListener('click', run, { once: true });"));
  assert.equal(script.split('run()').length - 1, 2);
  assert.equal(script.split('benchmarkFrames(').length - 1, 1);
  assert.ok(
    readFileSync(new URL('../scripts/benchmark_frames.py', import.meta.url), 'utf8').includes(
      "benchmark.html?autostart'",
    ),
  );
});

test('the landing page links every published demo', () => {
  const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  for (const { entry } of DEMOS)
    assert(html.includes(`href="${entry.replace(/index\.html$/, '')}"`), entry);
});

test('the hosted site serves a released hold status of its own', () => {
  const hold = new URL('../site/dist/verification/safety-hold.json', import.meta.url);
  assert.equal(JSON.parse(readFileSync(hold, 'utf8')).blockRecovery, false);
  // The bundled demos apply the same rule as the shared check before they start.
  assert.doesNotThrow(() => assertRuntimeNotBlocked(hold));
});

test('frozen comparison rejects an intermediate digest change despite equal outcomes and step counts', () => {
  const expected = { outcome: 'completed', steps: ['first', 'middle', 'last'], facts: {} };
  assert.equal(frozenDifference(expected, structuredClone(expected), JSON.stringify), null);
  const changed = structuredClone(expected);
  changed.steps[1] = 'different';
  assert.match(frozenDifference(expected, changed, JSON.stringify), /step 2/);
});

test('complete SDK re-exports preserve the public types and runtime names', async () => {
  // Frozen from the explicit lists at ac0fd52. Review both lists before accepting an API change.
  const expected = {
    'tactical-session': 'cb1cdde365f917e7ba99ceb1951ad4ee11e605d6632931f274f0e05af61cefa0',
    'reactive-materials': 'b91c738c372282e5bb37aa6bebc799d9d252152a1da384bbe4e9ab01e463e7f0',
    multiphysics: '51bc9beda619e153be73273b2b57c1b9f1e5e8fd4b158d30be47045d593f9567',
    // Volume and chunked-world inventories from the explicit exports at 0725dbe.
    gpu: 'ef7b50b52e9f49d4c6475c57c28b877f0e35ec3aebb38729d61702ff8ec9925c',
    world: 'bc6a958e321ad41a5f694c8e2aecbb063d94dbb5f3366bc23884479b47176f0b',
    'world/gpu': '20ade02a0c9d815e6f7a257c9655975c2620cdca2f0efad4e922d01cf0617816',
    'active-world': 'c0f445c6868af16f5a5c49361bf6ba92bfd8e5d0ae7f544f31b5b99374d6b872',
    'active-world/gpu': 'd1ec5e21ffa588c148d7a717eec0189c959bd24475c8a3b088c754d909d8a0dd',
  };
  const paths = JSON.parse(readFileSync(join(SDK_ROOT, 'package.json'), 'utf8')).exports;
  const entries = Object.keys(expected).map((name) => paths[`./experimental/3d/${name}`]);
  const program = ts.createProgram(
    entries.map((entry) => join(SDK_ROOT, entry.types)),
    {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2022,
      skipLibCheck: true,
    },
  );
  const checker = program.getTypeChecker();
  for (const [name, digest] of Object.entries(expected)) {
    const entry = paths[`./experimental/3d/${name}`];
    const file = program.getSourceFile(join(SDK_ROOT, entry.types));
    const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(file));
    const names = (kind) =>
      symbols
        .filter((symbol) => {
          const target =
            symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
          return target.flags & kind;
        })
        .map((symbol) => symbol.name)
        .sort();
    const types = names(ts.SymbolFlags.Type);
    const values = names(ts.SymbolFlags.Value);
    const runtime = await import(pathToFileURL(join(SDK_ROOT, entry.import)).href);
    assert.deepEqual(Object.keys(runtime).sort(), values, name);
    const inventory = JSON.stringify([types, values]);
    const actual = createHash('sha256').update(inventory).digest('hex');
    assert.equal(actual, digest, `${name} public [types, values] changed\n${inventory}`);
    console.log('State Space comparison', `sdk-${name}`, actual);
  }
});
