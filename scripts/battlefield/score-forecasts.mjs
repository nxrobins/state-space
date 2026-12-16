import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { distribution, pack, sliceCount, sliceTicks, startTick } from './forecast-data.mjs';

const digest = (value) => createHash('sha256').update(pack(value)).digest('hex');
const isDigest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// A tick alone cannot distinguish a restored world or two orders from the same save.
function key({ mode, tick, stateSHA256, commandSHA256 }) {
  if (
    !['continuous', 'checkpoint', 'mission'].includes(mode) ||
    !Number.isSafeInteger(tick) ||
    tick < 0 ||
    !isDigest(stateSHA256) ||
    !isDigest(commandSHA256)
  )
    throw Error('Invalid forecast case');
  return JSON.stringify([mode, tick, stateSHA256, commandSHA256]);
}

export function forecastCase(mode, tick, state, command) {
  const decision = { mode, tick, stateSHA256: digest(state), commandSHA256: digest(command) };
  key(decision);
  return decision;
}

// The caller pins the roster before collecting data. Invalid evidence has no timing
// verdict. A complete series that misses its quota still returns every case's score.
export function scoreForecasts({ phase, build, cases }, observations) {
  const attempts = phase === 'development' ? 20 : phase === 'acceptance' ? 100 : 0;
  if (!attempts || !isDigest(build) || !Array.isArray(cases) || !cases.length)
    throw Error('Invalid forecast series');
  const required = (attempts * 95) / 100;
  const samples = new Map();
  for (const decision of cases) {
    const id = key(decision);
    if (samples.has(id)) throw Error('Duplicate forecast case ' + id);
    samples.set(id, new Map());
  }
  for (const row of observations) {
    const id = key(row);
    const values = samples.get(id);
    if (!values || row.build !== build) throw Error('Unexpected forecast case or build ' + id);
    const { attempt, path, exact, predictionVisibleMs } = row;
    if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > attempts || values.has(attempt))
      throw Error('Invalid or duplicate attempt ' + attempt + ' for ' + id);
    if (path !== 'fresh' || exact !== true)
      throw Error('Expected an exact fresh forecast for ' + id);
    if (!Number.isFinite(predictionVisibleMs) || predictionVisibleMs < 0)
      throw Error('Invalid visible forecast latency for ' + id);
    values.set(attempt, predictionVisibleMs);
  }
  const results = cases.map((decision) => {
    const id = key(decision);
    const values = samples.get(id);
    if (values.size !== attempts) throw Error('Incomplete forecast series for ' + id);
    const times = [...values.values()];
    const under100 = times.filter((ms) => ms < 100).length;
    return { ...decision, ...distribution(times), under100, passed: under100 >= required };
  });
  return {
    phase,
    build,
    attempts,
    required,
    cases: results,
    passed: results.every((r) => r.passed),
  };
}

// Adapt the existing supervised visible crossing reports. Match the whole bundle,
// then bind each live query to the exact pre-command state and ordered edit batches.
export function crossingBuild(manifest, packet) {
  const { revision, files } = manifest;
  if (
    typeof revision !== 'string' ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    !['app.js', 'choice-worker.js', 'index.html'].every((name) => isDigest(files[name])) ||
    packet.schema !== 'battlefield-crossing-1' ||
    packet.slices.length !== sliceCount ||
    digest(packet) !== files['choices.json']
  )
    throw Error('Invalid crossing bundle or packet');
  return digest([revision, Object.entries(files).sort()]);
}

export function scoreFreshCrossing(phase, manifest, packet, reports) {
  const build = crossingBuild(manifest, packet);
  const { revision, files } = manifest;
  const cases = packet.slices.map(({ tick, edits, results }, i) => {
    const state = i === 0 ? packet.initial : packet.slices[i - 1].results.at(-1).snapshot;
    if (
      tick !== startTick + i * sliceTicks ||
      state.tick !== tick ||
      edits.length !== sliceTicks ||
      !edits.every(Array.isArray) ||
      results.length !== sliceTicks ||
      results.some((row, j) => row.snapshot.tick !== tick + j + 1)
    )
      throw Error('Invalid crossing decision at index ' + i);
    return forecastCase('continuous', tick, state, edits);
  });
  const jobs = new Set();
  const observations = [];
  for (const report of reports) {
    const { supervisorJob, result } = report;
    if (typeof supervisorJob !== 'string' || !supervisorJob.trim() || jobs.has(supervisorJob))
      throw Error('Missing or duplicate supervisor job');
    jobs.add(supervisorJob);
    if (
      report.stage !== 'battlefield-fresh-visible' ||
      report.passed !== true ||
      report.sourceUnchanged !== true ||
      !isDeepStrictEqual(report.battlefieldManifest, manifest) ||
      result.revision !== revision ||
      result.packetSHA256 !== files['choices.json'] ||
      result.done !== true ||
      result.passed !== true ||
      result.initialDifference !== null ||
      result.finalDifference !== null ||
      result.firstTickDifference != null ||
      result.exactTicks !== sliceCount * sliceTicks
    )
      throw Error('Invalid fresh crossing report ' + supervisorJob);
    const { queries, comparison, frames } = result.passes.live;
    const shown = frames.filter((frame) => frame.forecastTick !== null);
    if (
      queries.length !== sliceCount ||
      shown.length !== sliceCount ||
      comparison.exactHostedSlices !== sliceCount ||
      comparison.exactPreviewCommits !== sliceCount ||
      comparison.firstHostedDifference !== null ||
      comparison.firstCommitDifference !== null
    )
      throw Error('Incomplete live replay ' + supervisorJob);
    for (const [i, query] of queries.entries()) {
      const { tick, path, predictionVisibleMs, transportPreviewMs } = query;
      if (
        tick !== cases[i].tick ||
        shown[i].tick !== tick ||
        shown[i].forecastTick !== tick + sliceTicks ||
        !Number.isFinite(shown[i].completed) ||
        !Number.isFinite(transportPreviewMs) ||
        transportPreviewMs < 0 ||
        predictionVisibleMs < transportPreviewMs
      )
        throw Error('Invalid live forecast frame at index ' + i);
      observations.push({
        ...cases[i],
        build,
        attempt: jobs.size,
        exact: true,
        path,
        predictionVisibleMs,
      });
    }
  }
  return scoreForecasts({ phase, build, cases }, observations);
}
