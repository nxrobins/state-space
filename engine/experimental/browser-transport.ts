// The client owns the worker. Unsubscribing only removes this pair of callbacks.
export function browserTransport(worker: Worker, failureMessage: string) {
  return {
    send: (value: unknown) => worker.postMessage(value),
    close: () => worker.terminate(),
    subscribe(receive: (value: unknown) => void, failed: (error: Error) => void) {
      const message = (event: MessageEvent) => receive(event.data),
        error = () => failed(Error(failureMessage));
      worker.addEventListener('message', message);
      worker.addEventListener('error', error);
      worker.addEventListener('messageerror', error);
      return () => {
        worker.removeEventListener('message', message);
        worker.removeEventListener('error', error);
        worker.removeEventListener('messageerror', error);
      };
    },
  };
}
