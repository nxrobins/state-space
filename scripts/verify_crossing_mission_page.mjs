/** Supervised CPU acceptance of the crossing mission page. No browser and no GPU.
 *
 * Builds the page, then loads the two files a browser would load: `app.js` in this thread,
 * with a stand-in document and the few browser globals it asks for, and `worker.js` in a
 * worker thread. The check uses the page's own controls. The four order sequences of
 * docs/checkpoints/CROSSING_MISSION.md must end in the frozen verdicts and final saves.
 * The 3D view is not opened: Node has no WebGPU, so the page plays as text.
 *
 * Needs the built SDK (`npm run build:sdk`). The frozen hashes hold on the pinned V8 only. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker as Thread } from 'node:worker_threads';
import { createFakeDocument, textOf } from '../examples/crossing-mission/page-fixture.mjs';
import { buildCrossingMission } from './build_crossing_mission.mjs';
import { hash, loadCatalogue } from './liquid_contact_engine.mjs';
import { guardNode } from './verification_guard.mjs';

await guardNode('cpu', 600);
const root = fileURLToPath(new URL('../', import.meta.url));
const folder = resolve(root, 'dist/verification/crossing-mission-page', randomUUID());
const site = join(folder, 'crossing-mission');
mkdirSync(site, { recursive: true });
const summary = {
  schema: 'crossing-mission-page-1',
  status: 'started',
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  node: process.version,
  v8: process.versions.v8,
  platform: process.platform,
  arch: process.arch,
  cases: {},
};

/** Shorter than the supervisor's allowance for silence, so a stuck page fails with its reason. */
const QUIET_SECONDS = 30;
/** The sequences, verdicts and event ticks of docs/checkpoints/CROSSING_MISSION.md. */
const TURN = 250;
const active = { status: 'active', reason: null, turnsUsed: 1, turnsRemaining: 1 };
const ends = {
  victory: { status: 'won', reason: 'far-bank', turnsUsed: 2, turnsRemaining: 0 },
  earlyCollapse: { status: 'lost', reason: 'deck-fractured', turnsUsed: 1, turnsRemaining: 1 },
  delayedCollapse: { status: 'lost', reason: 'deck-fractured', turnsUsed: 2, turnsRemaining: 0 },
  deadline: { status: 'lost', reason: 'deadline', turnsUsed: 2, turnsRemaining: 0 },
};
const quiet = { arrival: null, fracture: null, braked: null, inRange: null, engineerBraked: null };
const approach = { ...quiet, inRange: 104, engineerBraked: 105 };
const OUT_OF_REACH = 'Engineer must stand within reach of the deck joint.';
const ALREADY_THERE = 'Engineer must start from rest outside joint reach on the near bank.';
const PATH_TEXT = {
  prepared: 'prepared in the background',
  'in-flight': 'already in flight',
  fresh: 'computed on request',
};

// What the page asks of a browser, and no more. The lists record what the page did with it.
const threads = [],
  frames = [],
  exported = [],
  links = [],
  started = [];
globalThis.window = globalThis;
globalThis.requestAnimationFrame = (callback) => frames.push(callback);
globalThis.cancelAnimationFrame = () => {};
globalThis.Worker = class {
  onmessage = null;
  onerror = null;
  onmessageerror = null;
  #thread;
  constructor(url, options) {
    assert.equal(options?.type, 'module');
    assert.equal(fileURLToPath(url), join(site, 'worker.js'), 'the page starts its own Worker');
    started.push('worker');
    this.#thread = new Thread(new URL('./crossing_mission_page_worker.mjs', import.meta.url), {
      workerData: { bundle: fileURLToPath(url) },
    });
    this.#thread.on('message', (data) => this.onmessage?.({ data }));
    this.#thread.on('error', (error) => this.onerror?.(error));
    this.#thread.on('messageerror', (error) => this.onmessageerror?.(error));
    threads.push(this.#thread);
  }
  postMessage(message) {
    this.#thread.postMessage(message);
  }
  terminate() {
    return this.#thread.terminate();
  }
};
// The page asks its server for the checkout's incident hold before it starts anything.
// Answer as a static server at the repository root would: the file, or a plain 404.
globalThis.fetch = async (url) => {
  assert.equal(url, '../verification/safety-hold.json');
  started.push('hold');
  const hold = join(root, 'dist/verification/safety-hold.json');
  return existsSync(hold) ? new Response(readFileSync(hold)) : new Response('', { status: 404 });
};
URL.createObjectURL = (blob) => `blob:check/${exported.push(blob)}`;
URL.revokeObjectURL = () => {};

