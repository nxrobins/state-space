import { createHash } from 'node:crypto';
import { afterAll } from 'vitest';

export function compareSessionValues(suite: string) {
  const sequence = createHash('sha256');
  const rows = new Map<string, { count: number; hash: ReturnType<typeof createHash> }>();
  afterAll(() => {
    for (const [key, { count, hash }] of rows) {
      console.info('Session site', suite, key, count, hash.digest('hex'));
    }
    console.info('State Space comparison', 'session-trace-' + suite, sequence.digest('hex'));
  });
  return function traceSession<T>(key: string, value: T): T {
    const row = rows.get(key) ?? { count: 0, hash: createHash('sha256') };
    const data = JSON.stringify([key, value], (_, part) =>
      typeof part === 'bigint' ? { bigint: String(part) } : part,
    );
    row.hash.update(data);
    row.count++;
    rows.set(key, row);
    sequence.update(data);
    return value;
  };
}
