/** Handshake and shutdown can fail before a caller observes their promises. */
function signal() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}

/** The protocol decides when to drain work and when the endpoint is safe to dispose. */
export class WorkerLifecycle {
  private readonly handshake = signal();
  private shutdown?: ReturnType<typeof signal>;
  readonly ready = this.handshake.promise;
  readonly connected = this.handshake.resolve;
  error: string | null = null;
  closed = false;

  get closing() {
    return !!this.shutdown;
  }

  get stopped() {
    return !!this.error || this.closed;
  }

  status(connected: boolean, working: boolean) {
    if (this.error) return 'failed';
    if (this.closed) return 'closed';
    if (this.closing) return 'closing';
    if (!connected) return 'connecting';
    return working ? 'working' : 'ready';
  }

  close(drain: () => void) {
    if (!this.shutdown) {
      this.shutdown = signal();
      if (this.error) this.shutdown.reject(Error(this.error));
      else drain();
    }
    return this.shutdown.promise;
  }

  finishClose() {
    if (this.error) this.shutdown?.reject(Error(this.error));
    else this.shutdown?.resolve();
  }

  reject(error: Error) {
    this.handshake.reject(error);
    this.shutdown?.reject(error);
  }
}
