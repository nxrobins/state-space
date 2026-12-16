// Mock-only transport regressions. Not executed while runtime review is pending.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installVerificationJournal } from '../examples/structural-cavern/verification-events.js';
import {
  Connection,
  validateRequest,
  visibleBrowser,
  withDeadline,
} from '../scripts/verification_browser.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertRuntimeNotBlocked, otherWorktreeHolds } from '../scripts/verification_guard.mjs';

test('only the fixed Windows forecast job adds a visible window', () => {
  const member = () => true;
  for (const kind of ['cpu', 'gpu', 'frames']) {
    assert.equal(visibleBrowser('win32', kind, 'headed', member), false);
    assert.throws(() => visibleBrowser('win32', kind, 'battlefield', member), /forecast/);
  }
  assert.equal(visibleBrowser('darwin', 'macos-qualification', 'headed', member), true);
  assert.equal(visibleBrowser('darwin', 'macos-qualification', undefined, member), false);
  assert.throws(
    () => visibleBrowser('win32', 'windows-forecast', 'battlefield', () => false),
    /live/,
  );
  assert.throws(() => visibleBrowser('win32', 'windows-forecast', undefined, member), /forecast/);
  assert.throws(
    () => visibleBrowser('linux', 'windows-forecast', 'battlefield', member),
    /Windows/,
  );
  assert.equal(visibleBrowser('win32', 'windows-forecast', 'battlefield', member), true);
});

test('the shared hold check blocks hard and damaged holds and allows a missing or released one', () => {
  const directory = mkdtempSync(join(tmpdir(), 'state-space-hold-'));
  try {
    const hold = (text) => {
      const path = join(directory, 'safety-hold.json');
      if (text !== undefined) writeFileSync(path, text);
      return pathToFileURL(path);
    };
    assert.doesNotThrow(() => assertRuntimeNotBlocked(hold()));
    for (const blocked of ['{"blockRecovery":true}', '{"blockRecovery":"yes"}', '[]', 'null', '{'])
      assert.throws(() => assertRuntimeNotBlocked(hold(blocked)), /remains blocked/, blocked);
    for (const allowed of ['{"blockRecovery":false}', '{"status":"reviewed"}'])
      assert.doesNotThrow(() => assertRuntimeNotBlocked(hold(allowed)), allowed);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a hold in another worktree of the repository blocks unless it is released', () => {
  const base = mkdtempSync(join(tmpdir(), 'state-space-worktrees-'));
  try {
    const main = join(base, 'main'),
      linked = join(base, 'linked'),
      record = join(main, '.git', 'worktrees', 'linked'),
      held = 'dist/verification/safety-hold.json';
    mkdirSync(record, { recursive: true });
    mkdirSync(join(main, '.git', 'worktrees', 'stale'));
    mkdirSync(join(linked, 'dist', 'verification'), { recursive: true });
    mkdirSync(join(main, 'dist', 'verification'), { recursive: true });
    writeFileSync(join(linked, '.git'), 'gitdir: ' + record.replaceAll('\\', '/') + '\n');
    writeFileSync(join(record, 'gitdir'), join(linked, '.git') + '\n');
    writeFileSync(join(record, 'commondir'), '../..\n');
    // Each checkout finds the other and never itself; a record with no gitdir is skipped.
    assert.deepEqual(otherWorktreeHolds(main), [join(linked, held)]);
    assert.deepEqual(otherWorktreeHolds(linked), [join(main, held)]);
    assert.deepEqual(otherWorktreeHolds(base), []);
    // A checkout recognises itself however its path is spelled.
    if (process.platform === 'win32') {
      assert.deepEqual(otherWorktreeHolds(main.toUpperCase()).length, 1);
      assert.ok(!otherWorktreeHolds(linked.toUpperCase()).some((path) => /linked/i.test(path)));
    }
    const own = pathToFileURL(join(main, held));
    assert.doesNotThrow(() => assertRuntimeNotBlocked(own, otherWorktreeHolds(main)));
    for (const text of ['{"blockRecovery":true}', '{"reason":"freeze"}', '{broken', 'null']) {
      writeFileSync(join(linked, held), text);
      assert.throws(
        () => assertRuntimeNotBlocked(own, otherWorktreeHolds(main)),
        /another checkout/,
        text,
      );
    }
    writeFileSync(join(linked, held), '{"blockRecovery":false}');
    assert.doesNotThrow(() => assertRuntimeNotBlocked(own, otherWorktreeHolds(main)));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('journal waits for durable acknowledgement and sends one request at a time', async () => {
  const savedFetch = globalThis.fetch,
    savedWindow = globalThis.window;
  globalThis.window = globalThis;
  const sends = [];
  let respond;
  globalThis.fetch = (_url, options) => {
    sends.push(JSON.parse(options.body));
    return new Promise((r) => {
      respond = r;
    });
  };
  try {
    const j = installVerificationJournal('/journal'),
      first = j.emit({ kind: 'first' }),
      second = j.emit({ kind: 'second' });
    assert.equal(sends.length, 1);
    respond({ ok: true, json: async () => ({ sequence: 1, sha256: 'a'.repeat(64) }) });
    await first;
    assert.equal(sends.length, 2);
    respond({ ok: true, json: async () => ({ sequence: 2, sha256: 'b'.repeat(64) }) });
    await second;
    await j.flush();
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.window = savedWindow;
    delete globalThis.__stateSpaceVerification;
  }
});

test('overflow rejects the entire pending queue and flush', async () => {
  const savedFetch = globalThis.fetch,
    savedWindow = globalThis.window;
  globalThis.window = globalThis;
  let release;
  globalThis.fetch = () =>
    new Promise((r) => {
      release = r;
    });
  try {
    const j = installVerificationJournal('/journal'),
      pending = [];
    for (let i = 0; i < 65; i++)
      pending.push(
        j.emit({ kind: 'frame', tick: i }).then(
          () => false,
          () => true,
        ),
      );
    assert.equal((await Promise.all(pending)).every(Boolean), true);
    await assert.rejects(j.flush(), /full/);
    assert.throws(() => j.check(), /full/);
    release({ ok: true, json: async () => ({ sequence: 1, sha256: 'a'.repeat(64) }) });
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.window = savedWindow;
    delete globalThis.__stateSpaceVerification;
  }
});

test('wrong acknowledgement cannot become success', async () => {
  const savedFetch = globalThis.fetch,
    savedWindow = globalThis.window;
  globalThis.window = globalThis;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ sequence: 2, sha256: 'a'.repeat(64) }),
  });
  try {
    const j = installVerificationJournal('/journal');
    await assert.rejects(j.emit({ kind: 'start' }), /acknowledgement/);
    await assert.rejects(j.flush(), /acknowledgement/);
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.window = savedWindow;
    delete globalThis.__stateSpaceVerification;
  }
});

