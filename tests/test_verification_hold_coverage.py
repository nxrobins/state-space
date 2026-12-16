"""The incident hold reaches unsupervised entry points, and the release gate stays observable.

Mock-only: no test here launches a workload. Every entry point is called with a hard
hold in a temporary root and no arguments, so a missing check fails on argument
parsing (SystemExit) instead of running anything.
"""
import importlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

UNSUPERVISED = ('benchmark_gpu', 'benchmark_frames', 'benchmark_browser', 'benchmark_spillway',
                'verify_browser', 'verify_volume_browser')


def hard_hold(root):
    hold = Path(root) / 'dist/verification/safety-hold.json'
    hold.parent.mkdir(parents=True)
    hold.write_text(json.dumps({'blockRecovery': True}), encoding='utf-8')
    return hold


class HoldCoverageTests(unittest.TestCase):
    def test_unsupervised_entry_points_refuse_before_argument_parsing(self):
        for name in UNSUPERVISED:
            with self.subTest(module=name), tempfile.TemporaryDirectory() as temp:
                module = importlib.import_module('scripts.' + name)
                hold = hard_hold(temp)
                before = hold.read_bytes()
                with mock.patch.object(module, 'ROOT', Path(temp)), mock.patch.object(sys, 'argv', [name]), \
                     mock.patch.object(subprocess, 'run') as run, mock.patch.object(subprocess, 'Popen') as popen:
                    with self.assertRaisesRegex(RuntimeError, 'blocked'):
                        module.main()
                run.assert_not_called()
                popen.assert_not_called()
                self.assertEqual(hold.read_bytes(), before)

    def test_m4_recovery_refuses_without_rewriting_a_hard_hold(self):
        from scripts import recover_m4_verification
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            hold = hard_hold(root)
            before = hold.read_bytes()
            with mock.patch.object(recover_m4_verification, 'ROOT', root), \
                 mock.patch.object(sys, 'argv', ['recovery', 'lint']), \
                 mock.patch.object(subprocess, 'run') as child:
                with self.assertRaisesRegex(RuntimeError, 'blocked'):
                    recover_m4_verification.main()
                child.assert_not_called()
            self.assertEqual(hold.read_bytes(), before)
            self.assertFalse((root / 'dist/volume-m4').exists())

    def test_release_gate_and_its_stage_entry_refuse_before_argument_parsing(self):
        # The gate is not itself supervised: it starts one supervised job for each stage.
        from engine import verify
        for arguments in ([], ['--only', 'cpu'], ['--run-stage', 'cpu', '--report', 'gate.json', '--logs', 'logs']):
            with self.subTest(arguments=arguments), tempfile.TemporaryDirectory() as temp:
                hold = hard_hold(temp)
                before = hold.read_bytes()
                with mock.patch.object(verify, 'ROOT', Path(temp)), mock.patch.object(sys, 'argv', ['verify', *arguments]), \
                     mock.patch.object(verify, 'launch_stage') as stage, mock.patch.object(verify, 'run_stage') as steps, \
                     mock.patch.object(subprocess, 'call') as call, mock.patch.object(subprocess, 'Popen') as popen:
                    with self.assertRaisesRegex(RuntimeError, 'blocked'):
                        verify.main()
                for started in (stage, steps, call, popen):
                    started.assert_not_called()
                self.assertEqual(hold.read_bytes(), before)
                self.assertEqual([entry.name for entry in hold.parent.iterdir()], [hold.name])


class ReleaseGateTests(unittest.TestCase):
    def test_heartbeat_reports_progress_while_a_step_is_silent(self):
        from engine.verify import run_with_heartbeat
        stream = io.StringIO()
        self.assertEqual(run_with_heartbeat(lambda: time.sleep(0.45) or 7, heartbeat=0.1, stream=stream), 7)
        self.assertGreaterEqual(stream.getvalue().count('still running'), 2)
        quiet = io.StringIO()
        self.assertEqual(run_with_heartbeat(lambda: 3, heartbeat=5, stream=quiet), 3)
        self.assertEqual(quiet.getvalue(), '')

    def test_heartbeat_raises_step_errors_in_the_caller(self):
        from engine.verify import run_with_heartbeat
        def fail(error):
            raise error
        for error in (subprocess.TimeoutExpired(['step'], 1), SystemExit(9)):
            with self.subTest(error=type(error).__name__), self.assertRaises(type(error)):
                run_with_heartbeat(lambda: fail(error), heartbeat=0.05, stream=io.StringIO())

    def test_heartbeat_goes_quiet_once_a_step_is_past_its_limit(self):
        # A step that outlives its own deadline must look stalled to the supervisor. The
        # heartbeat used to continue for as long as the step did, which hid exactly that.
        from engine import verify
        release = threading.Event()
        ticks = iter(range(0, 1000, 10))

        def monotonic():  # Each look at the clock is ten seconds after the last one.
            now = next(ticks)
            if now >= 60:
                release.set()
            return now

        stream = io.StringIO()
        with mock.patch.object(verify, 'time', types.SimpleNamespace(monotonic=monotonic)):
            self.assertIs(verify.run_with_heartbeat(lambda: release.wait(30), heartbeat=0.01, stream=stream, limit=35), True)
        self.assertEqual(stream.getvalue().splitlines(),
                         ['  ... still running (10 s)', '  ... still running (20 s)', '  ... still running (30 s)'])


_HOST_STATE = {}


def setUpModule():
    # A GPU runner sets STATE_SPACE_HOST_STATE_DIR for every step. These tests mock subprocess and
    # use temporary roots, so the host preflight would find no worktrees, or would contend for the
    # lease the enclosing supervisor already holds. tests/test_verification_host.py covers that
    # preflight with a directory of its own.
    import os
    if 'STATE_SPACE_HOST_STATE_DIR' in os.environ:
        _HOST_STATE['value'] = os.environ.pop('STATE_SPACE_HOST_STATE_DIR')


def tearDownModule():
    import os
    if 'value' in _HOST_STATE:
        os.environ['STATE_SPACE_HOST_STATE_DIR'] = _HOST_STATE.pop('value')


if __name__ == '__main__':
    unittest.main()
