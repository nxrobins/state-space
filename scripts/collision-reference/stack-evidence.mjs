/** Read-only checks shared by the stack timing and solver reports. Never imports physics. */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { ROOT, readPacket, hash, holdRecord } from './packet.mjs';
import { same } from './replay.mjs';
import { decodeExact } from './exact-state.mjs';
import { assertBaseline } from './profile-data.mjs';

export const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const artifact = (p) => ({
  path: relative(ROOT, p).replaceAll('\\', '/'),
  sha256: hash(readFileSync(p)),
});

export function openStackReview({ command, key, kind, files }) {
  if (process.argv.length !== 3) throw Error('Usage: ' + command + '.mjs CPU_PACKET');
  const directory = resolve(process.argv[2]);
  const review = read(join(directory, 'review.json')),
    reviewArtifact = artifact(join(directory, 'review.json'));

  const config = review[key];
  assert.equal(config?.kind, kind);
  assert(!existsSync(join(directory, 'execution.lock')));
  assert.equal(holdRecord().sha256, review.hold.sha256);
  assert.equal(
    hash(
      readFileSync(
        join(
          ROOT,
          'dist/verification/browser-containment/d40b35fb88374a749ef87c71add94948/supervisor-loss/report.json',
        ),
      ),
    ),
    review.originalFailureSha256,
  );
  for (const [path, digest] of Object.entries(review.sources))
    assert.equal(hash(readFileSync(join(ROOT, path))), digest, path);

  for (const file of files)
    assert.equal(hash(readFileSync(join(ROOT, config[file]))), config[file + 'Sha256']);
  const { packet, sha256 } = readPacket(review.benchmark.directory);
  assert.equal(sha256, review.benchmark.packetSha256);
  assert.equal(packet.bundleSha256, config.bundleSha256);
  return {
    directory,
    review,
    reviewArtifact,
    config,
    packet,
    sha256,
    baseline: read(join(ROOT, config.baseline)),
  };
}

export function checkStackRow(row, baseline) {
  row.exact.value = decodeExact(row.exact.encoding, row.exact.sha256);
  assertBaseline(
    row,
    baseline.rows.find(
      (r) => r.backend === 'state-space-rigid' && r.scene === 'resting-stack' && r.dt === row.dt,
    ),
  );
}

// Visit results in recipe order so the first bad stage stops collection. Missing
// receipts stay in the report and prevent a complete status.
export function collectStackStages(context, mode, cached, measurements, visit) {
  const { directory, review, reviewArtifact, packet, sha256, baseline } = context;
  const cases = [
    'startup-close',
    'stalled-cpu',
    'supervisor-loss',
    'ss-owned-regression',
    ...(cached ? ['ss-normal-cache-regression'] : []),
    'world-reference',
    ...measurements,
  ];
  same(review.cases, cases, 'fixed ' + mode + ' sequence');
  const stages = [];
  let regression = null,
    contactRegression = null,
    world = null;
  for (const name of cases) {
    const stage = join(directory, name),
      receiptPath = join(stage, 'report.json');
    if (!existsSync(receiptPath)) {
      stages.push({ case: name, passed: false, status: 'not-run' });
      continue;
    }
    const receipt = read(receiptPath),
      quietPath = join(directory, 'quiet-' + name + '.json'),
      quiet = read(quietPath);
    assert.equal(receipt.reviewSha256, reviewArtifact.sha256);
    for (const key of [
      'namedJobAbsent',
      'holdUnchanged',
      'sourcesUnchanged',
      'protectedWorktreeUnchanged',
      'originalFailureUnchanged',
    ])
      assert.equal(receipt[key], true, name + '/' + key);
    assert.equal(receipt.cleanupActiveProcesses, 0);
    assert(!receipt.cleanupError && !receipt.cleanupErrors?.length);
    for (const key of [
      'runtimeAcceptance',
      'performanceAcceptance',
      'gpuAcceptance',
      'workerAcceptance',
      'r1Acceptance',
    ])
      assert.equal(receipt[key], false);
    assert(
      quiet.passed &&
        quiet.samples.length >= 30 &&
        quiet.elapsedSeconds >= 30 &&
        quiet.observationElapsedSeconds <= 90,
    );
    assert(
      quiet.samples.every(
        (s) =>
          s.hostCpuPercent >= 0 &&
          s.hostCpuPercent <= 30 &&
          s.freeMemoryMiB >= 8192 &&
          s.gpu === null,
      ),
    );
    stages.push({
      case: name,
      passed: receipt.passed,
      report: artifact(receiptPath),
      quiet: artifact(quietPath),
      error: receipt.error ?? null,
      faultToEmptyJobSeconds: receipt.faultToEmptyJobSeconds ?? null,
      maximumHostCpuPercent: Math.max(
        0,
        ...(receipt.healthSamples ?? []).map((s) => s.host.hostCpuPercent),
      ),
    });

    const resultPath = join(stage, 'result.json');
    if (!receipt.passed || !existsSync(resultPath)) continue;
    const result = read(resultPath);
    assert.equal(result.status, 'completed');
    assert.equal(result.packetSha256, sha256);
    same(
      result.acceptance,
      packet.protocol.acceptance,
      mode === 'timing' ? 'timing acceptance unchanged' : 'solver qualification',
    );
    if (name === 'ss-owned-regression') {
      assert.equal(result.regression.count, 71);
      regression = artifact(resultPath);
      continue;
    }
    if (name === 'world-reference') {
      same(result.world.exact, baseline.worldReplay.exact, mode + ' world exact');
      world = artifact(resultPath);
      continue;
    }
    if (name === 'ss-normal-cache-regression') {
      assert.equal(result.contactRegression.status, 'completed');
      assert.equal(result.contactRegression.count, 37);
      contactRegression = artifact(resultPath);
      continue;
    }

    visit({ name, stage, resultPath, result });
  }
  const complete =
    stages.every((s) => s.passed) && regression && (!cached || contactRegression) && world;
  return {
    complete: Boolean(complete),
    evidence: { regression, ...(cached ? { contactRegression } : {}), world, stages },
  };
}
