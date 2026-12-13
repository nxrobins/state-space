import { createHash } from 'node:crypto';

/** Compare serialized outputs between hosted revisions. Keep the independent
 * expectations in each test, since these hashes only show whether outputs differ. */
export function recordComparison(scenario: string, value: unknown): void {
  if (scenario.startsWith('chunks-')) {
    const text = JSON.stringify(value);
    for (let offset = 0; offset < text.length; offset += 2000)
      console.info('Chunk probe', scenario, offset, text.slice(offset, offset + 2000));
  }
  const digest = createHash('sha256').update(JSON.stringify(value)).digest('hex');
  console.info('State Space comparison', scenario, digest);
}
