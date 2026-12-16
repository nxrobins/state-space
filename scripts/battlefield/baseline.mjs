import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { distribution, unpack } from './forecast-data.mjs';
import { forecastCase, scoreForecasts } from './score-forecasts.mjs';

const orders = ['move-engineer', 'advance-together', 'reinforce-and-cross', 'cross', 'hold'];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function baseline(plan, bytes, stages) {
  if (plan.trace !== false || plan.attempts !== 20 || hash(bytes) !== plan.hosted.inputsSHA256)
    throw Error('Changed baseline inputs');
  const inputs = unpack(bytes);
  if (inputs.length !== 53 || stages.length !== 60) throw Error('Incomplete baseline');
  const cases = inputs.map(({ state, command }, i) => {
    const mode = i < 24 ? 'continuous' : i < 48 ? 'checkpoint' : 'mission';
    const tick = i < 48 ? 92 + (i % 24) * 4 : i < 50 ? 0 : 250;
    if (
      (i >= 48 ? state.world.tick : state.tick) !== tick ||
      (i >= 48 && command !== orders[i - 48])
    )
      throw Error('Unexpected reference order');
    return forecastCase(mode, tick, state, command);
  });
  const jobs = new Set(),
    observations = [],
    samples = cases.map(() => []);
  for (const [i, stage] of stages.entries()) {
    const { mode, job, attempt, pin, configuration } = stage;
    const offset = (i % 3) * 24,
      count = offset === 48 ? 5 : 24;
    if (
      mode !== cases[offset].mode ||
      attempt !== Math.floor(i / 3) + 1 ||
      pin !== plan.pin ||
      !/^[a-f0-9]{32}$/.test(job) ||
      jobs.has(job) ||
      !configuration ||
      !isDeepStrictEqual(configuration, stages[0].configuration) ||
      stage.samples.length !== count ||
      stage.exactTicks !== count * 4
    )
      throw Error('Invalid baseline stage ' + i);
    jobs.add(job);
    for (const [j, row] of stage.samples.entries()) {
      const decision = cases[offset + j];
      if (
        row.tick !== decision.tick ||
        row.marker !== row.tick + 4 ||
        (offset &&
          (row.index !== j ||
            row.ticksAtReady !== 0 ||
            row.exactTicks !== 4 ||
            !(row.firstTickAt >= row.receivedAt) ||
            row.outcome !== (offset === 48 ? 'cancelled' : 'committed'))) ||
        !(row.predictionVisibleMs >= row.transportPreviewMs)
      )
        throw Error('Invalid forecast evidence');
      observations.push({
        ...decision,
        build: pin,
        attempt,
        path: row.path,
        exact: true,
        predictionVisibleMs: row.predictionVisibleMs,
      });
      samples[offset + j].push(row);
    }
  }
  const result = scoreForecasts({ phase: 'development', build: plan.pin, cases }, observations);
  for (const [i, item] of result.cases.entries()) {
    if (i >= 48) item.order = orders[i - 48];
    item.timings = {};
    for (const name of [
      'workerMs',
      'transportPreviewMs',
      'drawMs',
      'renderMs',
      'frameCompletionMs',
      ...(i >= 24 ? ['loadToReadyMs'] : []),
    ])
      item.timings[name] = distribution(samples[i].map((row) => row[name]));
  }
  return { ...result, observations: observations.length, exactTicks: observations.length * 4 };
}
