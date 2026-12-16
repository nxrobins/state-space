/** What the page says about each squad order, forecast and verdict. Text only: the rules stay
 * in mission.mjs, and nothing here is read by the Worker's physics. */

/** Shown for each order in the briefing; an order without an entry falls back to its name. */
export const ORDER_TEXT = Object.freeze({
  'move-engineer': {
    title: 'Move engineer',
    engineer: 'moves into reach of the joint and brakes',
    unit: 'waits',
  },
  'advance-together': {
    title: 'Advance together',
    engineer: 'moves into reach of the joint and brakes',
    unit: 'crosses',
  },
  'reinforce-and-cross': {
    title: 'Reinforce and cross',
    engineer: 'reinforces the joint from within reach',
    unit: 'crosses',
  },
  cross: { title: 'Cross', engineer: 'waits', unit: 'crosses' },
  hold: { title: 'Hold', engineer: 'waits', unit: 'waits' },
});

/** Forecast ahead of any request, most likely first: reinforce once the engineer is in reach,
 * otherwise the approach and the rush. The Worker prepares the first two that are legal. */
export const LIKELY_FIRST = Object.freeze([
  'reinforce-and-cross',
  'move-engineer',
  'advance-together',
  'cross',
  'hold',
]);

export const orderTitle = (order) => ORDER_TEXT[order]?.title ?? order;
export function orderSummary(order) {
  const entry = ORDER_TEXT[order];
  return entry ? `Engineer ${entry.engineer}. Heavy unit ${entry.unit}.` : '';
}

const PATHS = Object.freeze({
  prepared: 'prepared in the background',
  'in-flight': 'already in flight',
  fresh: 'computed on request',
});
export const pathText = (path) => PATHS[path] ?? path;

const turns = (count) => `${count} ${count === 1 ? 'turn' : 'turns'}`;

/** One sentence for a mission state: `{ status, reason, turnsUsed, turnsRemaining }`. */
export function verdictText(mission, events = {}) {
  if (mission.status === 'won')
    return events.arrival != null
      ? `Mission won: the heavy unit stands on the far bank from tick ${events.arrival}.`
      : 'Mission won: the heavy unit stands on the far bank.';
  if (mission.status === 'lost' && mission.reason === 'deck-fractured')
    return events.fracture != null
      ? `Mission lost: the deck fractured under the heavy unit on tick ${events.fracture}.`
      : 'Mission lost: the deck has fractured and the heavy unit is short of the far bank.';
  if (mission.status === 'lost')
    return 'Mission lost on the deadline: the deck holds, and the heavy unit is still short of the far bank.';
  return `The mission continues with ${turns(mission.turnsRemaining)} left.`;
}

/** A committed turn's outcome, as the log names it. */
export function turnText(mission) {
  if (mission.status === 'won') return 'mission won';
  if (mission.status === 'lost')
    return mission.reason === 'deck-fractured'
      ? 'deck fractured, mission lost'
      : 'deadline passed, mission lost';
  return 'mission continues';
}

/** The physical events of one turn, in tick order. `joint` and `frames` reveal reinforcement. */
export function eventLines(events, { joint = null, frames = [] } = {}) {
  const lines = [];
  const add = (tick, line) => {
    if (Number.isInteger(tick)) lines.push([tick, `Tick ${tick}: ${line}`]);
  };
  const reinforced = frames.find((frame) => frame.joint !== null && frame.joint !== joint);
  if (joint !== null && reinforced)
    add(reinforced.tick, `the engineer reinforces the joint to strength ${reinforced.joint}.`);
  add(events.inRange, 'the engineer is within reach of the joint.');
  add(events.engineerBraked, 'the engineer brakes.');
  add(events.fracture, 'the deck fractures.');
  add(events.arrival, 'the heavy unit reaches the far bank.');
  add(events.braked, 'the heavy unit brakes.');
  return lines.sort((a, b) => a[0] - b[0]).map(([, line]) => line);
}

/** What a legal order's card says about its forecast before the player has chosen it.
 * `preparing` is whether the likely orders are being forecast in the background. */
export function menuText(item, total, preparing = true) {
  if (!item.legal) return item.reason;
  if (item.state === 'ready') return 'Forecast ready';
  if (item.state === 'running') return `Forecasting: tick ${item.ticks} of ${total}`;
  if (item.state === 'paused')
    return `Stopped at tick ${item.ticks} of ${total}; choose it to resume`;
  if (item.state === 'failed') return 'Forecast failed; choose it to try again';
  return item.likely && preparing ? 'Queued for a background forecast' : 'Forecast on request';
}
