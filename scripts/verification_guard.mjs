import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonInterpreter } from '../engine/test-support/python-interpreter.mjs';
export const SAFETY_HOLD = new URL('../dist/verification/safety-hold.json', import.meta.url);
const HOLD_PATH = 'dist/verification/safety-hold.json';
/** One spelling per directory: links resolved, and case folded where the file system
 * ignores it. path.resolve alone would let a checkout fail to recognise itself. */
function canonical(path) {
  let real = resolve(path);
  try {
    real = realpathSync.native(real);
  } catch {
    /* a pruned worktree has no directory to resolve */
  }
  return process.platform === 'win32' || process.platform === 'darwin' ? real.toLowerCase() : real;
}
/** Hold paths of every other worktree of this repository, read from Git's own records
 * without running git. An unreadable record is skipped: a pruned worktree has no hold. */
export function otherWorktreeHolds(root = fileURLToPath(new URL('../', import.meta.url))) {
  const holds = [];
  try {
    root = resolve(root);
    const git = join(root, '.git');
    let common = git;
    if (statSync(git).isFile()) {
      const text = readFileSync(git, 'utf8').trim();
      if (!text.startsWith('gitdir:')) return holds;
      const linked = resolve(root, text.slice(7).trim()),
        pointer = join(linked, 'commondir');
      common = existsSync(pointer) ? resolve(linked, readFileSync(pointer, 'utf8').trim()) : linked;
    }
    const checkouts = [dirname(common)];
    const records = join(common, 'worktrees');
    if (existsSync(records))
      for (const name of readdirSync(records).sort()) {
        try {
          checkouts.push(
            dirname(resolve(readFileSync(join(records, name, 'gitdir'), 'utf8').trim())),
          );
        } catch {
          /* pruned or unreadable worktree record */
        }
      }
    const seen = new Set([canonical(root)]);
    for (const checkout of checkouts) {
      const key = canonical(checkout);
      if (seen.has(key)) continue;
      seen.add(key);
      holds.push(join(checkout, HOLD_PATH));
    }
  } catch {
    /* not a Git checkout: there are no other worktrees to honor */
  }
  return holds;
}
/** Refuse while an incident hold blocks runtime work. Unsupervised workload entry
 * points (benchmarks, direct verifiers) call this before doing anything else. A hold in
 * any other worktree of this repository blocks too, unless it says blockRecovery: false. */
export function assertRuntimeNotBlocked(
  hold = SAFETY_HOLD,
  others = hold === SAFETY_HOLD ? otherWorktreeHolds() : [],
) {
  for (const other of others) {
    if (!existsSync(other)) continue;
    let released = false;
    try {
      released = JSON.parse(readFileSync(other, 'utf8'))?.blockRecovery === false;
    } catch {
      released = false; // A damaged hold fails closed.
    }
    if (!released)
      throw Error(
        `Runtime verification remains blocked: another checkout holds an unresolved incident (${other})`,
      );
  }
  const directory = process.env.STATE_SPACE_HOST_STATE_DIR;
  if (directory !== undefined) {
    if (!isAbsolute(directory)) throw Error('Host incident directory must be an absolute path');
    const state = JSON.parse(readFileSync(join(directory, 'safety-hold.json'), 'utf8'));
    if (state?.blockRecovery !== false)
      throw Error('Host verification is blocked pending incident review');
  }
  if (!existsSync(hold)) return;
  let state;
  try {
    state = JSON.parse(readFileSync(hold, 'utf8'));
  } catch {
    state = null; // A damaged hold fails closed.
  }
  if (
    !state ||
    typeof state !== 'object' ||
    Array.isArray(state) ||
    (Object.hasOwn(state, 'blockRecovery') && state.blockRecovery !== false)
  )
    throw Error('Runtime verification remains blocked pending incident review');
}
/** The job variable is a claim any shell can make. On Windows the supervisor's workload runs
 * in a named Job object and a child process inherits membership, so a short Python child can
 * confirm it. POSIX containment has no name to look up, so the claim is accepted there. */
export function liveJob() {
  if (!process.env.STATE_SPACE_VERIFICATION_JOB) return false;
  if (process.platform !== 'win32') return true;
  const check = spawnSync(pythonInterpreter(), ['-B', '-m', 'scripts.verification_job'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    windowsHide: true,
    timeout: 15000,
  });
  return check.status === 0;
}
/** All entry points share one OS lease and one bounded descendant process tree. */
export async function guardNode(kind, timeout = 600) {
  assertRuntimeNotBlocked();
  if (liveJob()) return;
  const child = spawn(
    pythonInterpreter(),
    [
      '-m',
      'scripts.verification_guard',
      '--kind',
      kind,
      '--timeout',
      String(timeout),
      '--',
      process.execPath,
      ...process.argv.slice(1),
    ],
    { stdio: 'inherit', windowsHide: true },
  );
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
  process.exit(code);
}
export const verificationYield = () =>
  new Promise((resolve) =>
    setTimeout(resolve, Number(process.env.STATE_SPACE_VERIFY_YIELD_MS ?? 5)),
  );
