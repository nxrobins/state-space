"""CPU-only controls for the verification monitor. No workload or browser is launched."""
import json
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest import mock

from scripts import verification_guard as guard


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.report = self.root / 'report.json'
        self.release = threading.Event()
        self.entered = threading.Event()
        self.writer = guard.ReceiptWriter(self.root, 'test')
        self.addCleanup(self.finish)

    def finish(self):
        self.release.set()
        if not self.writer.stopped.is_set():
            self.writer.close()
        self.writer.thread.join(1)
        self.assertFalse(self.writer.thread.is_alive())

    def block(self, _fd):
        self.entered.set()
        if not self.release.wait(3):
            raise AssertionError('Test did not release fsync')

    def test_slow_flush_never_blocks_poll_or_publishes_unconfirmed_progress(self):
        snapshot = {'passed': False, 'durableProgressSequence': 1}
        with mock.patch.object(guard.os, 'fsync', side_effect=self.block):
            self.writer.submit(snapshot)
            self.assertTrue(self.entered.wait(1))
            snapshot['durableProgressSequence'] = 2
            self.writer.submit(snapshot)
            self.writer.publish()
            self.assertFalse(self.report.exists())
            self.release.set()
            # Only the supervisor publishes, even after the writer finishes.
            self.writer.pending[-1][-1].result(timeout=1)
            self.assertFalse(self.report.exists())
            observed = []
            replace = Path.replace

            def publish(path, target):
                observed.append(json.loads(path.read_text())['durableProgressSequence'])
                return replace(path, target)

            with mock.patch.object(Path, 'replace', publish):
                self.writer.close()
        self.assertEqual(observed, [1, 2])
        self.assertEqual(self.writer.stats['published'], 2)
        self.assertEqual(self.writer.stats['peakPending'], 2)
        self.assertIn('fsyncMs', self.writer.stats['slowest'])
        self.assertFalse(json.loads(self.report.read_text())['passed'])

    def test_blocked_writer_fails_closed_and_cannot_replace_terminal_receipt(self):
        clock = SimpleNamespace(monotonic=mock.Mock(return_value=0))
        with mock.patch.object(guard, 'time', clock), mock.patch.object(guard.os, 'fsync', side_effect=self.block):
            self.writer.submit({'passed': False})
            self.assertTrue(self.entered.wait(1))
            clock.monotonic.return_value = 2.001
            with self.assertRaisesRegex(RuntimeError, 'deadline'):
                self.writer.publish()
            self.assertEqual(self.writer.stats['failed']['phase'], 'fsync')
            with self.assertRaisesRegex(RuntimeError, 'previously failed'):
                self.writer.close()
            self.report.write_text('terminal failure')
            self.release.set()
            self.writer.thread.join(1)
        self.assertEqual(self.report.read_text(), 'terminal failure')
        self.assertEqual(self.writer.stats['published'], 0)

    def test_completed_but_late_flush_is_rejected_when_draining(self):
        clock = SimpleNamespace(monotonic=mock.Mock(return_value=1))
        with mock.patch.object(guard, 'time', clock), mock.patch.object(guard.os, 'fsync', side_effect=self.block):
            self.writer.submit({'passed': False})
            self.assertTrue(self.entered.wait(1))
            clock.monotonic.return_value = 3.01
            self.release.set()
            self.writer.pending[0][-1].result(timeout=1)
            with self.assertRaisesRegex(RuntimeError, 'deadline'):
                self.writer.close()
        self.assertFalse(self.report.exists())
        self.assertEqual(self.writer.stats['failed']['fsyncMs'], 2010)

    def test_queue_bound_never_discards_or_reorders_a_snapshot(self):
        with mock.patch.object(guard.os, 'fsync', side_effect=self.block):
            for i in range(self.writer.capacity):
                self.writer.submit({'sequence': i})
            self.assertTrue(self.entered.wait(1))
            with self.assertRaisesRegex(RuntimeError, 'queue full'):
                self.writer.submit({'sequence': 999})
            self.release.set()
            self.writer.close()
        self.assertEqual(self.writer.stats['published'], self.writer.capacity)
        self.assertEqual(json.loads(self.report.read_text())['sequence'], self.writer.capacity - 1)

    def test_disk_error_is_latched_even_if_workload_has_exited(self):
        with mock.patch.object(guard.os, 'fsync', side_effect=OSError('disk failure')):
            self.writer.submit({})
            with self.assertRaisesRegex(OSError, 'disk failure'):
                self.writer.close()
        self.assertFalse(self.report.exists())
        self.assertEqual(self.writer.stats['failed']['phase'], 'fsync')

    def test_replace_error_does_not_retry_or_advance_sequence(self):
        self.writer.submit({})
        with mock.patch.object(Path, 'replace', side_effect=OSError('file locked')) as replace:
            with self.assertRaisesRegex(OSError, 'file locked'):
                self.writer.publish(drain=True)
            with self.assertRaisesRegex(RuntimeError, 'previously failed'):
                self.writer.close()
            replace.assert_called_once()
        self.assertEqual(self.writer.stats['published'], 0)
        self.assertFalse(self.report.exists())


