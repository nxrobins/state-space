/** The crossing mission page: controls, text and what the view shows. The Worker owns the
 * mission and its physics; this module reads only what the mission client publishes. */
import { MAX_SAVE_BYTES, createMissionClient, workerTransport } from './client.mjs';
import {
  eventLines,
  menuText,
  orderSummary,
  orderTitle,
  pathText,
  turnText,
  verdictText,
} from './orders.mjs';
import { createScenePainter, jointState } from './scene.mjs';

/** A forecast or a committed turn plays at a quarter of the model's 480 ticks a second. */
const PLAY_TICKS_PER_SECOND = 120;
/** The view's camera pitches no further than this either way. */
const PITCH_LIMIT = 1.35;
const text = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Wire the page in `document` to a mission Worker. Everything the browser supplies is passed
 * in, so the same wiring runs under Node against the built Worker bundle:
 *
 * - `checkHold()` rejects when runtime work is held on this host; nothing starts then.
 * - `createWorker()` returns the mission Worker.
 * - `openView(canvas, { onPaint, onError })` opens the 3D view. The mission plays as text
 *   when it rejects.
 * - `layout` and `orbitCamera` are the view's instance layout and camera.
 * - `requestFrame`, `cancelFrame` and `now` schedule drawing; `download(name, text)` saves.
 *
 * Resolves `ready` with whether the mission can be played.
 */
