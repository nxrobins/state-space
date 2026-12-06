/** Runs the mission page's built Worker bundle in a Node worker thread for the CPU check.
 * The bundle is written for a browser Worker scope, so this supplies what it uses of one:
 * `self`, messages held back until the bundle has evaluated, and a task per posted message. */
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

/** A browser queues each message posted to a port as a task of its own, so a Worker that
 * queues its next slice of work through a MessageChannel reads what the page sent between
 * slices. Node drains a port's own messages first, at least a thousand at a time, and would
 * hold a cancel or a new choice back for the length of a forecast. This channel gives every
 * message its own turn of the event loop. */
class TaskChannel {
  constructor() {
    const port = () => ({
      onmessage: null,
      closed: false,
      peer: null,
      postMessage(message) {
        const to = this.peer,
          data = structuredClone(message);
        setImmediate(() => !to.closed && to.onmessage?.({ data }));
      },
      close() {
        this.closed = true;
      },
    });
    this.port1 = port();
    this.port2 = port();
    this.port1.peer = this.port2;
    this.port2.peer = this.port1;
  }
}

const scope = { onmessage: null, postMessage: (message) => parentPort.postMessage(message) };
Object.defineProperty(globalThis, 'self', { value: scope, configurable: true, writable: true });
Object.defineProperty(globalThis, 'MessageChannel', {
  value: TaskChannel,
  configurable: true,
  writable: true,
});
await import(pathToFileURL(workerData.bundle).href);
// A port queues its messages until the first listener is attached.
parentPort.on('message', (data) => scope.onmessage?.({ data }));
