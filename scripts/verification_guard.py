"""One verification process tree, bounded lifetime/memory, and durable receipts.

Windows jobs contain descendants, including detached browser helpers:
https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects
No processes outside this job are terminated. Physics and frame timing are unchanged.
"""
import argparse
from collections import deque
from concurrent.futures import Future, wait
from contextlib import ExitStack
import ctypes
from ctypes import wintypes as W
import json
import os
from pathlib import Path
import queue
import signal
import subprocess
import sys
import threading
import time
import uuid
from scripts.verification_health import HostHealth, GpuMonitor, gpu_sample, health_error, append_sample
from scripts.verification_watchdog import IndependentWatchdog
from scripts.verification_journal import durable_json
from scripts.verification_host import assert_host_allowed, host_directory
from scripts.verification_job import live_job

ROOT = Path(__file__).resolve().parent.parent


POLL_SECONDS = .2
MONITOR_LIMIT = 2


def milliseconds(seconds):
    return round(1000 * seconds, 3)


class PollTiming:
    """Attribute each wake interval to the preceding poll, including this sleep."""
    def __init__(self, start):
        self.start = self.previous = self.mark = start
        self.phases = {}
        self.recent = deque(maxlen=3)
        self.worst = None

    def phase(self, name):
        now = time.monotonic()
        self.phases[name] = milliseconds(now - self.mark)
        self.mark = now

    def wake(self, now, slept=POLL_SECONDS):
        lag = max(0, now - self.previous - slept)
        sample = {'atMs': milliseconds(now - self.start), 'lagMs': milliseconds(lag),
                  **self.phases, 'wakeDelayMs': milliseconds(max(0, now - self.mark - slept))}
        self.recent.append(sample)
        if not self.worst or sample['lagMs'] > self.worst['lagMs']:
            self.worst = sample
        self.previous = self.mark = now
        self.phases = {}
        return lag


def flush_snapshot(path, data, timing):
    before = time.monotonic()
    timing['phase'] = 'write'
    with path.open('xb') as stream:
        stream.write(data)
        stream.flush()
        flushed = time.monotonic()
        timing.update(writeMs=milliseconds(flushed - before), phase='fsync')
        os.fsync(stream.fileno())
        timing.update(fsyncMs=milliseconds(time.monotonic() - flushed), phase='close')
    timing['phase'] = 'ready'


class ReceiptWriter:
    """One bounded disk queue. Only the supervisor can publish a completed file."""
    capacity = int(MONITOR_LIMIT / POLL_SECONDS)

    def __init__(self, out, run_id):
        self.out = out
        self.run_id = run_id
        self.pending = deque()
        self.queue = queue.Queue(self.capacity + 1)  # one reserved stop message
        self.stats = {'submitted': 0, 'published': 0, 'peakPending': 0}
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self._write, daemon=True)
        self.thread.start()

    def _write(self):
        while (item := self.queue.get()) is not None and not self.stopped.is_set():
            path, data, timing, ready = item
            try:
                flush_snapshot(path, data, timing)
                ready.set_result(time.monotonic())
            except BaseException as error:
                ready.set_exception(error)
                return

    def submit(self, receipt):
        if self.stopped.is_set() or 'failed' in self.stats:
            raise RuntimeError('Receipt writer unavailable')
        if len(self.pending) >= self.capacity:
            raise RuntimeError('Receipt queue full')
        data = (json.dumps(receipt, indent=2) + '\n').encode()
        self.stats['submitted'] += 1
        sequence = self.stats['submitted']
        path = self.out / f'{self.run_id}-{sequence}.tmp'
        ready = Future()
        timing = {'sequence': sequence, 'phase': 'queued'}
        self.pending.append((time.monotonic(), path, timing, ready))
        self.stats['peakPending'] = max(self.stats['peakPending'], len(self.pending))
        self.queue.put_nowait((path, data, timing, ready))

    def publish(self, *, drain=False):
        if 'failed' in self.stats:
            raise RuntimeError('Receipt publication previously failed')
        try:
            self._publish(drain)
        except BaseException:
            sent, _, timing, _ = self.pending[0]
            self.stats['failed'] = {**timing, 'ageMs': milliseconds(time.monotonic() - sent)}
            raise

    def _publish(self, drain):
        while self.pending:
            sent, path, timing, ready = self.pending[0]
            remaining = sent + MONITOR_LIMIT - time.monotonic()
            if not ready.done() and not drain and remaining > 0:
                return
            if not ready.done():
                wait([ready], timeout=max(0, remaining))
            completed = ready.result() if ready.done() else None
            if completed is None or completed - sent > MONITOR_LIMIT:
                raise RuntimeError('Receipt writer missed two-second deadline')
            elapsed = milliseconds(completed - sent)
            before = time.monotonic()
            timing['phase'] = 'replace'
            path.replace(self.out / 'report.json')
            timing.update(phase='published', ackMs=elapsed, replaceMs=milliseconds(time.monotonic() - before))
            self.pending.popleft()
            self.stats['published'] += 1
            if elapsed >= self.stats.get('slowest', {}).get('ackMs', 0):
                self.stats['slowest'] = timing

    def close(self):
        try:
            self.publish(drain=True)
        finally:
            self.stopped.set()
            self.queue.put_nowait(None)
            self.thread.join(timeout=.1)
        if self.thread.is_alive():
            raise RuntimeError('Receipt writer did not exit')


