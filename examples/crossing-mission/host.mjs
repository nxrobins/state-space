/** Worker side of the crossing mission page: one mission, one forecast per legal order, and the
 * order of work between them. No DOM and no transport; the Worker entry and the CPU checks
 * supply both. The mission passed in is the only source of rules and physics. */
import { viewOf } from '../../scripts/battlefield/slice.mjs';

/** The engine's largest single advance (`MULTIPHYSICS_TICK_LIMITS_3D.advanceWork`). */
const ADVANCE_WORK = 256;
const text = (error) => (error instanceof Error ? error.message : String(error));

/**
 * `createMission(save)` behaves as `createCrossingMission(api, profiles, save)`.
 * `opening` holds facts about a new mission that the page compares later states against.
 * `ranking` lists the orders most likely first; the first `likely` legal ones are forecast
 * ahead of any request while `prepare` is on. `schedule(task)` queues one macrotask and
 * returns its cancellation, so requests are served between bounded slices of work.
 */
export function createMissionHost({
  createMission,
  briefing,
  ranking = briefing.orders,
  likely: likelyCount = 2,
  turnTicks,
  opening = {},
  fluid = () => false,
  post,
  schedule,
  now = () => performance.now(),
  sliceMs = 8,
}) {
  let mission,
    generation = 0,
    entries = new Map(),
    likely = [],
    prepare = true,
    selected,
    latest = 0,
    rotation = 0,
    unschedule,
    closed = false;

  const jointOf = (bonds) => bonds.find((b) => b.a === 'abutment' && b.b === 'deck');
  /** The moving bodies after one tick, in the battlefield view's shape, plus the joint. */
  const frameOf = (snapshot) => ({
    ...viewOf(snapshot),
    joint: jointOf(snapshot.bonds)?.strength ?? null,
  });
  const eventsOf = ({ arrival, fracture, braked, inRange = null, engineerBraked = null }) => ({
    arrival,
    fracture,
    braked,
    inRange,
    engineerBraked,
  });

  function draft(order) {
    try {
      const plan = mission.prepare(order);
      return { order, plan, frames: [], work: 0, started: false, paused: false };
    } catch (error) {
      return { order, plan: null, reason: text(error) };
    }
  }
  const unfinished = (entry) => entry.plan && !entry.forecast && !entry.failure;
  /** Where a part-done forecast stands while no request has it chosen: it goes on in the
   * background if it is being prepared, or it keeps its ticks and waits to be chosen. */
  const standingOf = (entry) =>
    prepare && !entry.paused && likely.includes(entry.order) ? 'running' : 'paused';

  /** One plan per legal order at the boundary just reached; an ended mission offers none. */
  function survey() {
    entries = new Map();
    likely = [];
    selected = undefined;
    latest = 0;
    rotation = 0;
    generation++;
    if (mission.state().status !== 'active') return;
    for (const order of briefing.orders) entries.set(order, draft(order));
    likely = ranking.filter((order) => entries.get(order)?.plan).slice(0, likelyCount);
  }
  /** Leave a boundary: answer the waiting request and release every unpublished forecast. */
  function retire() {
    selected?.settle({ status: 'superseded' });
    for (const entry of entries.values()) entry.plan?.cancel();
  }
  function describe() {
    const save = mission.save();
    return {
      generation,
      briefing: {
        objective: briefing.objective,
        turnLimit: briefing.turnLimit,
        orders: [...briefing.orders],
      },
      turnTicks,
      opening,
      prepare,
      mission: mission.state(),
      save,
      fluids: save.world.parcels.filter(fluid).map((p) => p.id),
      menu: [...entries.values()].map((entry) =>
        entry.plan
          ? { order: entry.order, legal: true, likely: likely.includes(entry.order) }
          : { order: entry.order, legal: false, reason: entry.reason },
      ),
    };
  }

  /** The chosen order first; otherwise the likely orders take turns, as the choice Worker's do. */
  function waiting() {
    if (selected && unfinished(selected.entry)) return [selected.entry];
    if (!prepare) return [];
    return likely.map((order) => entries.get(order)).filter((e) => unfinished(e) && !e.paused);
  }
  function arm() {
    if (closed || unschedule || !waiting().length) return;
    unschedule = schedule(run);
  }
  function run() {
    unschedule = undefined;
    if (closed) return;
    const queue = waiting();
    if (!queue.length) return;
    const entry = queue[rotation++ % queue.length],
      before = entry.frames.length,
      until = now() + sliceMs;
    entry.started = true;
    try {
      do {
        const frame = entry.plan.advance(ADVANCE_WORK);
        if (frame) {
          entry.frames.push(frameOf(frame.result.snapshot));
          for (const report of frame.result.ticks) entry.work += report.work;
        }
      } while (entry.plan.status() === 'running' && now() < until);
      if (entry.plan.status() === 'ready') {
        const { mission: verdict, turn } = entry.plan.result();
        entry.forecast = {
          order: entry.order,
          verdict,
          events: eventsOf(turn),
          frames: entry.frames,
          work: entry.work,
        };
      }
    } catch (error) {
      entry.failure = text(error);
    }
    const chosen = selected?.entry === entry;
    if (entry.frames.length !== before || !unfinished(entry))
      post({
        event: 'progress',
        generation,
        order: entry.order,
        ticks: entry.frames.length,
        total: turnTicks,
        state: entry.failure ? 'failed' : entry.forecast ? 'ready' : 'running',
        ...(chosen && entry.frames.length ? { frame: entry.frames.at(-1) } : {}),
      });
    if (chosen && !unfinished(entry)) selected.finish();
    arm();
  }

  function open({ save, prepare: flag }) {
    if (flag !== undefined && typeof flag !== 'boolean') throw Error('Invalid mission start.');
    // A rejected save throws here and leaves the current mission and its forecasts in place.
    // Only a missing save starts a new mission; null is a save, and the mission refuses it.
    const next = createMission(save);
    retire();
    mission = next;
    if (flag !== undefined) prepare = flag;
    survey();
    arm();
    return describe();
  }
  function forecast({ order, requestId }) {
    if (!Number.isSafeInteger(requestId) || requestId <= latest)
      throw Error('Invalid mission forecast.');
    if (mission.state().status !== 'active') throw Error('Mission is over.');
    if (!entries.has(order)) throw Error('Unknown mission order.');
    latest = requestId;
    // The order left behind keeps its ticks, and its answer says where it now stands.
    selected?.settle({ status: 'superseded', state: standingOf(selected.entry) });
    selected = undefined;
    let entry = entries.get(order);
    // A failed forecast starts again from the boundary when it is asked for a second time.
    if (entry.failure) entries.set(order, (entry = draft(order)));
    if (!entry.plan) return { status: 'rejected', requestId, order, reason: entry.reason };
    const path = entry.forecast ? 'prepared' : entry.started ? 'in-flight' : 'fresh',
      started = now();
    entry.paused = false;
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome) => {
        if (settled) return;
        settled = true;
        resolve({ requestId, order, ...outcome });
      };
      const selection = {
        id: requestId,
        entry,
        settle,
        finish() {
          if (entry.forecast)
            settle({ status: 'ready', path, workerMs: now() - started, ...entry.forecast });
          else {
            settle({ status: 'failed', reason: entry.failure });
            if (selected === selection) selected = undefined;
          }
        },
      };
      selected = selection;
      if (entry.forecast) selection.finish();
      else arm();
    });
  }
  function cancel({ requestId }) {
    if (!Number.isSafeInteger(requestId) || requestId > latest)
      throw Error('Stale forecast selection.');
    // A cancel can cross the reply that already ended its selection; nothing is held then.
    if (!selected || selected.id !== requestId) return { state: 'gone' };
    const { entry } = selected,
      running = unfinished(entry);
    // A stopped forecast keeps its completed ticks and waits to be chosen again.
    if (running) entry.paused = true;
    selected.settle({ status: 'cancelled' });
    selected = undefined;
    arm();
    return { order: entry.order, ticks: entry.frames.length, state: running ? 'paused' : 'ready' };
  }
  function commit({ requestId }) {
    if (!selected || selected.id !== requestId) throw Error('Stale forecast selection.');
    const { entry } = selected;
    if (!entry.forecast) throw Error('Forecast is not ready.');
    const { order, mission: verdict, turn } = mission.commit(entry.plan);
    const receipt = {
      order,
      verdict,
      events: eventsOf(turn),
      ticks: entry.frames.length,
      work: entry.work,
    };
    selected = undefined;
    retire();
    survey();
    arm();
    return { receipt, boundary: describe() };
  }
  function setPrepare({ prepare: flag }) {
    if (typeof flag !== 'boolean') throw Error('Invalid preparation setting.');
    prepare = flag;
    arm();
    // Where each part-done likely forecast now stands. The setting does not move the chosen
    // order's forecast, nor one the player stopped.
    const standing = likely
      .map((order) => entries.get(order))
      .filter((e) => unfinished(e) && e.frames.length && !e.paused && selected?.entry !== e)
      .map((e) => ({ order: e.order, ticks: e.frames.length, state: standingOf(e) }));
    return { prepare, standing };
  }

  return Object.freeze({
    /** One request. Forecasts answer when they are ready, superseded, cancelled or failed. */
    handle(message) {
      if (closed) throw Error('Mission host is closed.');
      if (message?.kind === 'open') return open(message);
      if (!mission || message?.generation !== generation) throw Error('Stale mission request.');
      if (message.kind === 'forecast') return forecast(message);
      if (message.kind === 'cancel') return cancel(message);
      if (message.kind === 'commit') return commit(message);
      if (message.kind === 'prepare') return setPrepare(message);
      throw Error('Unknown mission request.');
    },
    close() {
      if (closed) return;
      closed = true;
      unschedule?.();
      unschedule = undefined;
      if (mission) retire();
    },
  });
}

/** Answer each request under its own sequence, as the battlefield choice channel expects. */
export function missionResponder(host, post) {
  return (message) => {
    const sequence = message?.sequence;
    return Promise.resolve()
      .then(() => host.handle(message))
      .then(
        (value) => post({ sequence, value }),
        (error) => post({ sequence, error: text(error) }),
      );
  };
}