/** One animation frame: everything the page has asked to draw since the last one. */
const draw = () => {
  for (const callback of frames.splice(0)) callback();
};
const macrotask = () => new Promise((done) => setImmediate(done));

/** Visit the page: a new document, a new evaluation of `app.js` and so a new Worker. */
async function openPage(name, { prepare = true } = {}) {
  const document = createFakeDocument(readFileSync(join(site, 'index.html'), 'utf8'));
  // The page saves a file by clicking a link it makes. Keep the links to read the file names.
  const { createElement } = document;
  document.createElement = (tag) => {
    const node = createElement(tag);
    if (tag === 'a') links.push(node);
    return node;
  };
  globalThis.document = document;
  delete globalThis.missionApp;
  started.length = 0;
  // A query gives each page its own evaluation of the bundle, as each visit to the page has.
  await import(`${pathToFileURL(join(site, 'app.js')).href}?page=${name}`);
  const app = globalThis.missionApp;
  const at = (id) => document.getElementById(id);
  const text = (id) => textOf(at(id));
  assert.equal(await app.ready, true, `the page starts: ${text('notice')}`);
  assert.deepEqual(started, ['hold', 'worker'], 'the hold is read before the one Worker starts');
  const state = () => app.client.state;
  const item = (order) => state().menu.find((entry) => entry.order === order);
  const card = (order) => at('orders').children.find((node) => node.dataset.order === order);

  // A forecast takes seconds of CPU. Say where each one stands, as the page does.
  const printed = new Map();
  app.client.subscribe((current) => {
    if (current.menu.every((entry) => entry.ticks === 0)) printed.clear();
    for (const entry of current.menu) {
      const mark = Math.floor(entry.ticks / 25);
      if (mark > (printed.get(entry.order) ?? 0)) {
        printed.set(entry.order, mark);
        console.log(`  ${name}: ${entry.order} at tick ${current.tick + entry.ticks}`);
      }
    }
  });

  /** The first published state that satisfies `predicate`, once the page has drawn it.
   * Fails when the page publishes nothing for longer than any tick of a forecast takes. */
  const when = (predicate, what) =>
    new Promise((done, fail) => {
      let stop = () => {},
        timer;
      const end = (settle, value) => {
        clearTimeout(timer);
        stop();
        settle(value);
      };
      const quiet = () => {
        draw();
        end(
          fail,
          Error(
            `Nothing changed for ${QUIET_SECONDS} s while waiting for ${what}: ` +
              `status "${text('status')}", notice "${text('notice')}".`,
          ),
        );
      };
      const check = (current) => {
        if (current.phase === 'failed') return end(fail, Error(`${what}: ${current.error}`));
        if (predicate(current)) return end(done, current);
        clearTimeout(timer);
        timer = setTimeout(quiet, QUIET_SECONDS * 1000);
      };
      stop = app.client.subscribe(check);
      check(state());
    }).then(async (current) => {
      // The control that caused the change finishes in microtasks; then a frame is drawn.
      await macrotask();
      draw();
      return current;
    });
  /** One spell of work that holds the mission busy, such as a new mission or a loaded save.
   * Call it in the same task as the control that starts the work. */
  const settled = async (what) => {
    await when((current) => current.busy, `${what} to start`);
    return when((current) => !current.busy, what);
  };
  /** Use a control as a visitor can: on the frame last drawn, and only while it is enabled. */
  const use = (node, what, type, change = () => {}) => {
    assert.ok(node && !node.disabled, `${what} can be used`);
    change(node);
    node.dispatch(type);
  };
  const page = {
    app,
    at,
    text,
    state,
    item,
    card,
    when,
    settled,
    draw,
    press(id, type = 'click', change) {
      draw();
      use(at(id), id, type, change);
    },
    choose(order) {
      draw();
      use(card(order), order, 'click');
    },
    /** Move the view to the last tick of the forecast or the turn that it shows. */
    scrubToEnd() {
      page.press('scrub', 'input', (node) => (node.value = node.max));
      draw();
    },
  };

  // Without WebGPU the page says so and carries on as text.
  await when((current) => current.phase === 'choosing', 'the opening boundary');
  assert.equal(app.view, null);
  assert.equal(at('world').hidden, true);
  assert.equal(at('view-key').hidden, true, 'no key or gestures for a view that is not there');
  assert.equal(
    text('notice'),
    'No 3D view: This browser has no WebGPU. The mission still plays as text.',
  );
  if (!prepare) {
    // Untick the option, then begin again so that nothing has been forecast ahead.
    page.press('prepare', 'change', (node) => (node.checked = false));
    await when((current) => current.prepare === false, 'background forecasts to stop');
    page.press('restart');
    await settled('a new mission');
    assert.equal(state().prepare, false);
    assert.equal(at('prepare').checked, false);
    assert.ok(state().menu.every((entry) => entry.ticks === 0));
    // No card promises a background forecast while those are off.
    for (const entry of state().menu.filter((each) => each.legal))
      assert.ok(textOf(card(entry.order)).endsWith('Forecast on request'), entry.order);
  }
  return page;
}

