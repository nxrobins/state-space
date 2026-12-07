/** Page side of the crossing mission: one Worker conversation and the state the page shows.
 * No DOM and no physics. The CPU checks drive this module against the built Worker bundle. */
import { choiceChannel } from '../../scripts/battlefield/choice-client.mjs';

/** Largest accepted save. A boundary save of the mission scene is a few kilobytes. */
export const MAX_SAVE_BYTES = 1024 * 1024;
const text = (error) => (error instanceof Error ? error.message : String(error));

/** Everything the view needs from a committed world; `fluids` are drawn as spheres. */
export function sceneOf(world, fluids = []) {
  const joint = world.bonds.find((b) => b.a === 'abutment' && b.b === 'deck');
  return {
    tick: world.tick,
    joint: joint ? joint.strength : null,
    bodies: world.parcels.map(({ id, center, orientation, halfExtents }) => ({
      id,
      center,
      orientation,
      halfExtents,
      anchored: world.anchors.includes(id),
      fluid: fluids.includes(id),
    })),
  };
}

/**
 * `transport` is `{ post(message), listen(receive, failed), close() }` over the mission Worker.
 * `state` is replaced, never mutated, and every subscriber is told after each change:
 *
 * - `phase`: `starting`, `choosing`, `forecasting`, `ready`, `committing`, `over` or `failed`
 * - `mission`, `briefing`, `orders`, `tick`, `scene`: the committed turn boundary
 * - `opening`: facts about a new mission, such as the joint's strength before any order
 * - `menu`: one entry per order with its legality and forecast progress
 * - `selected`: the chosen order, its progress and, once ready, its forecast
 * - `turns`: committed orders; those committed in this session keep their receipt and frames
 */
