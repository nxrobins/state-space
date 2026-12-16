import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { trackBrowser } from '../scripts/verification_browser.mjs';

function browserFixture() {
  const child = new EventEmitter(),
    logs = [];
  child.exitCode = child.signalCode = null;
  const exit = () => {
    child.exitCode = 0;
    child.emit('exit', 0, null);
    child.emit('close', 0, null);
  };
  let removed = 0;
  const shutdown = trackBrowser(child, (entry) => logs.push(structuredClone(entry)));
  const close = (cdp) =>
    shutdown(cdp, async () => {
      removed++;
    });
  return { child, logs, exit, close, shutdown, removed: () => removed };
}

test('graceful exit during CDP close is recorded once, even on transport disconnect', async () => {
  const f = browserFixture();
  const cdp = {
    async call(method) {
      assert.equal(method, 'Browser.close');
      f.exit();
      throw Error('disconnected');
    },
    fail() {},
    socket: { close() {} },
  };
  await f.close(cdp);
  await f.close(cdp);
  assert.equal(f.removed(), 1);
  assert.equal(f.logs.length, 1);
  const [trace] = f.logs;
  assert.equal(trace.cdp.result, 'error');
  assert.equal(trace.exit.code, 0);
  assert.equal(trace.close.code, 0);
  assert.equal(trace.kill, undefined);
  assert.equal(trace.profile, 'removed');
});

test('one spawn-time observer catches an exit delivered inside kill', async () => {
  const f = browserFixture();
  f.child.kill = () => {
    f.exit();
    return true;
  };
  await f.close();
  assert.equal(f.removed(), 1);
  const [trace] = f.logs;
  assert.equal(trace.graceful.result, 'timeout');
  assert.equal(trace.graceful.limitMs, 250);
  assert.equal(trace.kill.accepted, true);
  assert.equal(trace.forced.result, 'ok');
  assert.equal(trace.forced.limitMs, 500);
  assert.equal(f.child.listenerCount('exit'), 0);
});

test('accepted and refused kills without timely exit both retain the profile and fail permanently', async () => {
  for (const accepted of [true, false]) {
    const f = browserFixture();
    f.child.kill = () => accepted;
    await assert.rejects(f.close(), /Browser exit deadline/);
    f.exit();
    await assert.rejects(f.close(), /Browser exit deadline/);
    assert.equal(f.removed(), 0);
    const [trace, lateExit, lateClose] = f.logs;
    assert.equal(trace.kill.accepted, accepted);
    assert.equal(trace.forced.result, 'timeout');
    assert.ok(trace.forced.overrunMs >= 0);
    assert.equal(trace.profile, 'retained');
    assert.equal(trace.exit, undefined);
    assert.equal(lateExit.exit.code, 0);
    assert.equal(lateClose.close.code, 0);
  }
});

test('a thrown kill and an unconfirmed exit cannot remove the owned profile', async () => {
  const f = browserFixture();
  f.child.kill = () => {
    throw Object.assign(Error('failed kill'), { code: 'EPERM' });
  };
  await assert.rejects(f.close(), /failed kill/);
  assert.equal(f.logs[0].kill.error, 'EPERM');
  assert.equal(f.removed(), 0);
  const other = browserFixture();
  other.child.emit('exit', 0, null);
  await assert.rejects(other.close(), /did not exit/);
  assert.equal(other.removed(), 0);
});

test('cleanup failure stays distinct from confirmed child exit', async () => {
  const f = browserFixture();
  f.exit();
  await assert.rejects(
    f.shutdown(undefined, async () => {
      throw Error('locked profile');
    }),
    /locked profile/,
  );
  const [trace] = f.logs;
  assert.equal(trace.cleanup.result, 'error');
  assert.equal(trace.cleanup.limitMs, 1000);
  assert.equal(trace.profile, 'unconfirmed');
  assert.equal(trace.exit.code, 0);
});

test('an overdue exit delivered before its timer callback still misses the deadline', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const f = browserFixture();
  f.child.kill = () => {
    queueMicrotask(() => {
      now += 501;
      f.exit();
    });
    return true;
  };
  await assert.rejects(f.close(), /Browser exit deadline/);
  assert.equal(f.logs[0].forced.overrunMs, 1);
  assert.equal(f.removed(), 0);
});