class DurableProgress:
    """Only consecutive writer acknowledgements count as structured progress."""
    def __init__(self, job):
        self.job = job
        self.sequence = 0
        self.tail = ''

    def feed(self, data):
        self.tail += data.decode('utf-8', errors='replace')
        lines = self.tail.split('\n')
        self.tail = lines.pop()
        if len(self.tail) > 8192 or any(len(line) > 8192 for line in lines):
            raise RuntimeError('Oversized progress record')
        changed = False
        for line in lines:
            if not line.startswith('STATE_SPACE_PROGRESS '):
                continue
            event = json.loads(line[len('STATE_SPACE_PROGRESS '):])
            if (not isinstance(event, dict) or event.get('job') != self.job
                    or type(event.get('sequence')) is not int or event['sequence'] != self.sequence + 1):
                raise RuntimeError('Invalid durable progress sequence')
            self.sequence = event['sequence']
            changed = True
        return changed

    def finish(self):
        if not self.sequence or self.tail:
            raise RuntimeError('Missing or truncated final durable progress')


def drain_output(out, offsets, progress=None, *, final=False, watchdog=None):
    """Bound each read, including output produced immediately before exit."""
    changed = False
    last_line = None
    for i, (name, stream) in enumerate((('stdout.log', sys.stdout), ('stderr.log', sys.stderr))):
        path = out / name
        size = path.stat().st_size
        if size > 64 * 1024 * 1024 or size < offsets[i]:
            raise RuntimeError('Verification output exceeds its bound or was truncated')
        with path.open('rb') as reader:
            reader.seek(offsets[i])
            while offsets[i] < size:
                if watchdog:
                    watchdog.pulse()
                data = reader.read(min(1024 * 1024, size - offsets[i]))
                if not data:
                    raise RuntimeError('Verification output was truncated')
                offsets[i] += len(data)
                if progress is None:
                    changed = True
                elif i == 0:
                    changed = progress.feed(data) or changed
                decoded = data.decode('utf-8', errors='replace')
                last_line = decoded.splitlines()[-1][-300:]
                stream.write(decoded)
                stream.flush()
                if not final:
                    break
    if final and progress:
        progress.finish()
    return changed, last_line


def assert_recovery_enabled(state):
    # A new incident can disable even otherwise-valid one-shot permits.
    # Only an explicit false value re-enables recovery after review.
    if state.get('blockRecovery', False) is not False:
        raise RuntimeError('Verification suspended: recovery launches are blocked after a new host freeze. '
                           'No workload was launched. Review the incident before re-enabling recovery.')