test('persistent protocol refuses wrong IDs and unknown commands', () => {
  assert.throws(() => validateRequest({ id: 2, method: 'eval', params: {} }, 1));
  assert.throws(() => validateRequest({ id: 1, method: 'launchAnotherBrowser', params: {} }, 1));
  assert.equal(validateRequest({ id: 1, method: 'errors', params: {} }, 1).method, 'errors');
});

test('completed operations cancel their timeout instead of delaying helper exit', async () => {
  const originalSet = globalThis.setTimeout,
    originalClear = globalThis.clearTimeout;
  const token = {};
  let cleared;
  globalThis.setTimeout = () => token;
  globalThis.clearTimeout = (value) => {
    cleared = value;
  };
  try {
    assert.equal(await withDeadline(Promise.resolve('done'), 1000, 'deadline'), 'done');
    assert.equal(cleared, token);
  } finally {
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
});

function fakeSocket() {
  const handlers = new Map(),
    sent = [];
  return {
    sent,
    addEventListener(name, callback) {
      handlers.set(name, [...(handlers.get(name) ?? []), callback]);
    },
    send(text) {
      sent.push(JSON.parse(text));
    },
    emit(name, value) {
      for (const callback of handlers.get(name) ?? []) callback(value);
    },
  };
}

test('CDP disconnect rejects pending requests and notifies the idle command loop', async () => {
  const socket = fakeSocket(),
    connection = new Connection(socket);
  let failure;
  connection.onFailure = (error) => {
    failure = error;
  };
  const pending = connection.call('Runtime.evaluate', { expression: '0' });
  const rejected = assert.rejects(pending, /closed/);
  socket.emit('close', {});
  await rejected;
  assert.match(failure.message, /closed/);
  assert.equal(connection.pending.size, 0);
  await assert.rejects(connection.call('Browser.getVersion'), /closed/);
});

test('CDP rejects unknown response IDs and bounds retained errors by bytes', async () => {
  const socket = fakeSocket(),
    connection = new Connection(socket);
  const pending = connection.call('Browser.getVersion'),
    rejected = assert.rejects(pending, /response ID/);
  socket.emit('message', { data: JSON.stringify({ id: 2, result: {} }) });
  await rejected;
  const secondSocket = fakeSocket(),
    second = new Connection(secondSocket);
  secondSocket.emit('message', {
    data: JSON.stringify({
      method: 'Runtime.exceptionThrown',
      params: { exceptionDetails: { text: 'x'.repeat(1024 * 1024) } },
    }),
  });
  assert.match(second.fault.message, /buffer overflow/);
  assert.equal(second.errors.length, 0);
});

test('Node entry points honor the external host hold even when the checkout hold is absent', () => {
  const directory = mkdtempSync(join(tmpdir(), 'state-space-host-'));
  const previous = process.env.STATE_SPACE_HOST_STATE_DIR;
  try {
    process.env.STATE_SPACE_HOST_STATE_DIR = directory;
    const local = pathToFileURL(join(directory, 'absent-local.json'));
    assert.throws(() => assertRuntimeNotBlocked(local));
    for (const state of ['{}', 'null', '{"blockRecovery":true}', 'broken']) {
      writeFileSync(join(directory, 'safety-hold.json'), state);
      assert.throws(() => assertRuntimeNotBlocked(local));
    }
    writeFileSync(join(directory, 'safety-hold.json'), '{"blockRecovery":false}');
    assert.doesNotThrow(() => assertRuntimeNotBlocked(local));
  } finally {
    if (previous === undefined) delete process.env.STATE_SPACE_HOST_STATE_DIR;
    else process.env.STATE_SPACE_HOST_STATE_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});