export function startMissionPage({
  document,
  checkHold,
  createWorker,
  openView,
  layout,
  orbitCamera,
  requestFrame,
  cancelFrame,
  download,
  now = () => performance.now(),
}) {
  const element = (id) => document.getElementById(id);
  const make = (tag, className = '', content = '') => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content) node.textContent = content;
    return node;
  };
  /** Set text that a frame may repeat. A live region is announced again when it is rewritten,
   * even with the same words, so unchanged text is left alone. */
  const write = (node, content) => {
    if (node.textContent !== content) node.textContent = content;
  };
  const ui = {
    status: element('status'),
    viewLabel: element('view-label'),
    tickLabel: element('tick-label'),
    canvas: element('world'),
    play: element('play'),
    scrub: element('scrub'),
    joint: element('joint'),
    viewKey: element('view-key'),
    notice: element('notice'),
    objective: element('objective'),
    turn: element('turn'),
    verdict: element('verdict'),
    orders: element('orders'),
    prepare: element('prepare'),
    forecastTitle: element('forecast-title'),
    progress: element('progress'),
    forecastProgress: element('forecast-progress'),
    forecastVerdict: element('forecast-verdict'),
    forecastEvents: element('forecast-events'),
    forecastTiming: element('forecast-timing'),
    commit: element('commit'),
    cancel: element('cancel'),
    log: element('log'),
    save: element('save'),
    load: element('load'),
    restart: element('restart'),
  };
  const paint = createScenePainter(layout);
  let client = null,
    view = null,
    closed = false,
    closing = null,
    reported = false,
    // Counts the player's forecast requests, so an answer to one they have left says nothing.
    asked = 0,
    // What the view shows: the committed boundary, the chosen forecast or a committed turn.
    show = { kind: 'boundary' },
    cursor = 0,
    playback = null,
    handle = null,
    yaw = -0.45,
    pitch = 0.3,
    zoom = 1.6,
    scene = null,
    sceneFor = [],
    stale = true,
    cards = new Map(),
    cardsFor = '',
    logFor = null,
    eventsFor = null,
    prepareAsked = null;

  const notice = (message, rejected = false) => {
    ui.notice.textContent = message;
    ui.notice.className = rejected ? 'notice rejected' : 'notice';
  };
  /** A control's action: failures are shown to the player, never thrown at the browser. */
  const guard = (action) => (event) =>
    void Promise.resolve(event)
      .then(action)
      .catch((error) => notice(text(error), true));

  function invalidate() {
    if (closed || handle !== null) return;
    handle = requestFrame(() => {
      handle = null;
      if (!closed) step();
    });
  }
  /** The base scene, the frames laid over it, and whether those frames are a whole turn. */
  function displayed(state) {
    if (show.kind === 'turn') {
      const turn = state.turns[show.index];
      if (turn?.frames)
        return {
          base: turn.from,
          frames: turn.frames,
          whole: true,
          label: `TURN ${show.index + 1} · COMMITTED`,
        };
    }
    const chosen = state.selected;
    if (show.kind === 'forecast' && chosen)
      return chosen.forecast
        ? {
            base: state.scene,
            frames: chosen.forecast.frames,
            whole: true,
            label: 'FORECAST · NOT COMMITTED',
          }
        : {
            base: state.scene,
            frames: chosen.frame ? [chosen.frame] : [],
            whole: false,
            label: 'FORECASTING · NOT COMMITTED',
          };
    return { base: state.scene, frames: [], whole: true, label: 'COMMITTED WORLD' };
  }
  function play(from = 0) {
    cursor = from;
    playback = { from, at: now() };
    invalidate();
  }
  function step() {
    const state = client?.state;
    if (!state) return;
    if (playback) {
      const { frames, whole } = state.scene ? displayed(state) : { frames: [], whole: false };
      if (!whole || !frames.length) playback = null;
      else {
        const elapsed = Math.floor(((now() - playback.at) * PLAY_TICKS_PER_SECOND) / 1000);
        cursor = Math.min(frames.length, playback.from + elapsed);
        if (cursor >= frames.length) playback = null;
      }
    }
    render(state);
    if (playback) invalidate();
  }

  function statusText(state) {
    if (state.phase === 'failed') return 'Unavailable';
    if (state.phase === 'starting' || state.busy) return 'Loading…';
    if (state.phase === 'committing') return 'Committing…';
    if (state.phase === 'forecasting') return `Forecasting ${orderTitle(state.selected.order)}…`;
    if (state.phase === 'ready') return 'Forecast ready · commit it or choose another order';
    if (state.phase === 'over')
      return state.mission.status === 'won' ? 'Mission won' : 'Mission lost';
    return `Your move · turn ${state.mission.turnsUsed + 1} of ${state.briefing.turnLimit}`;
  }
  function renderMission(state) {
    const { mission, briefing } = state,
      over = mission.status !== 'active';
    write(ui.objective, briefing.objective);
    write(
      ui.turn,
      over
        ? `Ended after turn ${mission.turnsUsed} of ${briefing.turnLimit} · tick ${state.tick}`
        : `Turn ${mission.turnsUsed + 1} of ${briefing.turnLimit} · tick ${state.tick}`,
    );
    ui.verdict.hidden = !over;
    ui.verdict.className = over ? `verdict ${mission.status}` : 'verdict';
    write(ui.verdict, over ? verdictText(mission, state.turns.at(-1)?.events) : '');
  }
  function renderOrders(state) {
    const over = state.phase === 'over',
      listed = JSON.stringify([over, ...state.menu.map((item) => item.order)]);
    if (listed !== cardsFor) {
      cardsFor = listed;
      cards = new Map(
        state.menu.map((item) => {
          const button = make('button', 'order'),
            status = make('span', 'order-state'),
            track = make('span', 'meter'),
            meter = make('i');
          button.type = 'button';
          button.dataset.order = item.order;
          track.append(meter);
          button.append(
            make('span', 'order-title', orderTitle(item.order)),
            make('span', 'order-summary', orderSummary(item.order)),
            status,
            track,
          );
          button.addEventListener(
            'click',
            guard(() => choose(item.order)),
          );
          return [item.order, { button, status, meter }];
        }),
      );
      ui.orders.replaceChildren(
        ...(cards.size
          ? [...cards.values()].map((card) => card.button)
          : [
              make(
                'p',
                'quiet',
                over ? 'The mission is over. Start a new one or load a save.' : '',
              ),
            ]),
      );
    }
    const open = !state.busy && ['choosing', 'forecasting', 'ready'].includes(state.phase);
    for (const item of state.menu) {
      const card = cards.get(item.order),
        chosen = state.selected?.order === item.order,
        done = item.legal && state.turnTicks ? (100 * item.ticks) / state.turnTicks : 0;
      card.button.disabled = !item.legal || !open;
      card.button.className = `order${chosen ? ' chosen' : ''}${item.legal ? '' : ' illegal'}`;
      card.button.setAttribute('aria-pressed', String(chosen));
      write(card.status, menuText(item, state.turnTicks, state.prepare));
      card.meter.style.width = `${Math.round(done)}%`;
    }
  }
  function renderForecast(state) {
    const chosen = state.selected,
      forecast = chosen?.forecast ?? null;
    const running = !!chosen && !forecast;
    write(
      ui.forecastTitle,
      chosen
        ? `Forecast · ${orderTitle(chosen.order)}`
        : state.phase === 'over'
          ? 'No further orders.'
          : 'Choose an order to see its forecast before you commit.',
    );
    ui.progress.hidden = !running;
    ui.progress.max = state.turnTicks || 1;
    ui.progress.value = chosen ? chosen.ticks : 0;
    // The tick count changes many times a second, so it stays out of the live region below:
    // that one speaks once, when the forecast has its verdict.
    ui.forecastProgress.hidden = !running;
    write(
      ui.forecastProgress,
      running ? `Forecasting tick ${chosen.ticks} of ${state.turnTicks}…` : '',
    );
    ui.forecastVerdict.className = forecast
      ? `forecast-verdict ${forecast.verdict.status}`
      : 'forecast-verdict';
    write(
      ui.forecastVerdict,
      forecast ? `If committed: ${verdictText(forecast.verdict, forecast.events)}` : '',
    );
    if (eventsFor !== forecast) {
      eventsFor = forecast;
      const lines = forecast
        ? eventLines(forecast.events, { joint: state.scene.joint, frames: forecast.frames })
        : [];
      ui.forecastEvents.replaceChildren(
        ...(forecast && !lines.length
          ? [make('li', 'quiet', 'No joint, bank or brake events in this turn.')]
          : lines.map((line) => make('li', '', line))),
      );
    }
    write(
      ui.forecastTiming,
      forecast
        ? `Answered in ${Math.round(chosen.replyMs)} ms · ${pathText(chosen.path)} · ` +
            `${forecast.work.toLocaleString('en-US')} work units`
        : '',
    );
    ui.commit.disabled = state.busy || state.phase !== 'ready';
    write(ui.commit, forecast ? `Commit: ${orderTitle(chosen.order)}` : 'Commit order');
    ui.cancel.disabled = state.busy || !['forecasting', 'ready'].includes(state.phase);
    write(ui.cancel, forecast ? 'Put aside' : 'Cancel forecast');
  }
  function renderLog(state) {
    if (state.turns === logFor) return;
    logFor = state.turns;
    ui.log.replaceChildren(
      ...(state.turns.length
        ? state.turns.map((turn, index) => {
            const row = make('li'),
              outcome = turn.verdict ? turnText(turn.verdict) : 'restored from the save';
            row.append(
              make('span', '', `Turn ${index + 1} · ${orderTitle(turn.order)} · ${outcome}`),
            );
            // Only turns committed on this page carry their frames; a loaded save does not.
            if (turn.frames) {
              const replay = make('button', 'small', 'Replay');
              replay.type = 'button';
              replay.dataset.turn = String(index);
              replay.addEventListener(
                'click',
                guard(() => replayTurn(index)),
              );
              row.append(replay);
              const lines = eventLines(turn.events, {
                joint: turn.from.joint,
                frames: turn.frames,
              });
              if (lines.length) row.append(make('small', '', lines.join(' ')));
            }
            return row;
          })
        : [make('li', 'quiet', 'No orders committed yet.')]),
    );
  }
  function renderControls(state) {
    const idle = !state.busy && !['starting', 'committing', 'failed'].includes(state.phase);
    ui.save.disabled = !idle;
    ui.load.disabled = !idle;
    ui.restart.disabled = !idle;
    ui.prepare.disabled = !idle;
    ui.prepare.checked = prepareAsked ?? state.prepare;
  }
  function renderView(state) {
    const { base, frames, whole, label } = displayed(state),
      total = whole ? frames.length : 0;
    if (cursor > total) cursor = total;
    const frame = whole ? (cursor > 0 ? frames[cursor - 1] : null) : (frames.at(-1) ?? null),
      opening = state.opening.joint ?? null,
      joint = frame ? frame.joint : base.joint,
      kind = jointState(joint, opening);
    write(ui.viewLabel, label);
    write(ui.tickLabel, `TICK ${frame ? frame.tick : base.tick}`);
    ui.scrub.max = total;
    ui.scrub.value = cursor;
    ui.scrub.disabled = !total;
    ui.play.disabled = !total;
    write(ui.play, playback ? 'Pause' : total && cursor >= total ? 'Replay' : 'Play');
    ui.joint.className = `joint ${kind}`;
    write(
      ui.joint,
      kind === 'broken'
        ? 'Joint broken'
        : `Joint ${kind === 'reinforced' ? 'reinforced' : 'not reinforced'} · strength ${joint}`,
    );
    if (!view) return;
    const trail = whole && frames.length ? frames : null,
      inputs = [base, frame, trail, opening];
    if (!scene || inputs.some((value, index) => value !== sceneFor[index])) {
      scene = paint(base, { frame, trail, openingJoint: opening });
      sceneFor = inputs;
      stale = true;
    }
    if (stale) {
      stale = false;
      view.present(scene, orbitCamera(yaw, pitch, zoom, scene.bounds));
    }
  }
  function render(state) {
    write(ui.status, statusText(state));
    renderControls(state);
    if (!state.mission) return;
    renderMission(state);
    renderOrders(state);
    renderForecast(state);
    renderLog(state);
    renderView(state);
  }

  /** Show an order's forecast. The player still has to commit it. */
  async function choose(order) {
    const chosen = client.state.selected;
    playback = null;
    show = { kind: 'forecast' };
    // Choosing the order already on show only turns the view back to its forecast.
    if (chosen?.order === order) {
      cursor = chosen.forecast?.frames.length ?? 0;
      invalidate();
      return { status: chosen.forecast ? 'ready' : 'running', order };
    }
    cursor = 0;
    notice('');
    const answer = client.choose(order),
      // An order the client refuses leaves the selection, and what waits on it, as they were.
      request = client.state.selected === chosen ? asked : ++asked,
      reply = await answer;
    // The player may have chosen again, cancelled or opened another mission while this order
    // was being answered. The notice then belongs to that; this order's card says how it ended.
    if (request !== asked) return reply;
    if (reply.status === 'rejected')
      notice(`${orderTitle(order)} is not allowed now: ${reply.reason}`, true);
    else if (reply.status === 'failed') notice(`The forecast failed: ${reply.reason}`, true);
    else if (reply.status === 'ready' && show.kind === 'forecast') {
      // A forecast computed in view was watched as it grew; a prepared one has not been seen.
      if (reply.path === 'prepared') play(0);
      else cursor = reply.frames.length;
    }
    invalidate();
    return reply;
  }
  async function cancel() {
    playback = null;
    show = { kind: 'boundary' };
    cursor = 0;
    const answer = client.cancel();
    if (!client.state.selected) asked++;
    const reply = await answer;
    invalidate();
    return reply;
  }
  /** Publish the forecast on show as the turn, then play the committed result. */
  async function commit() {
    playback = null;
    const turn = await client.commit();
    show = { kind: 'turn', index: client.state.turns.length - 1 };
    play(0);
    return turn;
  }
  function replayTurn(index) {
    if (!client.state.turns[index]?.frames) throw Error('That turn has no recorded motion.');
    show = { kind: 'turn', index };
    play(0);
  }
  async function open(action, done) {
    playback = null;
    await action();
    asked++;
    show = { kind: 'boundary' };
    cursor = 0;
    notice(done());
    invalidate();
    return client.state;
  }
  const restart = () =>
    open(
      () => client.start(),
      () => '',
    );
  /** Resume from exported text. A rejected save leaves the mission on the page as it was. */
  const load = (saved) =>
    open(
      () =>
        client.load(saved).catch((error) => {
          throw Error(`Save rejected: ${text(error)} The current mission is unchanged.`);
        }),
      () => `Loaded a save at tick ${client.state.tick}.`,
    );
  function exportSave() {
    const saved = client.exportSave();
    download(`crossing-mission-turn-${client.state.mission.turnsUsed}.json`, saved);
    return saved;
  }

  function bind() {
    ui.commit.addEventListener('click', guard(commit));
    ui.cancel.addEventListener('click', guard(cancel));
    ui.save.addEventListener('click', guard(exportSave));
    ui.restart.addEventListener('click', guard(restart));
    ui.load.addEventListener(
      'change',
      guard(async () => {
        const file = ui.load.files?.[0];
        ui.load.value = '';
        if (!file) return;
        if (file.size > MAX_SAVE_BYTES) throw Error('Save file is too large.');
        await load(await file.text());
      }),
    );
    ui.prepare.addEventListener(
      'change',
      guard(async () => {
        prepareAsked = ui.prepare.checked;
        try {
          await client.setPrepare(prepareAsked);
        } finally {
          prepareAsked = null;
          invalidate();
        }
      }),
    );
    ui.play.addEventListener('click', () => {
      const state = client?.state;
      if (!state?.scene) return;
      const { frames, whole } = displayed(state);
      if (playback) playback = null;
      else if (whole && frames.length) play(cursor >= frames.length ? 0 : cursor);
      invalidate();
    });
    ui.scrub.addEventListener('input', () => {
      playback = null;
      cursor = Math.max(0, Math.trunc(Number(ui.scrub.value)) || 0);
      invalidate();
    });
    // Presentation only: the camera never reads or advances the mission.
    let drag = null;
    ui.canvas.addEventListener('pointerdown', (event) => {
      drag = { x: event.clientX, y: event.clientY };
      ui.canvas.setPointerCapture(event.pointerId);
    });
    ui.canvas.addEventListener('pointermove', (event) => {
      if (!drag) return;
      yaw -= (event.clientX - drag.x) * 0.008;
      // Kept inside the camera's limit, as the zoom is, so a drag back from it turns at once.
      pitch = Math.max(
        -PITCH_LIMIT,
        Math.min(PITCH_LIMIT, pitch + (event.clientY - drag.y) * 0.008),
      );
      drag = { x: event.clientX, y: event.clientY };
      stale = true;
      invalidate();
    });
    for (const type of ['pointerup', 'pointercancel'])
      ui.canvas.addEventListener(type, () => (drag = null));
    ui.canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        zoom = Math.max(0.25, Math.min(4, zoom * Math.exp(-event.deltaY * 0.001)));
        stale = true;
        invalidate();
      },
      { passive: false },
    );
  }

  /** Stop drawing and release the Worker and the view. A second call waits on the first. */
  const close = () =>
    (closing ??= (async () => {
      closed = true;
      playback = null;
      if (handle !== null) cancelFrame(handle);
      handle = null;
      client?.close();
      await view?.close();
    })());

  async function start() {
    bind();
    try {
      await checkHold();
      if (closed) return false;
      client = createMissionClient(workerTransport(createWorker()), { now });
      client.subscribe((state) => {
        if (state.phase === 'failed' && !reported) {
          reported = true;
          notice(`The mission Worker stopped: ${state.error}`, true);
        }
        invalidate();
      });
      const mission = client.start({ prepare: ui.prepare.checked });
      // The view is optional. Without it the forecast, verdict and save still work as text.
      const viewing = Promise.resolve()
        .then(() =>
          openView(ui.canvas, {
            onPaint() {},
            onError(message) {
              if (!closed) notice(`The 3D view stopped: ${message}`, true);
            },
          }),
        )
        .then(
          (opened) => {
            if (closed) return void opened.close();
            view = opened;
            stale = true;
            invalidate();
          },
          (error) => {
            // A page that has closed or failed to start keeps what it last said.
            if (closed) return;
            // Without the view its key and its gestures describe nothing on the page.
            ui.canvas.hidden = true;
            ui.viewKey.hidden = true;
            notice(`No 3D view: ${text(error)} The mission still plays as text.`);
          },
        );
      await mission;
      await viewing;
      return true;
    } catch (error) {
      // Nothing plays, so the Worker and the view are released, and no frame or view that
      // settles later replaces the reason given here.
      await close().catch(() => {});
      ui.status.textContent = 'Unavailable';
      notice(text(error), true);
      return false;
    }
  }
  const ready = start();

  return Object.freeze({
    /** Whether the mission started. A hold, a Worker that fails to load or a mission that
     * fails to open resolves false, and the page then holds no Worker and no view. */
    ready,
    get client() {
      return client;
    },
    get view() {
      return view;
    },
    choose,
    cancel,
    commit,
    replayTurn,
    restart,
    load,
    exportSave,
    /** Presentation only: turn the camera about the crossing. */
    orbit(nextYaw) {
      yaw = nextYaw;
      stale = true;
      invalidate();
    },
    close,
  });
}
