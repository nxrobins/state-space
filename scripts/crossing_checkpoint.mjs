/** Retain complete supervised crossing histories and compare their freeze on the pinned V8. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serialize } from 'node:v8';
import { gzipSync } from 'node:zlib';
import { guardNode } from './verification_guard.mjs';
import { bundleEngine, hash, loadCatalogue } from './liquid_contact_engine.mjs';
import { ticks } from './moving_crossing_scene.mjs';

export function savePacket(folder, id, history) {
  const packet = gzipSync(serialize(history));
  writeFileSync(resolve(folder, id + '.ticks.v8.gz'), packet);
  return hash(packet);
}

export function crossingBaseline(name) {
  return JSON.parse(readFileSync('engine/test-support/fixtures/' + name + '-v2.json', 'utf8'));
}

export async function crossingEngine(folder, target) {
  const catalogue = await loadCatalogue(folder);
  const bundle = await bundleEngine(process.cwd(), folder, target, catalogue);
  const api = await import(pathToFileURL(bundle.path).href);
  const profiles = await api.createMultiphysicsProfiles3D();
  return { api, profiles, digest: catalogue.digestFrozen3D, engineSHA256: bundle.sourceSha256 };
}

// Each driver retains its report schema and decides when partial results are worth saving.
export async function runCrossing(name, createSummary, measure, { saveStart = false } = {}) {
  await guardNode('cpu', 600);
  const folder = resolve('dist/verification', name, randomUUID());
  mkdirSync(folder, { recursive: true });
  const summary = createSummary({
    schema: name + '-1',
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    runtime: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
    },
  });
  const save = () =>
    writeFileSync(resolve(folder, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  if (saveStart) save();
  try {
    const freeze = JSON.parse(
      readFileSync('engine/experimental/multiphysics/liquid-contact-freeze.json', 'utf8'),
    );
    assert.equal(process.versions.v8, freeze.runtime.v8);
    assert.equal((summary.runtime ?? summary).v8, freeze.runtime.v8);
    await measure({ folder, summary, save });
    summary.status = 'complete';
  } catch (e) {
    summary.status = 'failed';
    summary.error = String(e);
    throw e;
  } finally {
    save();
  }
}

export async function runCrossingCheckpoint(name, createScene, exercise) {
  return runCrossing(
    name,
    ({ schema, revision, runtime }) => ({
      schema,
      status: 'started',
      revision,
      ...runtime,
      ticks,
      cases: {},
    }),
    async ({ folder, summary }) => {
      const { api, profiles, digest, engineSHA256 } = await crossingEngine(folder, 'public');
      const initial = createScene(api, profiles);
      assert.equal(initial.rules, 'multiphysics-world-2');
      summary.rules = initial.rules;
      summary.initialSHA256 = digest(initial);
      summary.engineSHA256 = engineSHA256;
      exercise(api, profiles, initial, digest, folder, summary);
      const baseline = crossingBaseline(name);
      const cases = Object.fromEntries(
        Object.entries(summary.cases).map(([action, c]) => [
          action,
          { historySHA256: c.historySHA256, finalSHA256: c.finalSHA256 },
        ]),
      );
      assert.deepEqual(
        { rules: summary.rules, v8: summary.v8, initialSHA256: summary.initialSHA256, cases },
        baseline.expected,
        name + ' starting state, trajectory or outcome changed',
      );
      console.log('Replayed', name, Object.keys(summary.cases));
    },
  );
}