def other_worktree_holds(root=ROOT):
    """Hold paths of every other worktree of this repository.

    An incident belongs to the machine, but its hold file sits in one checkout's ignored
    dist/. Git records each worktree in plain files, so the others are found without
    running git. An unreadable record is skipped: a pruned worktree has no hold to honor.
    """
    holds = []
    try:
        root = Path(root).resolve()
        git = root / '.git'
        common = git
        if git.is_file():
            text = git.read_text(encoding='utf-8').strip()
            if not text.startswith('gitdir:'):
                return holds
            linked = Path(text[7:].strip())
            linked = linked if linked.is_absolute() else root / linked
            pointer = linked / 'commondir'
            common = (linked / pointer.read_text(encoding='utf-8').strip()).resolve() if pointer.is_file() else linked
        if not common.is_dir():
            return holds
        checkouts = [common.parent]
        for record in sorted((common / 'worktrees').glob('*/gitdir')):
            try:
                checkouts.append(Path(record.read_text(encoding='utf-8').strip()).parent.resolve())
            except OSError:
                continue
        for checkout in checkouts:
            if checkout != root and checkout / 'dist/verification/safety-hold.json' not in holds:
                holds.append(checkout / 'dist/verification/safety-hold.json')
    except OSError:
        pass
    return holds


def assert_other_worktrees_released(root=ROOT):
    """A hold in any worktree of this repository stops runtime work in all of them."""
    for hold in other_worktree_holds(root):
        if not hold.exists():
            continue
        try:
            released = json.loads(hold.read_text(encoding='utf-8')).get('blockRecovery') is False
        except (OSError, ValueError, TypeError, AttributeError):
            released = False
        if not released:
            raise RuntimeError('Verification suspended: another checkout of this repository holds an unresolved '
                               f'incident. No workload was launched. Review {hold} before resuming.')


def assert_runtime_not_blocked(root=ROOT):
    """Leaf entries also honor a hard incident block, even inside a job."""
    assert_host_allowed(root)
    hold = root / 'dist/verification/safety-hold.json'
    if hold.exists():
        try:
            assert_recovery_enabled(json.loads(hold.read_text(encoding='utf-8')))
        except (ValueError, TypeError, AttributeError):
            raise RuntimeError('Verification suspended: invalid incident hold') from None
    assert_other_worktrees_released(root)


def assert_verification_allowed(root=ROOT, *, command=None, kind=None, timeout=None):
    """A reported host freeze suspends every supervised runtime workload.

    Keep this local latch outside the OS lease: leases disappear on reboot,
    whereas an unresolved host-safety incident must survive one. Do not parse
    the file to decide whether it applies; a damaged hold must also fail closed.
    Static inspection and isolated supervisor unit tests need no runtime job.
    """
    assert_host_allowed(root)
    assert_other_worktrees_released(root)
    hold = root / 'dist/verification/safety-hold.json'
    if hold.exists():
        # Recovery is one exact command, consumed before launch. The global hold
        # stays in place, including across failures and subsequent reboots.
        try:
            state = json.loads(hold.read_text(encoding='utf-8'))
            assert_recovery_enabled(state)
            permit = state['recoveryPermit']
            if (command is not None and permit['command'] == command and permit['kind'] == kind
                    and time.time() < permit['expiresAt'] <= time.time() + 600
                    and timeout is not None and timeout <= permit['timeoutSeconds'] <= 1800):
                state['lastRecovery'] = {**state.pop('recoveryPermit'), 'consumedAt': time.time()}
                durable_json(hold, state)
                return
        except (ValueError, KeyError, TypeError):
            pass
        raise RuntimeError(f'Verification suspended after a reported host freeze. '
                           f'No workload was launched. Review {hold} before resuming.')


class Lease:
    def __enter__(self):
        path = (host_directory() or ROOT / 'dist/verification') / 'lease.lock'
        path.parent.mkdir(parents=True, exist_ok=True)
        self.file = path.open('a+b')
        if path.stat().st_size == 0:
            self.file.write(b'0')
            self.file.flush()
        self.file.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.file.close()
            raise RuntimeError('Another State Space verification owns the lease. Wait or cancel that run.') from None
        return self

    def __exit__(self, *_):
        self.file.close()  # The OS also releases the lease after a crash.