class SupervisorTests(unittest.TestCase):
    """Exercise the actual supervisor control flow with a simulated job and clock."""
    def run_once(self, *, wake_delay=0, failure=None):
        with tempfile.TemporaryDirectory() as folder:
            child = mock.Mock(pid=12)
            child.poll.side_effect = [None, 0]
            child.wait.return_value = 0
            job = mock.Mock(handle=None)
            watchdog = mock.Mock()
            watchdog.failure_reason.return_value = None
            process = mock.Mock(CREATE_NEW_PROCESS_GROUP=1, CREATE_NO_WINDOW=2, BELOW_NORMAL_PRIORITY_CLASS=4)
            process.Popen.return_value = child
            clock = mock.Mock()
            clock.time.return_value = 1
            clock.monotonic.return_value = 0

            def sleep(seconds):
                clock.monotonic.return_value += seconds
                if seconds == guard.POLL_SECONDS:
                    clock.monotonic.return_value += wake_delay

            clock.sleep.side_effect = sleep
            argv = ['guard', '--kind', 'cpu', '--output', folder, '--', 'mock-child']
            host = mock.Mock()
            host.sample.return_value = {'hostCpuPercent': 10, 'freeMemoryMiB': 30000}
            with mock.patch.object(guard.sys, 'argv', argv), mock.patch.multiple(
                    guard, time=clock, os=SimpleNamespace(name='nt', environ={}),
                    subprocess=process, Lease=mock.MagicMock(), host_directory=lambda: None,
                    assert_verification_allowed=mock.Mock(), WindowsJob=mock.Mock(return_value=job),
                    IndependentWatchdog=mock.Mock(return_value=watchdog), HostHealth=lambda: host,
                    flush_snapshot=mock.Mock(side_effect=failure)), mock.patch('builtins.print'):
                self.assertEqual(guard.main(), 1)
            self.assertTrue(job.close.called)
            watchdog.close.assert_called_once_with(disarm=True)
            return json.loads((Path(folder) / 'report.json').read_text())

    def test_zero_child_exit_cannot_hide_a_failed_async_write(self):
        result = self.run_once(failure=OSError('flush failed'))
        self.assertFalse(result['passed'])
        self.assertEqual(result['exitCode'], 0)
        self.assertEqual(result['error'], 'Receipt persistence failed')
        self.assertIn('flush failed', result['writerError'])
        self.assertEqual(result['receiptWriter']['published'], 0)

    def test_stalled_monitor_terminates_before_another_snapshot(self):
        result = self.run_once(wake_delay=2.2)
        self.assertFalse(result['passed'])
        self.assertEqual(result['error'], 'Host monitor stalled')
        self.assertEqual(result['maxMonitorLagMs'], 2200)
        self.assertEqual(result['monitor']['worst']['wakeDelayMs'], 2200)
        self.assertEqual(result['receiptWriter']['submitted'], 0)


class PollTests(unittest.TestCase):
    def test_sleep_is_subtracted_once_and_worst_interval_survives_history_rollover(self):
        timing = guard.PollTiming(10)
        with mock.patch.object(guard, 'time', SimpleNamespace(monotonic=lambda: 12.1)):
            timing.phase('drainMs')
        self.assertAlmostEqual(timing.wake(12.4), 2.2)
        for i in range(1, 6):
            timing.wake(12.4 + i * .2)
        self.assertEqual(len(timing.recent), 3)
        self.assertEqual(timing.worst, {'atMs': 2400, 'lagMs': 2200, 'drainMs': 2100, 'wakeDelayMs': 100})

    def test_partial_interval_on_exit_does_not_subtract_a_future_sleep(self):
        timing = guard.PollTiming(0)
        self.assertGreater(timing.wake(2.01, slept=0), guard.MONITOR_LIMIT)
