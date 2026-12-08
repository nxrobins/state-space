"""A step of a verification job is one process tree with a real deadline.

These tests start real child processes: small Python programs that print and sleep. Each
carries a marker in its command line, so a test can look for anything it left behind. Nothing
here uses a GPU, a browser or the network.
"""
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest import mock
import uuid

import psutil

from scripts import verification_step
from scripts.verification_job import live_job
from scripts.verification_step import StepNotContained, run_step

ROOT = Path(__file__).resolve().parent.parent
# Only the deadline can end these trees inside a test; no test waits this long.
SLEEP_SECONDS = 120
# Time for an interpreter to start and spawn its child under the supervisor's CPU cap.
DEADLINE_SECONDS = 5
SLEEPER = f'import time; time.sleep({SLEEP_SECONDS})'
# A parent that starts a child and then stays alive: the shape of npm.cmd with node below it.
TREE = (
    'import subprocess, sys, time\n'
    "print('parent started', flush=True)\n"
    f"child = subprocess.Popen([sys.executable, '-c', {SLEEPER!r}, sys.argv[1]])\n"
    "print('child started', flush=True)\n"
    f'time.sleep({SLEEP_SECONDS})\n')
# A parent that leaves a helper running and exits normally.
LEFTOVER = (
    'import subprocess, sys\n'
    f"subprocess.Popen([sys.executable, '-c', {SLEEPER!r}, sys.argv[1]])\n"
    "print('left a helper', flush=True)\n")


class StepTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)
        self.marker = 'state-space-step-' + uuid.uuid4().hex
        self.stdout_log = self.work / 'logs/step.stdout.log'
        self.stderr_log = self.work / 'logs/step.stderr.log'

    def step(self, command, deadline=60, **options):
        return run_step(command, cwd=self.work, deadline=deadline, stdout_log=self.stdout_log,
                        stderr_log=self.stderr_log, **options)

    def survivors(self, seconds=15):
        """Processes that still carry this test's marker once the system had time to remove them."""
        ends = time.monotonic() + seconds
        while True:
            alive = [process.info['pid'] for process in psutil.process_iter(['pid', 'cmdline'])
                     if any(self.marker in part for part in process.info['cmdline'] or ())]
            if not alive or time.monotonic() > ends:
                return alive
            time.sleep(0.2)

    def assert_stopped_at_deadline(self, result, seconds):
        self.assertIsNone(result['exitCode'])
        self.assertEqual(result['error'], f'Stopped at its {DEADLINE_SECONDS} s deadline')
        # What the tree printed before the deadline is kept, and shows the child existed.
        self.assertEqual(result['stdout'], 'parent started\nchild started\n')
        self.assertLess(seconds, SLEEP_SECONDS / 2)
        self.assertEqual(self.survivors(), [])

    def test_exit_code_and_both_streams_are_returned_and_logged(self):
        result = self.step([sys.executable, '-c',
                            "import sys; print('to stdout'); print('to stderr', file=sys.stderr); raise SystemExit(3)"])
        self.assertEqual(result['exitCode'], 3)
        self.assertNotIn('error', result)
        self.assertEqual(result['stdout'], 'to stdout\n')
        self.assertIn('to stderr\n', result['stderr'])
        self.assertEqual(self.stdout_log.read_bytes().replace(b'\r\n', b'\n'), b'to stdout\n')
        self.assertGreater(result['wallSeconds'], 0)
        if os.name == 'nt':
            self.assertGreaterEqual(result['cpuSeconds'], 0)
            self.assertGreater(result['peakMemoryMiB'], 0)

    def test_step_runs_in_its_directory_with_its_environment(self):
        result = self.step([sys.executable, '-c', "import os; print(os.getcwd()); print(os.environ['STEP_TEST_VALUE'])"],
                           env={**os.environ, 'STEP_TEST_VALUE': self.marker})
        self.assertEqual(result['exitCode'], 0, result)
        directory, value = result['stdout'].splitlines()
        self.assertEqual(Path(directory).resolve(), self.work.resolve())
        self.assertEqual(value, self.marker)

    @unittest.skipUnless(os.name == 'nt', 'A .cmd launcher is the Windows case; the next test covers POSIX')
    def test_cmd_launcher_tree_is_stopped_at_its_deadline(self):
        # subprocess.run(capture_output=True, timeout=...) stops cmd.exe here and then waits for the
        # interpreter below it, which is how a hung npm.cmd step used to hold the release gate.
        parent = self.work / 'parent.py'
        parent.write_text(TREE, encoding='utf-8')
        launcher = self.work / f'{self.marker}.cmd'
        launcher.write_text(f'@echo off\r\n"{sys.executable}" -u "{parent}" {self.marker}\r\n', encoding='utf-8')
        started = time.monotonic()
        result = self.step([launcher], deadline=DEADLINE_SECONDS)
        self.assert_stopped_at_deadline(result, time.monotonic() - started)

    @unittest.skipIf(os.name == 'nt', 'The .cmd launcher test stops the same tree with one more level')
    def test_process_tree_is_stopped_at_its_deadline(self):
        started = time.monotonic()
        result = self.step([sys.executable, '-u', '-c', TREE, self.marker], deadline=DEADLINE_SECONDS)
        self.assert_stopped_at_deadline(result, time.monotonic() - started)

    @unittest.skipUnless(os.name == 'nt', 'Only a Windows job ends what a finished step left running')
    def test_helper_left_by_a_finished_step_is_stopped(self):
        result = self.step([sys.executable, '-u', '-c', LEFTOVER, self.marker])
        self.assertEqual(result['exitCode'], 0, result)
        self.assertEqual(result['stdout'], 'left a helper\n')
        self.assertEqual(self.survivors(), [])

    def test_output_past_its_bound_stops_the_step(self):
        flood = f"import sys, time; sys.stdout.write('x' * 5000); sys.stdout.flush(); time.sleep({SLEEP_SECONDS})"
        started = time.monotonic()
        with mock.patch.object(verification_step, 'OUTPUT_LIMIT_BYTES', 1000):
            result = self.step([sys.executable, '-c', flood, self.marker])
        self.assertIsNone(result['exitCode'])
        self.assertEqual(result['error'], 'Stopped: output exceeds its bound')
        self.assertLess(time.monotonic() - started, SLEEP_SECONDS / 2)
        self.assertEqual(self.survivors(), [])

    def test_long_output_keeps_its_end_and_names_the_log(self):
        with mock.patch.object(verification_step, 'CAPTURE_LIMIT_BYTES', 100):
            result = self.step([sys.executable, '-c', "print('a' * 500 + 'THE END')"])
        self.assertEqual(result['exitCode'], 0, result)
        note, kept = result['stdout'].split('\n', 1)
        self.assertRegex(note, r'^\[\d+ earlier bytes are in step\.stdout\.log\]$')
        self.assertTrue(kept.endswith('THE END\n'))
        self.assertLessEqual(len(kept), 100)
        self.assertIn(b'a' * 500 + b'THE END', self.stdout_log.read_bytes())

    def test_program_that_cannot_start_is_a_failed_step(self):
        result = self.step([self.work / 'no-such-program'])
        self.assertIsNone(result['exitCode'])
        self.assertRegex(result['error'], '^Could not start: ')
        self.assertEqual((result['stdout'], result['stderr']), ('', ''))

    @unittest.skipUnless(os.name == 'nt', 'Windows jobs')
    def test_step_that_cannot_be_given_a_job_is_not_run(self):
        from scripts import verification_guard
        with mock.patch.object(verification_guard, 'WindowsJob', side_effect=OSError('no job')), \
             mock.patch.object(verification_step.subprocess, 'Popen') as child:
            with self.assertRaisesRegex(StepNotContained, 'Could not create a job'):
                self.step([sys.executable, '-c', SLEEPER, self.marker])
            child.assert_not_called()
        with mock.patch.object(verification_guard.WindowsJob, 'assign_and_resume', side_effect=OSError('denied')):
            with self.assertRaisesRegex(StepNotContained, 'Could not place the step in its job: denied'):
                self.step([sys.executable, '-c', SLEEPER, self.marker])
        # The child was created suspended and never joined the job, so only the runner could end it.
        self.assertEqual(self.survivors(), [])

    @unittest.skipUnless(live_job(), 'Only meaningful inside a supervisor job')
    def test_step_inside_a_supervisor_job_is_still_inside_it(self):
        # A gate step such as npm test asks this before it runs. If the step's own job hid the
        # supervisor's, every step would try to start a second supervisor and be refused.
        result = run_step([sys.executable, '-B', '-m', 'scripts.verification_job'], cwd=ROOT, deadline=60,
                          stdout_log=self.stdout_log, stderr_log=self.stderr_log)
        self.assertEqual(result['exitCode'], 0, result)


if __name__ == '__main__':
    unittest.main()