class WindowsJob:
    def __init__(self, memory_bytes, cpu_percent, name=None):
        k = self.k = ctypes.WinDLL('kernel32', use_last_error=True)
        k.CreateJobObjectW.argtypes = [ctypes.c_void_p, W.LPCWSTR]
        k.CreateJobObjectW.restype = W.HANDLE
        k.SetInformationJobObject.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD]
        k.AssignProcessToJobObject.argtypes = [W.HANDLE, W.HANDLE]
        k.TerminateJobObject.argtypes = [W.HANDLE, W.UINT]
        k.CloseHandle.argtypes = [W.HANDLE]
        class Basic(ctypes.Structure):
            _fields_ = [('processTime', ctypes.c_int64), ('jobTime', ctypes.c_int64), ('flags', W.DWORD),
                        ('minWorking', ctypes.c_size_t), ('maxWorking', ctypes.c_size_t), ('active', W.DWORD),
                        ('affinity', ctypes.c_size_t), ('priority', W.DWORD), ('scheduling', W.DWORD)]
        class Extended(ctypes.Structure):
            _fields_ = [('basic', Basic), ('io', ctypes.c_uint64 * 6), ('processMemory', ctypes.c_size_t),
                        ('jobMemory', ctypes.c_size_t), ('peakProcess', ctypes.c_size_t), ('peakJob', ctypes.c_size_t)]
        self.handle = k.CreateJobObjectW(None, name)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        info = Extended()
        self.extended_type = Extended
        info.basic.flags = 0x2000 | 0x200 | 0x8  # kill on close, job memory, active process limit
        info.basic.active = 64
        info.jobMemory = memory_bytes
        self.check(k.SetInformationJobObject(self.handle, 9, ctypes.byref(info), ctypes.sizeof(info)))
        if cpu_percent:
            rate = (W.DWORD * 2)(1 | 4, cpu_percent * 100)  # enabled hard cap, hundredths of a percent
            self.check(k.SetInformationJobObject(self.handle, 15, rate, ctypes.sizeof(rate)))

    def statistics(self):
        class Accounting(ctypes.Structure):
            _fields_ = [(name, ctypes.c_int64) for name in ('user', 'kernel', 'periodUser', 'periodKernel')] + [
                (name, W.DWORD) for name in ('pageFaults', 'totalProcesses', 'activeProcesses', 'terminatedProcesses')]
        accounting = Accounting()
        extended = self.extended_type()
        self.k.QueryInformationJobObject.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD, ctypes.c_void_p]
        self.check(self.k.QueryInformationJobObject(self.handle, 1, ctypes.byref(accounting), ctypes.sizeof(accounting), None))
        self.check(self.k.QueryInformationJobObject(self.handle, 9, ctypes.byref(extended), ctypes.sizeof(extended), None))
        return {'cpuSeconds': (accounting.user + accounting.kernel) / 10**7,
                'activeProcesses': accounting.activeProcesses, 'peakMemoryMiB': extended.peakJob / 1024**2}

    @staticmethod
    def check(value):
        if not value:
            raise ctypes.WinError(ctypes.get_last_error())

    def assign_and_resume(self, child, before_resume=None):
        self.check(self.k.AssignProcessToJobObject(self.handle, W.HANDLE(int(child._handle))))
        # Creation/assignment can block. Recheck only after assignment so an
        # expired watchdog can never be followed by resuming an unguarded child.
        if before_resume:
            before_resume()
        # Popen closes the original thread handle. The suspended child has exactly
        # one thread; enumerate and resume it only after containment is established.
        class Thread(ctypes.Structure):
            _fields_ = [('size', W.DWORD), ('usage', W.DWORD), ('tid', W.DWORD), ('pid', W.DWORD),
                        ('base', W.LONG), ('delta', W.LONG), ('flags', W.DWORD)]
        k = self.k
        k.CreateToolhelp32Snapshot.argtypes = [W.DWORD, W.DWORD]
        k.CreateToolhelp32Snapshot.restype = W.HANDLE
        k.Thread32First.argtypes = k.Thread32Next.argtypes = [W.HANDLE, ctypes.POINTER(Thread)]
        k.OpenThread.argtypes = [W.DWORD, W.BOOL, W.DWORD]
        k.OpenThread.restype = W.HANDLE
        k.ResumeThread.argtypes = [W.HANDLE]
        k.ResumeThread.restype = W.DWORD
        snapshot = k.CreateToolhelp32Snapshot(4, 0)
        if snapshot == W.HANDLE(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        resumed = False
        try:
            row = Thread()
            row.size = ctypes.sizeof(row)
            more = k.Thread32First(snapshot, ctypes.byref(row))
            while more:
                if row.pid == child.pid:
                    thread = k.OpenThread(2, False, row.tid)
                    self.check(thread)
                    try:
                        if before_resume:
                            before_resume()
                        if k.ResumeThread(thread) == 0xffffffff:
                            raise ctypes.WinError(ctypes.get_last_error())
                        resumed = True
                    finally:
                        k.CloseHandle(thread)
                more = k.Thread32Next(snapshot, ctypes.byref(row))
        finally:
            k.CloseHandle(snapshot)
        if not resumed:
            raise RuntimeError('Suspended verification thread was not found; refusing to run uncontained.')

    def close(self):
        if self.handle:
            handle = self.handle
            try:
                self.check(self.k.TerminateJobObject(handle, 125))
            finally:
                # Kill-on-close is a second containment mechanism. A failed
                # termination or handle close must still make the receipt fail.
                if self.k.CloseHandle(handle):
                    self.handle = None
                else:
                    self.check(False)


def guarded_entry(kind, timeout=600, *, module=None, structured_progress=False):
    """Re-enter this Python module under the supervisor when invoked directly."""
    assert_runtime_not_blocked(ROOT)
    # The variable alone proves nothing: a shell can set it. Outside the job it names, launch
    # under a real supervisor as if it were unset.
    if not live_job():
        module = module or 'scripts.' + Path(sys.argv[0]).stem
        command = [sys.executable, '-m', 'scripts.verification_guard', '--kind', kind,
                   '--timeout', str(timeout), *(['--structured-progress'] if structured_progress else []),
                   '--', sys.executable, '-m', module, *sys.argv[1:]]
        raise SystemExit(subprocess.call(command, cwd=ROOT))


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--kind', choices=['cpu', 'gpu', 'frames', 'metal-smoke', 'macos-qualification', 'windows-forecast'], required=True)
    parser.add_argument('--timeout', type=float, default=600)
    parser.add_argument('--stall', type=float, help='Missing-progress deadline; defaults to min(40, timeout)')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--structured-progress', action='store_true')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.stall is None:
        args.stall = min(40, args.timeout)
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command or not 0 < args.timeout <= 1800 or not 0 < args.stall <= args.timeout:
        parser.error('A command and bounded timeout/stall interval are required.')
    metal_scope = None
    if args.kind == 'metal-smoke':
        from scripts.verification_metal import validate_metal_smoke
        metal_scope = validate_metal_smoke(command, args.timeout)
    if args.kind == 'macos-qualification':
        from scripts.verification_macos import validate_qualification
        metal_scope = validate_qualification(command, args.timeout)
    if args.kind == 'windows-forecast':
        from scripts.verify_windows_forecast import validate_launch
        validate_launch(command, args.timeout, args.stall)
    run_id = uuid.uuid4().hex
    directory = host_directory()
    group = os.environ.get('GITHUB_RUN_ID', 'local') + '-' + os.environ.get('GITHUB_RUN_ATTEMPT', '1')
    evidence = directory / 'receipts' / group if directory else ROOT / 'dist/verification'
    out = args.output or evidence / run_id
    out.mkdir(parents=True, exist_ok=True)
    gpu_job = args.kind in ('gpu', 'windows-forecast')
    cpu_limit = 6 if args.kind == 'cpu' else 12 if gpu_job else 0
    memory_limit = 4096 if args.kind == 'cpu' else 8192
    receipt = {'version': 3, 'id': run_id, 'kind': args.kind, 'command': command, 'startedAt': time.time(),
               'passed': False, 'memoryLimitMiB': memory_limit if os.name == 'nt' else None,
               'cpuLimitPercent': (cpu_limit or None) if os.name == 'nt' else None,
               'timeoutSeconds': args.timeout, 'stallSeconds': args.stall, 'maxMonitorLagMs': 0,
               'containment': 'Windows job' if os.name == 'nt' else 'POSIX process group'}
    if metal_scope:
        receipt['metalSmokeScope'] = metal_scope
    job = child = gpu_monitor = watchdog = None
    posix_stopped = False
    writer = timing = None

    def stop():
        nonlocal posix_stopped
        try:
            if job:
                job.close()
            elif child and not posix_stopped:
                # A successfully exited leader may still have living descendants.
                # The child owns a new session; never target the caller's group.
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                posix_stopped = True
        except Exception as error:
            receipt['cleanupError'] = 'Workload termination failed: ' + str(error)
            receipt['passed'] = False
    try:
        with Lease(), ExitStack() as streams:
            assert_verification_allowed(ROOT, command=command, kind=args.kind, timeout=args.timeout)
            telemetry = streams.enter_context((out / 'telemetry.jsonl').open('w', encoding='utf-8'))
            health = HostHealth()
            health.sample()
            time.sleep(1)
            host = health.sample()
            gpu = gpu_sample() if gpu_job or args.kind == 'frames' else None
            append_sample(telemetry, {'stage': 'preflight', 'host': host, 'gpu': gpu})
            error = health_error(host, gpu, preflight=True)
            if error:
                raise RuntimeError(error)
            receipt['preflight'] = {'host': host, 'gpu': gpu}
            if gpu:
                gpu_monitor = GpuMonitor(gpu)
            stdout = streams.enter_context((out / 'stdout.log').open('wb'))
            stderr = streams.enter_context((out / 'stderr.log').open('wb'))
            env = {**os.environ, 'STATE_SPACE_VERIFICATION_JOB': run_id,
                   'STATE_SPACE_PYTHON': os.environ.get('STATE_SPACE_PYTHON', sys.executable),
                   'STATE_SPACE_VERIFICATION_KIND': args.kind,
                   'STATE_SPACE_VERIFY_YIELD_MS': '20', 'PYTHONIOENCODING': 'utf-8',
                   'OMP_NUM_THREADS': '1', 'MKL_NUM_THREADS': '1', 'OPENBLAS_NUM_THREADS': '1'}
            if os.name == 'nt':
                job = WindowsJob(memory_limit * 1024**2, cpu_limit, 'Local\\StateSpaceVerify-' + run_id)
                watchdog = IndependentWatchdog(run_id, args.timeout)
                receipt['independentWatchdog'] = {'armed': True, 'heartbeatSeconds': 3,
                    'deadlineSeconds': args.timeout, 'transport': 'pagefile-backed mapping'}
                flags = 4 | subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
                if args.kind != 'frames':
                    flags |= subprocess.BELOW_NORMAL_PRIORITY_CLASS
                child = subprocess.Popen(command, cwd=ROOT, env=env, stdout=stdout, stderr=stderr, creationflags=flags)
                try:
                    job.assign_and_resume(child, watchdog.pulse)
                except BaseException:
                    child.kill()
                    raise
            else:
                child = subprocess.Popen(command, cwd=ROOT, env=env, stdout=stdout, stderr=stderr, start_new_session=True)
                from scripts.verification_posix_watchdog import PosixWatchdog
                # A very short process may already have exited; no live workload
                # needs a watchdog, but stop() still cleans up its owned group.
                if child.poll() is None:
                    watchdog = PosixWatchdog(child, args.timeout, out, memory_limit)
                    receipt['independentWatchdog'] = {'armed': True, 'heartbeatSeconds': 3,
                        'deadlineSeconds': args.timeout, 'sampledRssLimitMiB': memory_limit,
                        'transport': 'owned pipe', 'kernelMemoryCap': False}
            receipt['childPid'] = child.pid
            # Startup and terminal reports remain synchronous durability barriers.
            initial = time.monotonic()
            durable_json(out / 'report.json', receipt)
            receipt['startupSaveMs'] = milliseconds(time.monotonic() - initial)
            start = last_output = time.monotonic()
            timing = PollTiming(start)
            writer = ReceiptWriter(out, run_id)
            offsets = [0, 0]
            progress = DurableProgress(run_id) if args.structured_progress else None
            last_sample = start
            overloaded_since = None
            while child.poll() is None:
                if watchdog:
                    watchdog.pulse()
                timing.phase('pollAndHeartbeatMs')
                time.sleep(POLL_SECONDS)
                now = time.monotonic()
                lag = timing.wake(now)
                receipt['maxMonitorLagMs'] = timing.worst['lagMs']
                if lag > MONITOR_LIMIT:
                    receipt['error'] = 'Host monitor stalled'
                    stop()
                    break
                try:
                    writer.publish()
                except Exception as error:
                    receipt['error'] = 'Receipt persistence failed: ' + str(error)
                    stop()
                    break
                timing.phase('publishMs')
                changed, last_line = drain_output(out, offsets, progress)
                if changed:
                    last_output = now
                if progress:
                    receipt['durableProgressSequence'] = progress.sequence
                if last_line is not None:
                    receipt['lastOutput'] = last_line
                timing.phase('drainMs')
                if now - last_sample >= 1:
                    host = health.sample()
                    timing.phase('healthMs')
                    gpu = gpu_monitor.latest if gpu_monitor else None
                    stats = job.statistics() if job else None
                    timing.phase('jobMs')
                    receipt['lastHealth'] = {'host': host, 'gpu': gpu, 'job': stats}
                    append_sample(telemetry, {'stage': 'running', **receipt['lastHealth']})
                    timing.phase('telemetryMs')
                    last_sample = now
                    error = health_error(host, gpu)
                    if gpu_monitor and (gpu_monitor.error or time.time() - gpu['time'] > 6):
                        error = gpu_monitor.error or 'GPU telemetry stopped responding'
                    busy = host.get('hostCpuPercent', 0) > 85
                    overloaded_since = (overloaded_since or now) if busy else None
                    if overloaded_since and now - overloaded_since >= 2:
                        error = 'Host CPU exceeded 85 percent for two seconds'
                    if error:
                        receipt['error'] = error
                        stop()
                        break
                cancelled = (out / 'cancel').exists()
                if now - start > args.timeout or now - last_output > args.stall or cancelled:
                    receipt['error'] = 'Cancelled' if cancelled else 'Timeout or missing progress'
                    stop()
                    break
                writer.submit(receipt)
                timing.phase('checksAndSubmitMs')
                # Detect slow synchronous work even if the child exits before another poll.
                if time.monotonic() - now > MONITOR_LIMIT:
                    timing.wake(time.monotonic(), slept=0)
                    receipt['maxMonitorLagMs'] = timing.worst['lagMs']
                    receipt['error'] = 'Host monitor stalled'
                    stop()
                    break
            receipt['exitCode'] = child.wait(timeout=10)
            if watchdog:
                watchdog.pulse()
            stop()
            _, last_line = drain_output(out, offsets, progress, final=True, watchdog=watchdog)
            if last_line is not None:
                receipt['lastOutput'] = last_line
            if progress:
                receipt['durableProgressSequence'] = progress.sequence
            receipt['passed'] = receipt['exitCode'] == 0 and 'error' not in receipt and 'cleanupError' not in receipt
    except BaseException as error:
        receipt['error'] = repr(error)
        stop()
    finally:
        try:
            stop()
            if watchdog:
                try:
                    reason = watchdog.failure_reason()
                except Exception:
                    # The watchdog can fire at the same instant as this deadline and
                    # still be publishing its status. close() waits for it and reads
                    # the final status, so a transient read failure is not a reason.
                    reason = None
                if reason:
                    receipt['error'] = reason
                    receipt['passed'] = False
                try:
                    watchdog.close(disarm=job.handle is None if job else posix_stopped)
                except Exception as error:
                    receipt['error'] = 'Independent watchdog cleanup failed: ' + str(error)
                    receipt['passed'] = False
            if gpu_monitor:
                gpu_monitor.close()
        finally:
            # The receipt on disk is otherwise the last loop snapshot, which has no
            # error, exit code or finish time; the final save must always happen.
            if timing:
                receipt['monitor'] = {'worst': timing.worst, 'recent': list(timing.recent),
                                      'partial': timing.phases}
            if writer:
                try:
                    writer.close()
                except Exception as error:
                    receipt['writerError'] = repr(error)
                    receipt.setdefault('error', 'Receipt persistence failed')
                    receipt['passed'] = False
                receipt['receiptWriter'] = writer.stats
            receipt['finishedAt'] = time.time()
            durable_json(out / 'report.json', receipt)
    if 'error' in receipt:
        print('Verification stopped: ' + receipt['error'], file=sys.stderr, flush=True)
    print(f'Verification receipt: {out / "report.json"}', flush=True)
    return 0 if receipt['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