export function createMissionClient(transport, { now = () => performance.now() } = {}) {
  const channel = choiceChannel((message) => transport.post(message));
  const listeners = new Set();
  // Request ids never repeat, so a late reply from an earlier boundary matches no new choice.
  let boundary = null,
    requestId = 0,
    closed = false,
    state = Object.freeze({
      phase: 'starting',
      busy: false,
      mission: null,
      briefing: null,
      orders: [],
      tick: 0,
      turnTicks: 0,
      opening: {},
      scene: null,
      menu: [],
      selected: null,
      turns: [],
      prepare: true,
      error: null,
    });

  function set(patch) {
    state = Object.freeze({ ...state, ...patch });
    for (const listener of [...listeners]) listener(state);
  }
  const menuWith = (order, patch) =>
    state.menu.map((item) => (item.order === order ? { ...item, ...patch } : item));
  const current = (id) => state.selected?.requestId === id;
  const idle = () => (state.mission?.status === 'active' ? 'choosing' : 'over');

  function fail(error) {
    if (closed || state.phase === 'failed') return;
    const failure = error instanceof Error ? error : Error(text(error));
    channel.fail(failure);
    set({ phase: 'failed', busy: false, selected: null, error: failure.message });
  }
  function onEvent(event) {
    if (event.event !== 'progress' || !boundary || event.generation !== boundary.generation) return;
    const chosen = state.selected;
    set({
      menu: menuWith(event.order, { ticks: event.ticks, state: event.state }),
      ...(chosen?.order === event.order && !chosen.forecast
        ? { selected: { ...chosen, ticks: event.ticks, frame: event.frame ?? chosen.frame } }
        : {}),
    });
  }
  const unlisten = transport.listen(
    (data) => {
      if (closed) return;
      if (data && typeof data === 'object' && 'event' in data) onEvent(data);
      else channel.receive(data ?? {});
    },
    (error) => fail(error),
  );

  /** Take a boundary from the Worker as the new committed state. */
  function adopt(next, turns) {
    boundary = next;
    set({
      phase: next.mission.status === 'active' ? 'choosing' : 'over',
      busy: false,
      mission: next.mission,
      briefing: next.briefing,
      orders: next.save.orders,
      tick: next.save.world.tick,
      turnTicks: next.turnTicks,
      opening: next.opening ?? {},
      scene: sceneOf(next.save.world, next.fluids),
      menu: next.menu.map((item) => ({
        ...item,
        ticks: 0,
        state: item.legal ? 'idle' : 'illegal',
      })),
      selected: null,
      turns,
      prepare: next.prepare,
      error: null,
    });
  }
  const ask = (message) => {
    if (closed) return Promise.reject(Error('Mission client is closed.'));
    return channel.request(message);
  };

  return Object.freeze({
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Begin a new mission, or resume `save`. A rejected save leaves the current mission. */
    async start({ save, prepare } = {}) {
      if (state.busy || state.phase === 'committing' || state.phase === 'failed')
        throw Error('The mission is busy.');
      set({ busy: true });
      try {
        const next = await ask({
          kind: 'open',
          ...(save === undefined ? {} : { save }),
          ...(prepare === undefined ? {} : { prepare }),
        });
        adopt(
          next,
          next.save.orders.map((order) => ({ order })),
        );
        return state;
      } catch (error) {
        if (state.phase !== 'failed') set({ busy: false });
        throw error;
      }
    },
    /** Ask for an order's forecast. Resolves `ready`, `superseded`, `cancelled`, `rejected`
     * (an illegal order, with the rule that forbids it) or `failed`. */
    async choose(order) {
      if (state.busy || !['choosing', 'forecasting', 'ready'].includes(state.phase))
        throw Error('The mission is not waiting for an order.');
      const item = state.menu.find((entry) => entry.order === order);
      if (!item) throw Error('Unknown mission order.');
      if (!item.legal) return { status: 'rejected', order, reason: item.reason };
      const id = ++requestId,
        asked = now();
      set({
        phase: 'forecasting',
        error: null,
        selected: { order, requestId: id, asked, ticks: item.ticks, frame: null, forecast: null },
        menu: item.state === 'ready' ? state.menu : menuWith(order, { state: 'running' }),
      });
      let reply;
      try {
        reply = await ask({
          kind: 'forecast',
          generation: boundary.generation,
          order,
          requestId: id,
        });
      } catch (error) {
        if (current(id)) set({ phase: idle(), selected: null, error: text(error) });
        throw error;
      }
      if (!current(id)) {
        // Another choice took over. This forecast keeps its ticks, and its card follows the
        // Worker's answer: it goes on in the background or waits to be chosen again.
        const left = state.menu.find((entry) => entry.order === order);
        if (
          reply.state === 'paused' &&
          state.selected?.order !== order &&
          left?.state === 'running'
        )
          set({ menu: menuWith(order, { state: 'paused' }) });
        return reply.status === 'ready' ? { ...reply, status: 'superseded' } : reply;
      }
      if (reply.status === 'ready') {
        const { verdict, events, frames, work, path, workerMs } = reply;
        set({
          phase: 'ready',
          menu: menuWith(order, { ticks: frames.length, state: 'ready' }),
          selected: {
            ...state.selected,
            ticks: frames.length,
            frame: frames.at(-1) ?? null,
            forecast: { order, verdict, events, frames, work },
            path,
            workerMs,
            replyMs: now() - asked,
          },
        });
      } else
        set({
          phase: idle(),
          selected: null,
          ...(reply.status === 'failed'
            ? { menu: menuWith(order, { state: 'failed' }), error: reply.reason }
            : {}),
        });
      return reply;
    },
    /** Stop the running forecast, which keeps its completed ticks, or put a ready one aside. */
    async cancel() {
      const chosen = state.selected;
      if (state.busy || !chosen || !['forecasting', 'ready'].includes(state.phase))
        throw Error('No forecast to cancel.');
      const { generation } = boundary;
      set({ phase: idle(), selected: null });
      const reply = await ask({ kind: 'cancel', generation, requestId: chosen.requestId });
      // The order's card follows the Worker, not the click: progress posted before the Worker
      // read the cancel arrives first, and the forecast may even have finished. The answer
      // says where it stands.
      if (
        reply.state !== 'gone' &&
        boundary.generation === generation &&
        state.selected?.order !== chosen.order
      )
        set({ menu: menuWith(chosen.order, { ticks: reply.ticks, state: reply.state }) });
      return reply;
    },
    /** Publish the ready forecast as the turn. Resolves the committed turn with its frames. */
    async commit() {
      const chosen = state.selected;
      if (state.busy || state.phase !== 'ready' || !chosen?.forecast)
        throw Error('No ready forecast to commit.');
      const from = state.scene;
      set({ phase: 'committing' });
      try {
        const { receipt, boundary: next } = await ask({
          kind: 'commit',
          generation: boundary.generation,
          requestId: chosen.requestId,
        });
        const turn = { ...receipt, frames: chosen.forecast.frames, from };
        adopt(next, [...state.turns, turn]);
        return turn;
      } catch (error) {
        if (state.phase === 'committing') set({ phase: 'ready', error: text(error) });
        throw error;
      }
    },
    async setPrepare(prepare) {
      if (!boundary || state.busy) throw Error('The mission is busy.');
      const { generation } = boundary;
      const reply = await ask({ kind: 'prepare', generation, prepare });
      // As with a cancel, the cards follow the Worker's answer: a part-done likely forecast
      // goes on in the background or stops where it is. The chosen order's card is not moved.
      const standing = boundary.generation === generation ? reply.standing : [];
      set({
        prepare: reply.prepare,
        ...(standing.length
          ? {
              menu: state.menu.map((item) => {
                const stand = standing.find((each) => each.order === item.order);
                return stand && state.selected?.order !== item.order
                  ? { ...item, ticks: stand.ticks, state: stand.state }
                  : item;
              }),
            }
          : {}),
      });
      return reply.prepare;
    },
    /** The committed boundary as the mission's own JSON save, as the Node client reads it. */
    exportSave() {
      if (!boundary) throw Error('No mission to save.');
      return JSON.stringify(boundary.save);
    },
    /** Resume from exported text. The current mission stays if the text is rejected. */
    load(saved) {
      if (typeof saved !== 'string') return Promise.reject(Error('Save file is not text.'));
      if (saved.length > MAX_SAVE_BYTES) return Promise.reject(Error('Save file is too large.'));
      let save;
      try {
        save = JSON.parse(saved);
      } catch {
        return Promise.reject(Error('Save file is not valid JSON.'));
      }
      return this.start({ save });
    },
    close() {
      if (closed) return;
      closed = true;
      unlisten?.();
      channel.fail(Error('Mission client is closed.'));
      listeners.clear();
      transport.close();
    },
  });
}

/** The client's transport over a module Worker, or over anything shaped like one. */
export function workerTransport(worker) {
  return {
    post: (message) => worker.postMessage(message),
    listen(receive, failed) {
      worker.onmessage = ({ data }) => receive(data);
      worker.onerror = (event) => failed(Error(event?.message || 'The mission Worker failed.'));
      worker.onmessageerror = () => failed(Error('The mission Worker sent an unreadable message.'));
      return () => {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
      };
    },
    close: () => worker.terminate(),
  };
}