/** Choose an order and read its forecast. Nothing is committed. */
async function forecast(page, order, path) {
  const from = page.state().tick,
    turnsUsed = page.state().orders.length;
  page.choose(order);
  const ready = await page.when(
    (current) => current.phase === 'ready' && current.selected?.order === order,
    `the forecast of ${order}`,
  );
  const { selected } = ready,
    { frames: motion, verdict, events, work } = selected.forecast;
  assert.equal(selected.path, path, `${order} is answered from the ${path} path`);
  assert.deepEqual(
    motion.map((frame) => frame.tick),
    Array.from({ length: TURN }, (_, index) => from + index + 1),
  );
  // A forecast spends no turn: the committed boundary is where it was.
  assert.equal(ready.tick, from);
  assert.equal(ready.orders.length, turnsUsed);
  assert.equal(ready.mission.turnsUsed, turnsUsed);
  assert.equal(page.text('status'), 'Forecast ready · commit it or choose another order');
  assert.match(page.text('forecast-verdict'), /^If committed: /);
  assert.ok(
    page
      .text('forecast-timing')
      .endsWith(` · ${PATH_TEXT[path]} · ${work.toLocaleString('en-US')} work units`),
    page.text('forecast-timing'),
  );
  assert.equal(page.at('progress').hidden, true);
  // The predicted motion is on show to its last tick before anything is committed.
  page.scrubToEnd();
  assert.equal(page.text('view-label'), 'FORECAST · NOT COMMITTED');
  assert.equal(page.text('tick-label'), `TICK ${from + TURN}`);
  assert.equal(page.at('commit').disabled, false);
  return { order, path, work, verdict, events, motion };
}

/** Commit the forecast on show. The turn that is published must be that forecast. */
async function commit(page, predicted) {
  const from = page.state().tick;
  page.press('commit');
  const after = await page.when(
    (current) => current.tick === from + TURN && !current.busy,
    `the commit of ${predicted.order}`,
  );
  const turn = after.turns.at(-1),
    last = turn.frames.at(-1);
  assert.deepEqual(
    { order: turn.order, verdict: turn.verdict, events: turn.events, work: turn.work },
    {
      order: predicted.order,
      verdict: predicted.verdict,
      events: predicted.events,
      work: predicted.work,
    },
    'the committed turn is the forecast',
  );
  assert.equal(turn.ticks, TURN);
  assert.equal(turn.frames, predicted.motion, 'the committed turn replays the forecast shown');
  assert.deepEqual(after.mission, predicted.verdict);
  assert.equal(after.orders.at(-1), predicted.order);
  // The world the commit published is where the forecast's motion ended.
  assert.equal(last.tick, after.tick);
  assert.equal(last.joint, after.scene.joint);
  for (const { id, center, orientation } of last.bodies) {
    const body = after.scene.bodies.find((entry) => entry.id === id);
    assert.deepEqual(
      { center: body.center, orientation: body.orientation },
      { center, orientation },
      `${id} rests where the forecast left it`,
    );
  }
  assert.equal(page.text('view-label'), `TURN ${after.orders.length} · COMMITTED`);
  page.scrubToEnd();
  assert.equal(page.text('tick-label'), `TICK ${after.tick}`);
  return after;
}

