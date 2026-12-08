"""One captured child process tree with a real deadline, for a step inside a verification job.

``subprocess.run(command, capture_output=True, timeout=...)`` is not a deadline on Windows. It
stops the direct child and then reads the output pipes until every descendant that inherited
them has exited. ``npm.cmd`` is ``cmd.exe`` with ``node`` below it, so a hung ``node`` kept the
caller waiting with no limit. Here the output goes to files, which never block the caller, and
the deadline stops the whole tree:

* Windows: the step runs in its own Job object, nested in the supervisor's job when there is
  one. Closing it ends every process the step started, also after a normal exit.
* POSIX: the supervisor contains one process group, so a step must stay in it. The deadline
  ends the child and the descendants it has at that moment. The supervisor's group stop at
  the end of its job remains the bound for anything that escapes that walk.
"""
import os
from pathlib import Path
import subprocess
import time

KILL_GRACE_SECONDS = 10
# Per log, the supervisor's own bound for its child's output.
OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024
# How much of each log a result carries; the log file keeps the rest.
CAPTURE_LIMIT_BYTES = 1024 * 1024
# A nested job cannot raise the limits of the job around it, so this only bounds a step that
# runs outside a supervisor. 8 GiB is the supervisor's own limit for a GPU job.
STEP_MEMORY_BYTES = 8192 * 1024**2
CREATE_SUSPENDED = 0x4


class StepNotContained(RuntimeError):
    """The step's process tree could not be bounded or did not stop. Start nothing after it."""


def _wait(child, deadline, logs):
    """Return (exit code, None), or (None, reason) once the deadline or the output bound is passed."""
    ends = time.monotonic() + deadline
    while True:
        remaining = ends - time.monotonic()
        try:
            return child.wait(timeout=max(0, min(1, remaining))), None
        except subprocess.TimeoutExpired:
            if remaining <= 0:
                return None, f'Stopped at its {deadline:g} s deadline'
            if any(os.fstat(log.fileno()).st_size > OUTPUT_LIMIT_BYTES for log in logs):
                return None, 'Stopped: output exceeds its bound'


def _run_windows(command, cwd, env, out, err, deadline):
    from scripts.verification_guard import WindowsJob
    try:
        job = WindowsJob(STEP_MEMORY_BYTES, 0)
    except OSError as error:
        raise StepNotContained(f'Could not create a job for the step: {error}') from error
    child = None
    usage = {}
    try:
        try:
            child = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                     creationflags=CREATE_SUSPENDED)
        except OSError as error:
            return None, f'Could not start: {error}', usage
        try:
            job.assign_and_resume(child)
        except BaseException as error:
            child.kill()  # It may be suspended outside the job, where nothing else would end it.
            if isinstance(error, Exception):
                raise StepNotContained(f'Could not place the step in its job: {error}') from error
            raise
        code, reason = _wait(child, deadline, (out, err))
        try:
            statistics = job.statistics()
            usage = {'cpuSeconds': round(statistics['cpuSeconds'], 3),
                     'peakMemoryMiB': round(statistics['peakMemoryMiB'], 1)}
        except OSError:
            pass  # Accounting is evidence, not containment; the step's result stands without it.
        return code, reason, usage
    finally:
        try:
            # Ends the whole tree at the deadline, and any helper left behind by a normal exit.
            job.close()
        except OSError as error:
            raise StepNotContained(f'Could not stop the step: {error}') from error
        finally:
            if child is not None:
                try:
                    child.wait(timeout=KILL_GRACE_SECONDS)
                except subprocess.TimeoutExpired:
                    raise StepNotContained('The step was still running after its job was terminated') from None


def _stop_posix_tree(child):
    import psutil
    try:
        leader = psutil.Process(child.pid)
        tree = [leader, *leader.children(recursive=True)]
    except psutil.NoSuchProcess:
        tree = []
    for process in tree:
        try:
            process.kill()
        except psutil.NoSuchProcess:
            pass
    _, alive = psutil.wait_procs(tree, timeout=KILL_GRACE_SECONDS)
    try:
        child.wait(timeout=KILL_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        alive = [*alive, child]
    if alive:
        raise StepNotContained('The step was still running after it was killed')


def _run_posix(command, cwd, env, out, err, deadline):
    try:
        child = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err)
    except OSError as error:
        return None, f'Could not start: {error}', {}
    try:
        code, reason = _wait(child, deadline, (out, err))
    except BaseException:
        _stop_posix_tree(child)
        raise
    if code is None:
        _stop_posix_tree(child)
    return code, reason, {}


def _captured(path):
    """A log as text, keeping its end when it is longer than a result may carry."""
    size = path.stat().st_size
    with path.open('rb') as stream:
        stream.seek(max(0, size - CAPTURE_LIMIT_BYTES))
        text = stream.read().decode('utf-8', errors='replace').replace('\r\n', '\n')
    if size > CAPTURE_LIMIT_BYTES:
        return f'[{size - CAPTURE_LIMIT_BYTES} earlier bytes are in {path.name}]\n' + text
    return text


def run_step(command, *, cwd, deadline, stdout_log, stderr_log, env=None):
    """Run command to its exit or its deadline and return what it printed.

    The result has ``exitCode`` (None with an ``error`` when the step was stopped or could not
    start), ``stdout``, ``stderr`` and ``wallSeconds``; on Windows also the step job's
    ``cpuSeconds`` and ``peakMemoryMiB``. The two logs keep the complete output, also when the
    caller itself is stopped while the step runs. Raises StepNotContained when the tree cannot
    be bounded or stopped: the caller must not start anything else.
    """
    stdout_log, stderr_log = Path(stdout_log), Path(stderr_log)
    stdout_log.parent.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    with stdout_log.open('wb') as out, stderr_log.open('wb') as err:
        run = _run_windows if os.name == 'nt' else _run_posix
        code, reason, usage = run([str(part) for part in command], cwd, env, out, err, deadline)
    result = {'exitCode': code, 'wallSeconds': round(time.monotonic() - started, 3), **usage,
              'stdout': _captured(stdout_log), 'stderr': _captured(stderr_log)}
    if reason:
        result['error'] = reason
    return result
