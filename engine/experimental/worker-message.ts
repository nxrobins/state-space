/** Each protocol validates incoming channels and sequences separately. */
export function messageFor<P extends string>(protocol: P) {
  return function message(channel: string, seq: number, kind: string, payload: unknown) {
    return { protocol, channel, seq, kind, payload };
  };
}