/** Press export and read the file the page offers. */
async function exportSave(page) {
  const offered = exported.length;
  page.press('save');
  await macrotask();
  assert.equal(exported.length, offered + 1, 'the page offered one file');
  assert.equal(
    links.at(-1).download,
    `crossing-mission-turn-${page.state().mission.turnsUsed}.json`,
  );
  const saved = await exported.at(-1).text();
  assert.equal(saved, page.app.client.exportSave());
  return saved;
}

/** Give the page a save file through its file input and wait until it has dealt with it. */
function loadSave(page, saved) {
  page.press('load', 'change', (node) => {
    node.files = [{ size: Buffer.byteLength(saved), text: async () => saved }];
  });
  return page.settled('the save file');
}

try {
  const fixture = JSON.parse(
    readFileSync(join(root, 'engine/test-support/fixtures/crossing-mission-v2.json'), 'utf8'),
  ).expected;
  assert.equal(summary.v8, fixture.v8, 'The frozen mission hashes hold on the pinned V8 only.');
  await buildCrossingMission(site);
  summary.bundles = Object.fromEntries(
    ['app.js', 'worker.js', 'index.html', 'style.css'].map((file) => [
      file,
      hash(readFileSync(join(site, file))),
    ]),
  );
  const { digestFrozen3D: digest } = await loadCatalogue(folder);
  /** The ended mission, exported by the page, against the fixture's final save and verdict. */
  const finish = async (name, page, turns) => {
    const end = page.state(),
      saved = await exportSave(page),
      save = JSON.parse(saved);
    assert.equal(end.phase, 'over');
    assert.deepEqual(end.mission, ends[name]);
    assert.deepEqual(
      save.orders,
      turns.map((turn) => turn.order),
    );
    assert.equal(save.world.tick, turns.length * TURN);
    const finalSHA256 = digest({ save, mission: end.mission });
    summary.cases[name] = {
      turns: turns.map(({ order, path, work, events }) => ({ order, path, work, events })),
      mission: end.mission,
      finalSHA256,
    };
    assert.equal(finalSHA256, fixture.cases[name].finalSHA256, `${name}: final save and verdict`);
    assert.equal(page.at('verdict').hidden, false);
    assert.equal(page.text('orders'), 'The mission is over. Start a new one or load a save.');
    assert.equal(page.text('forecast-title'), 'No further orders.');
    assert.ok(page.at('commit').disabled && page.at('cancel').disabled);
    console.log(`${name}: ${end.mission.status} (${end.mission.reason}), final save matches`);
    return saved;
  };

  // Victory, with each order forecast in the background before it is chosen.
  let page = await openPage('victory');
  const opening = JSON.parse(await exportSave(page));
  assert.deepEqual(opening.orders, []);
  assert.equal(opening.world.rules, fixture.rules);
  assert.equal(digest(opening.world), fixture.initialSHA256, 'the opening world');
  summary.rules = opening.world.rules;
  summary.initialSHA256 = fixture.initialSHA256;
  assert.equal(page.text('objective'), 'Get the heavy unit safely onto the far bank in two turns.');
  assert.equal(page.text('status'), 'Your move · turn 1 of 2');
  assert.equal(page.text('turn'), 'Turn 1 of 2 · tick 0');
  assert.equal(page.text('view-label'), 'COMMITTED WORLD');
  assert.equal(page.text('joint'), 'Joint not reinforced · strength 135');
  assert.equal(page.card('reinforce-and-cross').disabled, true);
  assert.ok(textOf(page.card('reinforce-and-cross')).endsWith(OUT_OF_REACH));
  assert.deepEqual(
    page
      .state()
      .menu.filter((entry) => entry.likely)
      .map((entry) => entry.order),
    ['move-engineer', 'advance-together'],
  );
  await page.when(() => page.item('move-engineer').state === 'ready', 'the prepared approach');
  assert.ok(textOf(page.card('move-engineer')).endsWith('Forecast ready'));
  let first = await forecast(page, 'move-engineer', 'prepared');
  assert.deepEqual(first.verdict, active);
  assert.deepEqual(first.events, approach);
  assert.equal(
    page.text('forecast-verdict'),
    'If committed: The mission continues with 1 turn left.',
  );
  await commit(page, first);
  assert.equal(page.text('turn'), 'Turn 2 of 2 · tick 250');
  for (const order of ['move-engineer', 'advance-together']) {
    assert.equal(page.card(order).disabled, true);
    assert.ok(textOf(page.card(order)).endsWith(ALREADY_THERE));
  }
  await page.when(() => page.item('reinforce-and-cross').state === 'ready', 'the prepared win');
  let second = await forecast(page, 'reinforce-and-cross', 'prepared');
  assert.deepEqual(second.events, { ...quiet, arrival: 491, braked: 492 });
  assert.equal(
    page.text('forecast-verdict'),
    'If committed: Mission won: the heavy unit stands on the far bank from tick 491.',
  );
  assert.ok(
    page
      .text('forecast-events')
      .startsWith('Tick 251: the engineer reinforces the joint to strength 500. '),
    page.text('forecast-events'),
  );
  assert.equal(page.text('joint'), 'Joint reinforced · strength 500');
  await commit(page, second);
  assert.equal(page.text('status'), 'Mission won');
  assert.equal(page.text('joint'), 'Joint reinforced · strength 500');
  assert.equal(
    page.text('verdict'),
    'Mission won: the heavy unit stands on the far bank from tick 491.',
  );
  // Either committed turn can be watched again.
  const [approachRow, winRow] = page.at('log').children;
  assert.equal(approachRow.children[0].textContent, 'Turn 1 · Move engineer · mission continues');
  assert.equal(winRow.children[0].textContent, 'Turn 2 · Reinforce and cross · mission won');
  approachRow.children.find((node) => node.dataset.turn === '0').click();
  await macrotask();
  page.scrubToEnd();
  assert.equal(page.text('view-label'), 'TURN 1 · COMMITTED');
  assert.equal(page.text('tick-label'), 'TICK 250');
  assert.equal(page.text('joint'), 'Joint not reinforced · strength 135');
  await finish('victory', page, [first, second]);
  await page.app.close();

  // Early collapse, computed on request, stopped part-way and resumed.
  page = await openPage('earlyCollapse', { prepare: false });
  page.choose('advance-together');
  await page.when(
    (current) => current.selected?.order === 'advance-together' && current.selected.ticks >= 40,
    'the rush forecast to be under way',
  );
  assert.equal(page.text('status'), 'Forecasting Advance together…');
  assert.equal(page.text('view-label'), 'FORECASTING · NOT COMMITTED');
  assert.equal(page.at('progress').hidden, false);
  assert.equal(page.at('progress').max, TURN);
  // The tick count is beside the bar; the forecast's live region waits for the verdict.
  assert.match(page.text('forecast-progress'), /^Forecasting tick \d+ of 250…$/);
  assert.equal(page.text('forecast-verdict'), '');
  assert.equal(page.text('cancel'), 'Cancel forecast');
  assert.equal(page.at('commit').disabled, true);
  page.press('cancel');
  const stopped = await page.when(
    (current) => current.phase === 'choosing' && page.item('advance-together').state === 'paused',
    'the forecast to stop',
  );
  assert.equal(stopped.tick, 0);
  // The card follows the Worker's answer, and nothing else is being forecast.
  const kept = page.item('advance-together').ticks;
  assert.ok(kept >= 40 && kept < TURN, `stopped at tick ${kept}`);
  assert.ok(
    textOf(page.card('advance-together')).endsWith(
      `Stopped at tick ${kept} of 250; choose it to resume`,
    ),
    textOf(page.card('advance-together')),
  );
  assert.equal(page.text('view-label'), 'COMMITTED WORLD');
  first = await forecast(page, 'advance-together', 'in-flight');
  assert.deepEqual(first.verdict, ends.earlyCollapse);
  assert.deepEqual(first.events, { ...approach, fracture: 95 });
  assert.equal(page.text('joint'), 'Joint broken');
  await commit(page, first);
  assert.equal(page.text('status'), 'Mission lost');
  assert.equal(
    page.text('verdict'),
    'Mission lost: the deck fractured under the heavy unit on tick 95.',
  );
  assert.equal(page.text('turn'), 'Ended after turn 1 of 2 · tick 250');
  await finish('earlyCollapse', page, [first]);
  summary.cases.earlyCollapse.stoppedAtTick = kept;
  await page.app.close();

  // Delayed collapse, with the turn-one save carried to a second page and Worker.
  page = await openPage('delayedCollapse', { prepare: false });
  first = await forecast(page, 'move-engineer', 'fresh');
  assert.deepEqual(first.verdict, active);
  assert.deepEqual(first.events, approach);
  await commit(page, first);
  const boundary = await exportSave(page);
  await page.app.close();
  page = await openPage('delayedCollapse-resumed', { prepare: false });
  await loadSave(page, boundary);
  assert.equal(page.state().tick, TURN);
  assert.deepEqual(page.state().mission, active);
  assert.equal(page.text('notice'), 'Loaded a save at tick 250.');
  assert.equal(page.text('log'), 'Turn 1 · Move engineer · restored from the save');
  assert.equal(page.text('turn'), 'Turn 2 of 2 · tick 250');
  assert.equal(page.card('move-engineer').disabled, true);
  assert.equal(await exportSave(page), boundary, 'the save reloads to the same boundary');
  second = await forecast(page, 'cross', 'fresh');
  assert.deepEqual(second.verdict, ends.delayedCollapse);
  assert.deepEqual(second.events, { ...quiet, fracture: 345 });
  await commit(page, second);
  assert.equal(page.text('joint'), 'Joint broken');
  assert.equal(
    page.text('verdict'),
    'Mission lost: the deck fractured under the heavy unit on tick 345.',
  );
  await finish('delayedCollapse', page, [first, second]);
  await page.app.close();

  // Deadline, then what the page does with a broken save and with its own ended save.
  page = await openPage('deadline');
  await page.when(() => page.item('move-engineer').state === 'ready', 'the prepared approach');
  first = await forecast(page, 'move-engineer', 'prepared');
  await commit(page, first);
  // Hold is not forecast ahead, and it takes the Worker's turn from those that are.
  second = await forecast(page, 'hold', 'fresh');
  assert.deepEqual(second.verdict, ends.deadline);
  assert.deepEqual(second.events, quiet);
  assert.equal(page.text('forecast-events'), 'No joint, bank or brake events in this turn.');
  await commit(page, second);
  assert.equal(page.text('joint'), 'Joint not reinforced · strength 135');
  assert.ok(page.text('verdict').startsWith('Mission lost on the deadline: '));
  const ended = await finish('deadline', page, [first, second]);
  // A save that fits no turn boundary is refused, and the mission on the page stays.
  await loadSave(page, JSON.stringify({ ...JSON.parse(ended), orders: ['move-engineer'] }));
  assert.equal(
    page.text('notice'),
    'Save rejected: Expected a crossing mission save at a committed turn boundary. ' +
      'The current mission is unchanged.',
  );
  assert.deepEqual(page.state().mission, ends.deadline);
  assert.equal(await exportSave(page), ended);
  // The ended mission's own save reloads as ended, with the same verdict.
  await loadSave(page, ended);
  assert.equal(page.text('notice'), 'Loaded a save at tick 500.');
  assert.equal(page.state().phase, 'over');
  assert.equal(page.text('status'), 'Mission lost');
  assert.equal(
    page.text('log'),
    'Turn 1 · Move engineer · restored from the save Turn 2 · Hold · restored from the save',
  );
  assert.equal(
    digest({ save: JSON.parse(await exportSave(page)), mission: page.state().mission }),
    fixture.cases.deadline.finalSHA256,
    'an ended save reloads to the same save and verdict',
  );
  page.press('restart');
  await page.settled('a new mission');
  assert.equal(page.state().phase, 'choosing');
  assert.equal(
    digest(JSON.parse(await exportSave(page)).world),
    fixture.initialSHA256,
    'a new mission opens on the frozen world',
  );
  await page.app.close();

  assert.deepEqual(Object.keys(summary.cases), Object.keys(fixture.cases));
  const usage = process.cpuUsage();
  summary.processCpuSeconds = (usage.user + usage.system) / 1e6;
  summary.workUnits = Object.values(summary.cases)
    .flatMap((entry) => entry.turns)
    .reduce((total, turn) => total + turn.work, 0);
  summary.status = 'complete';
  console.log(
    'Crossing mission page matches the frozen fixture:',
    Object.keys(summary.cases).join(', '),
  );
  console.log(
    `Committed forecasts: ${summary.workUnits} work units. Process CPU: ${summary.processCpuSeconds.toFixed(1)} s.`,
  );
} catch (error) {
  summary.status = 'failed';
  summary.error = String(error);
  process.exitCode = 1;
  console.error(error);
} finally {
  writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  await Promise.all(threads.map((thread) => thread.terminate()));
}
