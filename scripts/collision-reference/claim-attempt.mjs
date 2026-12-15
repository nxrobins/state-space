// Every runner claims its own live Job before loading physics or profilers.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { ROOT } from './packet.mjs';

export function claimAttempt(label) {
  if (process.argv.length !== 3) throw Error('Private fixed ' + label + ' invocation required');
  const attempt = resolve(process.argv[2]);
  const review = JSON.parse(readFileSync(join(attempt, '../review.json'), 'utf8'));
  const python = Object.keys(review.binaries).find((p) => /[\\/]python\.exe$/i.test(p));
  if (!python) throw Error('Missing reviewed Python identity');
  const attested = JSON.parse(
    execFileSync(
      python,
      ['-I', '-B', join(ROOT, 'scripts/collision_cpu_leaf.py'), '--claim-node', attempt],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    ),
  );

  return { attempt, attested };
}
