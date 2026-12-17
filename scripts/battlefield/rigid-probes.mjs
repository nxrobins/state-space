// Private, untimed bundles only. An edited or ambiguous observation point must fail the build.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { BUNDLE, ENTRY, hash, SOURCES } from '../liquid_contact_engine.mjs';

export const rigid = SOURCES + '/rigid.ts';
const original = '6173bfbbd5c761b67a641a9fc287ead3860e9bc59ae7eafb28263ee196699848';
export const advanceOnly = 'b3bd5ba4bfa0bcfe55a1359cf72caad7eb12b6c7b0ad78689b54423b8c08a16a';

function instrument(source, fault, countCorners) {
  function edit(anchor, replacement) {
    const parts = source.split(anchor);
    assert.equal(parts.length, 2, 'Expected one probe site for ' + anchor);
    source = parts.join(replacement);
  }
  const before = (anchor, probe) => edit(anchor, probe + '\n' + anchor);
  const after = (anchor, probe) => edit(anchor, anchor + '\n' + probe);

  // Mutate computations, never the emitted record. Faults run only on the pinned original.
  if (fault === 'stale') {
    before('for (const x of xs)\n      for (const y of ys)', 'let cached;');
    edit(
      'particleB ? b.velocity : pointVelocity(b, y)',
      'particleB ? b.velocity : (cached ??= pointVelocity(b, y))',
    );
  } else if (fault === 'skip') {
    edit('Math.max(fixed, certifiedInterval(frameOmega))', 'fixed');
  } else if (fault === 'rollback') {
    edit('gravityLinearImpulse = savedGravityP;', '');
  } else assert.equal(fault, undefined);

  if (countCorners) {
    after('function corners(parcel: RigidParcel3D): Vec3[] {', "observe('built', parcel.id);");
    // Count calls where they execute, including the effects of lazy reuse.
    // Keep these counters out of both the differential trace and all timing runs.
    const start = source.indexOf('function boundedContactAdvance');
    const end = source.indexOf('const fixed = certifiedInterval(ZERO);', start);
    assert.ok(start >= 0 && end > start);
    const block = source.slice(start, end);
    edit(block, block.replaceAll('pointVelocity(', 'countedVelocity('));
    after(
      'function certifiedInterval(frameOmega: Vec3): number {',
      `
      let visits = 0, calls = 0;
      function countedVelocity(body, point) { calls++; return pointVelocity(body, point); }`,
    );
    before('const distance = dotVec3(subtractVec3(y, x), plane.normal) + allowance;', 'visits++;');
    before(
      '    return limit;\n  }\n  const fixed =',
      "observe('corners', particleA || particleB, frameOmega !== ZERO, visits, calls);",
    );
  }
  before('return { phase, work };', "observe('work', phase, work);");
  // Report an interval only when its calculation actually ran. A tied second
  // bound must still be distinguishable from skipping the rotating plane.
  before(
    '    return limit;\n  }\n  const fixed =',
    `
    observe(frameOmega === ZERO ? 'fixed' : 'rotating', pa.id, pb.id,
      duration, particleA, particleB, frameOmega, limit);`,
  );
  before('  if (!(limit > 0) || !Number.isFinite(limit))', "observe('bound', fixed, limit);");
  after(
    'if (time !== null && (hit === null || time < hit)) hit = time;',
    "observe('pair', pa.id, pb.id, time, hit);",
  );
  before('return hit;', "observe('impact', duration, persistent, hit);");
  before('restoreTrial();', "observe('reject', remaining, trial, duration, hit);");
  after(
    'restoreTrial();',
    `
    observe('rollback', structuredClone({
      motion: bodies.map(b => [b.members.map(p => p.id), b.velocity, b.angularMomentum]),
      external: [...external], heat: [...heat], boundaryLinearImpulse, boundaryAngularImpulse,
      gravityLinearImpulse, gravityAngularImpulse, supportConstraintEnergy,
      particleSupportEnergy, particleSupportLoss: [...particleSupportLoss], contactCount
    }));`,
  );
  before('drift(duration);', "observe('accept', remaining, duration, predictedContact, events);");
  return source + '\nlet observe; export function watch(fn) { observe = fn; }\n';
}

export function countCorners(events, digest) {
  const boxes = { fixed: 0, rotating: 0, visits: 0, calls: 0 };
  const particles = { ...boxes };
  // Derive first uses from the solver's pair IDs, independently of the cache.
  const seen = new Set();
  const built = [];
  let sets = 0;
  for (const [index, [kind, particle, rotating, visits, calls]] of events.entries()) {
    if (kind === 'built') {
      sets++;
      built.push(particle);
    }
    if (kind === 'impact') seen.clear();
    if (kind !== 'corners') continue;
    const row = particle ? particles : boxes;
    row[rotating ? 'rotating' : 'fixed']++;
    row.visits += visits;
    row.calls += calls;
    assert.equal(visits, particle ? 8 : 64);
    let expected;
    if (digest === original || digest === advanceOnly) {
      expected = particle ? 8 : digest === original ? 128 : rotating ? 0 : 16;
    } else {
      const [frame, a, b, , particleA, particleB] = events[index + 1];
      assert.equal(frame, rotating ? 'rotating' : 'fixed');
      assert.equal(particle, particleA || particleB);
      const fresh = [];
      for (const id of [particleA ? null : a, particleB ? null : b]) {
        if (id === null || seen.has(id)) continue;
        assert.ok(!rotating, 'First box use must be in the fixed frame');
        fresh.push(id);
        seen.add(id);
      }
      assert.deepEqual(built, fresh, 'Unexpected corner construction');
      expected = fresh.length * 8;
    }
    built.length = 0;
    assert.equal(calls, expected, 'Unexpected corner velocity evaluations');
  }
  assert.equal(built.length, 0, 'Unused corner construction');
  assert.equal(boxes.fixed + particles.fixed, events.filter((e) => e[0] === 'fixed').length);
  assert.equal(
    boxes.rotating + particles.rotating,
    events.filter((e) => e[0] === 'rotating').length,
  );
  return { boxes, particles, sets };
}

export async function probeEngine(root, folder, name, fault) {
  const outfile = resolve(folder, name + '.mjs');
  const file = resolve(root, rigid);
  const source = readFileSync(file, 'utf8');
  const digest = hash(source);
  if (name === 'reference' || fault) assert.equal(digest, original, 'Original rigid step changed');
  const contents = instrument(source.replaceAll('\r\n', '\n'), fault, name === 'corners');
  let loaded = 0;
  await build({
    ...BUNDLE,
    absWorkingDir: root,
    outfile,
    stdin: {
      contents: `export * from './${ENTRY}'; export { watch, createRigidStep3D } from './${rigid}';`,
      resolveDir: root,
    },
    plugins: [
      {
        name: 'observe-rigid-step',
        setup(builder) {
          builder.onLoad({ filter: /[/\\]multiphysics[/\\]rigid\.ts$/ }, ({ path }) => {
            assert.equal(path, file);
            loaded++;
            return { contents, loader: 'ts', resolveDir: resolve(root, SOURCES) };
          });
        },
      },
    ],
  });
  assert.equal(loaded, 1);
  const api = await import(pathToFileURL(outfile).href);
  return {
    api,
    profiles: await api.createMultiphysicsProfiles3D(),
    rigidSHA256: digest,
    bundleSHA256: hash(readFileSync(outfile)),
  };
}
