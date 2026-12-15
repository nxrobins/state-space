"""The release gate runs as supervised stages and leaves a report that can be trusted.

No test here starts a supervisor, a GPU, a browser or npm. Each stage's supervised job is
replaced by an in-process call and each step by a recorded result. The one exception says so:
it starts two small Python processes.
"""
import ast
import contextlib
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock

from engine import verify
from scripts.verification_step import KILL_GRACE_SECONDS, StepNotContained

REPOSITORY = Path(__file__).resolve().parent.parent
PASSED = {'exitCode': 0, 'wallSeconds': 0.5, 'stdout': 'passed\n', 'stderr': ''}
# Stand-ins for the three executables; no test runs them.
TOOLS = {'python': '/opt/tools/python', 'npm': '/opt/tools/npm', 'node': '/opt/tools/node'}
STAGES = ['cpu', 'native', 'clients', 'evaluation']
# Readings that the supervisor's preflight accepts.
QUIET_HOST = {'freeMemoryMiB': 32768.0, 'hostCpuPercent': 4.0}
QUIET_GPU = {'temperatureC': 48.0, 'utilizationPercent': 0.0, 'freeMemoryMiB': 8192.0, 'powerW': 30.0}


def strings(value):
    """Every string in a decoded report, keys included."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield key
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)


def holds_directory(text, directory):
    """Whether text holds this directory, and not a longer name that only starts like it.

    On Linux the temporary directory is /tmp and tempfile names its folders tmpXXXXXXXX, so a
    scrubbed path reads <temp>/tmp08w5jz22: the characters "/tmp" are there, the directory is not.
    """
    return re.search(re.escape(directory) + r'(?![\w.-])', text) is not None


class CutShort:
    """A text file that takes 100 characters and then stops the process, as a kill during a write would."""

    def __init__(self, stream):
        self.stream = stream
        self.room = 100

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.stream.close()
        return False

    def __getattr__(self, name):
        return getattr(self.stream, name)

    def write(self, text):
        self.stream.write(text[:self.room])
        self.room -= len(text)
        if self.room <= 0:
            self.stream.flush()
            raise SystemExit(125)
        return len(text)


class GateCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.temp = Path(directory.name).resolve()
        self.root = self.temp / 'checkout'
        self.root.mkdir()
        self.report_path = self.temp / 'evidence' / 'gate.json'
        self.tools = dict(TOOLS)
        self.outcomes = {}  # Text found in a command -> its result, or an exception to raise.
        self.receipts = {}  # Stage -> fields added to its supervisor receipt; None leaves no receipt.
        self.steps = []     # (command, options, STATE_SPACE_REQUIRE_GPU) for every step that started.
        self.launched = []  # Stages whose job was started.
        self.settle = 0     # Seconds the gate waits before each look at the host between stages.
        self.host = []      # What it then reads from the host, in order; after these a quiet host.
        self.gpu = []       # What it reads from the GPU likewise; an exception is raised instead.
        self.events = []    # Each stage as its job starts, and every wait and GPU reading between.
        self.during_step = lambda index: None
        # The gate saves its report after every step. These tests check what the report says,
        # not that each save reached the disk, and together they would make some 300 synchronous
        # flushes, which take seconds on a slow drive. ReportWriteTests keeps the real flush.
        flush = mock.patch.object(os, 'fsync', lambda descriptor: None)
        flush.start()
        self.addCleanup(flush.stop)

    def step(self, command, **options):
        self.steps.append((list(command), options, os.environ.get('STATE_SPACE_REQUIRE_GPU')))
        self.during_step(len(self.steps) - 1)
        text = ' '.join(command)
        for marker, outcome in self.outcomes.items():
            if marker in text:
                if isinstance(outcome, BaseException):
                    raise outcome
                return dict(outcome)
        return dict(PASSED)

    def host_patches(self):
        """No test reads this host or its GPU: the gate is given self.host and self.gpu instead."""
        case = self

        def reading(queue, quiet):
            value = queue.pop(0) if queue else quiet
            if isinstance(value, BaseException):
                raise value
            return dict(value)

        class Health:
            primed = False

            def sample(self):
                if not self.primed:  # As on Windows, the first sample has no processor reading.
                    self.primed = True
                    return {**QUIET_HOST, 'hostCpuPercent': None}
                return reading(case.host, QUIET_HOST)

        def gpu_sample():
            case.events.append('gpu')
            return reading(case.gpu, QUIET_GPU)

        return (mock.patch('scripts.verification_health.HostHealth', Health),
                mock.patch('scripts.verification_health.gpu_sample', gpu_sample),
                mock.patch.object(verify, 'STAGE_SETTLE_SECONDS', self.settle))

    @contextlib.contextmanager
    def clock(self):
        """Replace the gate's clock: a wait takes no time, moves the clock and is recorded."""
        now = [1000.0]

        def sleep(seconds):
            now[0] += seconds
            self.events.append(seconds)

        with mock.patch.object(verify, 'time', types.SimpleNamespace(monotonic=lambda: now[0], sleep=sleep)):
            yield

    def launch(self, stage, report_path, run_directory, browser_cli=None):
        self.launched.append(stage.name)
        self.events.append(stage.name)
        receipt = {'id': 'f' * 32, 'containment': 'in-process stand-in', 'passed': False}
        try:
            receipt['exitCode'] = verify.run_stage(stage.name, report_path, run_directory / 'steps', browser_cli)
            receipt['passed'] = receipt['exitCode'] == 0
        except SystemExit:  # Stands in for the supervisor stopping the stage's process.
            receipt['error'] = 'Timeout or missing progress'
        extra = self.receipts.get(stage.name, {})
        if extra is not None:
            folder = run_directory / stage.name
            folder.mkdir(parents=True)
            (folder / 'report.json').write_text(json.dumps({**receipt, **extra}), encoding='utf-8')
        return 0 if receipt['passed'] else 1

    def report(self):
        return json.loads(self.report_path.read_text(encoding='utf-8')) if self.report_path.exists() else None

    def gate(self, *arguments, report=True, live=False):
        """Run the gate; return its exit code, what it printed and the report at self.report_path."""
        argv = ['verify', *(['--report', str(self.report_path)] if report else []), *arguments]
        output = io.StringIO()
        with contextlib.ExitStack() as stack:
            for patch in (mock.patch.object(sys, 'argv', argv), mock.patch.object(verify, 'ROOT', self.root),
                          *self.host_patches(),
                          mock.patch.object(verify, 'launch_stage', self.launch),
                          mock.patch.object(verify, 'require_stage_job'),
                          mock.patch.object(verify, 'tool_paths', return_value=self.tools),
                          mock.patch('scripts.verification_guard.assert_runtime_not_blocked'),
                          mock.patch('scripts.verification_job.live_job', return_value=live),
                          mock.patch('scripts.verification_step.run_step', self.step),
                          mock.patch.dict(os.environ), contextlib.redirect_stdout(output)):
                stack.enter_context(patch)
            os.environ.pop('STATE_SPACE_REQUIRE_GPU', None)
            code = verify.main()
        return code, output.getvalue(), self.report()

    def refused(self, *arguments, **options):
        """Run the gate expecting argparse to refuse it; return what it printed to stderr."""
        errors = io.StringIO()
        with self.assertRaises(SystemExit) as stopped, contextlib.redirect_stderr(errors):
            self.gate(*arguments, **options)
        self.assertEqual(stopped.exception.code, 2)
        return errors.getvalue()


class GateShapeTests(unittest.TestCase):
    def test_each_stage_fits_one_supervisor_job(self):
        # One job used to be given 1,800 s for steps whose own deadlines added up to 4,440 s.
        stages = verify.gate_stages(Path('report.json'))
        self.assertEqual([stage.name for stage in stages], STAGES)
        for stage in stages:
            with self.subTest(stage=stage.name):
                deadlines = [deadline for _, _, deadline in stage.steps]
                self.assertGreaterEqual(min(deadlines), verify.MINIMUM_STEP_SECONDS)
                self.assertLess(sum(deadlines), stage.timeout - verify.STAGE_RESERVE_SECONDS)
                self.assertLessEqual(stage.timeout, verify.SUPERVISOR_LIMIT_SECONDS)
        # The limit is the supervisor's, not the gate's: a change there must be weighed here.
        guard = (REPOSITORY / 'scripts/verification_guard.py').read_text(encoding='utf-8')
        self.assertIn(f'0 < args.timeout <= {verify.SUPERVISOR_LIMIT_SECONDS}', guard)

    def test_cpu_stage_starts_nothing_that_needs_an_adapter_or_a_browser(self):
        cpu, *others = verify.gate_stages(Path('report.json'))
        self.assertEqual((cpu.name, cpu.kind), ('cpu', 'cpu'))
        commands = ' '.join(' '.join(command) for _, command, _ in cpu.steps)
        for needs_more in ('unittest', 'test:native', 'test:demos', 'verify_adapter', 'verify_sdk', 'verify_browser', 'eval.verify'):
            self.assertNotIn(needs_more, commands)
        self.assertEqual({stage.kind for stage in others}, {'gpu'})
        # The first thing any GPU stage does is name the adapter and refuse a software one.
        self.assertEqual(others[0].steps[0][1], ['python', '-m', 'scripts.verify_adapter'])

    def test_every_command_starts_with_a_tool_the_gate_can_name(self):
        for stage in verify.gate_stages(Path('report.json'), 'agent-browser'):
            for cwd, command, _ in stage.steps:
                with self.subTest(command=command):
                    self.assertIn(command[0], verify.tool_paths())
                    self.assertTrue((REPOSITORY / cwd).is_dir())

    def test_gate_writers_name_no_tracked_checkpoint_path(self):
        # Their reports hold raw output and host paths. docs/checkpoints is tracked and holds
        # reviewed summaries, so no default may point there.
        for name in ('engine/verify.py', 'eval/verify.py', 'scripts/verify_sdk.py', 'scripts/verify_adapter.py'):
            tree = ast.parse((REPOSITORY / name).read_text(encoding='utf-8'))
            literals = [node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str)]
            with self.subTest(source=name):
                self.assertEqual([text for text in literals if 'docs/checkpoints' in text], [])

    def test_readme_counts_the_commands_the_gate_runs(self):
        stages = verify.gate_stages(Path('report.json'))
        readme = (REPOSITORY / 'README.md').read_text(encoding='utf-8')
        self.assertIn(f'{sum(len(stage.steps) for stage in stages)} commands in {len(stages)} supervised stages', readme)
        for stage in stages:
            self.assertIn(f'| `{stage.name}` | {stage.kind} | {len(stage.steps)} |', readme)

    def test_stage_runs_only_inside_its_own_kind_of_job(self):
        cpu, native, *_ = verify.gate_stages(Path('report.json'))
        for live, kind, stage, allowed in ((False, 'cpu', cpu, False), (True, 'gpu', cpu, False), (True, '', native, False),
                                           (True, 'cpu', cpu, True), (True, 'gpu', native, True)):
            with self.subTest(live=live, kind=kind, stage=stage.name), \
                 mock.patch('scripts.verification_job.live_job', return_value=live), \
                 mock.patch.dict(os.environ, {'STATE_SPACE_VERIFICATION_KIND': kind}):
                if allowed:
                    verify.require_stage_job(stage)
                else:
                    with self.assertRaisesRegex(RuntimeError, 'runs only inside'):
                        verify.require_stage_job(stage)


class ReportWriteTests(unittest.TestCase):
    def test_stop_during_a_save_keeps_the_last_complete_report(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'evidence' / 'gate.json'
            first = {'checks': [{'stdout': 'x' * 4096}], 'complete': False}
            verify.save_report(path, first)
            opened = Path.open

            def stopped_during_write(self, mode='r', *arguments, **options):
                stream = opened(self, mode, *arguments, **options)
                return CutShort(stream) if 'w' in mode else stream

            with mock.patch.object(Path, 'open', stopped_during_write), self.assertRaises(SystemExit):
                verify.save_report(path, {'checks': first['checks'] * 3, 'complete': True})
            self.assertEqual(verify.load_report(path), first)
            verify.save_report(path, {'checks': [], 'complete': True})
            self.assertEqual(verify.load_report(path), {'checks': [], 'complete': True})

    def test_report_reaches_the_disk_before_it_replaces_the_last_one(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'gate.json'
            verify.save_report(path, {'complete': False})
            order = []
            flushed, replaced = os.fsync, Path.replace

            def flush(descriptor):
                order.append(('flush', verify.load_report(path)))
                return flushed(descriptor)

            def replace(self, target):
                order.append(('replace', Path(target).name))
                return replaced(self, target)

            with mock.patch.object(os, 'fsync', flush), mock.patch.object(Path, 'replace', replace):
                verify.save_report(path, {'complete': True})
            # The new report is flushed under another name while the last one is still in place.
            self.assertEqual(order, [('flush', {'complete': False}), ('replace', 'gate.json')])
            self.assertEqual(verify.load_report(path), {'complete': True})

    def test_stage_records_real_steps(self):
        # Starts two short Python processes through the real step runner.
        stage = verify.Stage('probe', 'cpu', (
            ('.', ['python', '-c', "print('first step')"], 60),
            ('.', ['python', '-c', "import sys; print('second step', file=sys.stderr); raise SystemExit(3)"], 60)))
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            path = root / 'gate.json'
            verify.save_report(path, {'checks': []})
            output = io.StringIO()
            with mock.patch.object(verify, 'gate_stages', return_value=(stage,)), mock.patch.object(verify, 'require_stage_job'), \
                 mock.patch.object(verify, 'ROOT', root), contextlib.redirect_stdout(output):
                code = verify.run_stage('probe', path, root / 'logs')
            first, second = verify.load_report(path)['checks']
            self.assertEqual(code, 1)
            self.assertEqual((first['exitCode'], first['stdout'], first['command'][0], first['deadlineSeconds']),
                             (0, 'first step\n', 'python', 60))
            self.assertEqual(second['exitCode'], 3)
            self.assertIn('second step', second['stderr'])
            self.assertEqual(sorted(log.name for log in (root / 'logs').iterdir()),
                             ['probe-01.stderr.log', 'probe-01.stdout.log', 'probe-02.stderr.log', 'probe-02.stdout.log'])
            self.assertIn('  PASS', output.getvalue())
            self.assertIn('  FAIL: exit code 3', output.getvalue())


class GateRunTests(GateCase):
    def test_whole_gate_runs_every_stage_in_order_and_passes(self):
        code, output, report = self.gate()
        stages = verify.gate_stages(self.report_path)
        self.assertEqual(code, 0)
        self.assertEqual(self.launched, STAGES)
        # The first three words of a command hold no path.
        self.assertEqual([(check['stage'], check['cwd'], check['command'][:3]) for check in report['checks']],
                         [(stage.name, cwd, command[:3]) for stage in stages for cwd, command, _ in stage.steps])
        self.assertEqual({command[0] for command, _, _ in self.steps}, set(TOOLS.values()))
        self.assertEqual((report['reportVersion'], report['selection'], report['complete'], report['selectionPassed'], report['passed']),
                         (2, STAGES, True, True, True))
        self.assertEqual([(record['name'], record['kind'], record['recorded'], record['steps'], record['supervisorExitCode'])
                          for record in report['stages']],
                         [(stage.name, stage.kind, len(stage.steps), len(stage.steps), 0) for stage in stages])
        self.assertIs(report['sourceUnchangedDuringVerification'], True)
        self.assertIn('finishedAt', report)
        self.assertIn(f'Report: {self.report_path}', output)
        self.assertNotIn('Not a release result', output)

    def test_gpu_stages_require_an_adapter_and_the_cpu_stage_does_not(self):
        _, _, report = self.gate()
        kinds = {record['name']: record['kind'] for record in report['stages']}
        self.assertEqual([required for _, _, required in self.steps],
                         ['1' if kinds[check['stage']] == 'gpu' else None for check in report['checks']])

    def test_selected_stages_are_a_preflight_and_never_a_release_result(self):
        code, output, report = self.gate('--only', 'cpu')
        self.assertEqual((code, self.launched), (0, ['cpu']))
        self.assertEqual((report['selection'], report['selectionPassed'], report['complete'], report['passed']),
                         (['cpu'], True, False, False))
        self.assertNotIn('adapter', report)
        self.assertIn('Not a release result. Stages not run: native, clients, evaluation', output)
        for selection in ('cpu,cpu', 'gpu', ',', ''):
            with self.subTest(selection=selection):
                self.assertIn('at most once', self.refused('--only', selection))
        self.assertEqual(self.launched, ['cpu'])

    def test_failed_step_fails_the_gate_and_later_stages_still_run(self):
        self.outcomes['run lint'] = {'exitCode': 1, 'wallSeconds': 2.0, 'stdout': '', 'stderr': 'lint error\n'}
        code, output, report = self.gate()
        self.assertEqual((code, self.launched), (1, STAGES))
        self.assertEqual((report['complete'], report['selectionPassed'], report['passed']), (True, False, False))
        self.assertEqual([(check['command'], check['stderr']) for check in report['checks'] if check['exitCode'] != 0],
                         [(['npm', 'run', 'lint'], 'lint error\n')])
        self.assertIn('  FAIL: exit code 1', output)

    def test_step_stopped_at_its_deadline_keeps_partial_output_and_fails_closed(self):
        from eval.policy import EvaluationConfig
        self.outcomes['eval.verify'] = {'exitCode': None, 'wallSeconds': 900.0, 'error': 'Stopped at its 900 s deadline',
                                        'stdout': '12 adversaries rejected\n', 'stderr': 'partial diagnostic\n'}
        code, _, report = self.gate()
        self.assertEqual(code, 1)
        self.assertEqual((report['complete'], report['passed']), (True, False))
        stopped = report['checks'][-1]
        self.assertEqual((stopped['exitCode'], stopped['error']), (None, 'Stopped at its 900 s deadline'))
        self.assertIn('12 adversaries rejected', stopped['stdout'])
        self.assertIn('partial diagnostic', stopped['stderr'])
        started = {name: (command, options) for command, options, _ in self.steps
                   for name in ('eval.verify', 'scripts/verify_sdk.py', 'scripts.verify_browser') if name in command}
        evaluation, options = started['eval.verify']
        # The evaluation's own limit for one candidate has to fit inside the step that runs it.
        self.assertGreater(options['deadline'], EvaluationConfig().timeout_seconds)
        self.assertEqual(Path(evaluation[evaluation.index('--output') + 1]), self.report_path.with_name('gate-evaluation'))
        sdk, browser = started['scripts/verify_sdk.py'][0], started['scripts.verify_browser'][0]
        self.assertEqual(Path(sdk[sdk.index('--report') + 1]), self.report_path.with_name('gate-sdk.json'))
        self.assertEqual(browser[browser.index('--sdk-report') + 1], sdk[sdk.index('--report') + 1])
        self.assertEqual(Path(browser[browser.index('--output') + 1]), self.report_path.with_name('gate-browser'))

    def test_stage_stopped_by_its_supervisor_keeps_finished_steps_and_ends_the_gate(self):
        self.outcomes['npm test'] = SystemExit(125)
        code, output, report = self.gate()
        self.assertEqual((code, self.launched), (1, ['cpu']))
        self.assertEqual([check['command'] for check in report['checks']],
                         [['python', '-m', 'engine.lint'], ['python', '-m', 'ruff', 'check', '.']])
        cpu, *later = report['stages']
        self.assertEqual((cpu['recorded'], cpu['steps'], cpu['supervisorExitCode'], cpu['receipt']['error']),
                         (2, 10, 1, 'Timeout or missing progress'))
        self.assertEqual([(record['name'], record['recorded'], record['supervisorExitCode'], record['notStarted']) for record in later],
                         [(name, 0, None, 'the cpu stage did not run to its own exit') for name in STAGES[1:]])
        self.assertEqual((report['complete'], report['selectionPassed'], report['passed']), (False, False, False))
        self.assertIn('finishedAt', report)
        self.assertIn('Stage cpu did not run to its own exit: Timeout or missing progress. No later stage was started.', output)

    def test_stage_that_leaves_no_receipt_ends_the_gate(self):
        self.receipts['cpu'] = None
        code, output, report = self.gate()
        self.assertEqual((code, self.launched), (1, ['cpu']))
        self.assertIsNone(report['stages'][0]['receipt'])
        self.assertIn('no supervisor receipt', output)
        self.assertEqual((report['complete'], report['passed']), (False, False))

    def test_gate_waits_until_the_next_job_s_preflight_would_accept_the_host(self):
        # A job may run its GPU at up to 75 C, and the next job's preflight refuses one at 65 C.
        # A refusal ends the gate, so after a fixed pause of five seconds a warm GPU cost the
        # stages that had already run.
        self.settle = 5
        self.gpu = [{**QUIET_GPU, 'temperatureC': 72.0}, {**QUIET_GPU, 'temperatureC': 65.0}, {**QUIET_GPU, 'temperatureC': 64.0}]
        with self.clock():
            code, output, report = self.gate('--only', 'native,clients')
        self.assertEqual(code, 0)
        self.assertEqual(self.events, ['native', 5, 'gpu', 5, 'gpu', 5, 'gpu', 'clients'])
        native, clients = report['stages']
        self.assertIsNone(native['hostWait'])
        self.assertEqual(clients['hostWait'], {'seconds': 15.0, 'ready': True,
                                               'waitedFor': ['GPU temperature exceeds the verification budget']})
        self.assertEqual(output.count('Stage clients waits for the host, 300 s at most: '
                                      'GPU temperature exceeds the verification budget'), 1)

    def test_wait_applies_the_preflight_check_of_the_next_job_s_kind(self):
        self.settle = 5
        self.host = [{**QUIET_HOST, 'hostCpuPercent': 80.0}]
        self.gpu = [QUIET_GPU, {**QUIET_GPU, 'utilizationPercent': 40.0}, {**QUIET_GPU, 'freeMemoryMiB': 512.0}]
        cpu, native, *_ = verify.gate_stages(self.report_path)
        with self.clock(), contextlib.ExitStack() as stack, contextlib.redirect_stdout(io.StringIO()):
            for patch in self.host_patches():
                stack.enter_context(patch)
            waited = verify.wait_for_host(native)
            self.assertEqual(waited, {'seconds': 20.0, 'ready': True, 'waitedFor': [
                'Host CPU is busy before launch', 'GPU is busy before launch', 'Less than 1 GiB GPU memory available']})
            # A cpu job's preflight reads no GPU, and neither does the wait before one.
            self.host = [{**QUIET_HOST, 'hostCpuPercent': 51.0}]
            self.gpu = [{**QUIET_GPU, 'temperatureC': 90.0}]
            del self.events[:]
            self.assertEqual(verify.wait_for_host(cpu), {'seconds': 10.0, 'ready': True, 'waitedFor': ['Host CPU is busy before launch']})
            self.assertEqual(self.events, [5, 5])

    def test_host_that_does_not_settle_is_left_to_the_supervisor(self):
        # The gate never decides for the supervisor: when the time is up it starts the job, and
        # the job's own preflight accepts or refuses the host.
        self.settle = 5
        refusal = 'GPU temperature exceeds the verification budget'
        looks = verify.STAGE_SETTLE_LIMIT_SECONDS // 5
        self.gpu = [{**QUIET_GPU, 'temperatureC': 70.0}] * (looks + 10)
        self.receipts['clients'] = {'error': refusal}
        with self.clock():
            code, output, report = self.gate('--only', 'native,clients,evaluation')
        self.assertEqual((code, self.launched), (1, ['native', 'clients']))
        self.assertEqual(self.events, ['native', *[5, 'gpu'] * looks, 'clients'])
        self.assertEqual(report['stages'][1]['hostWait'], {'seconds': float(verify.STAGE_SETTLE_LIMIT_SECONDS), 'ready': False,
                                                           'waitedFor': [refusal]})
        self.assertIn(f'Stage clients did not run to its own exit: {refusal}. No later stage was started.', output)
        self.assertEqual(report['stages'][2]['notStarted'], 'the clients stage did not run to its own exit')

    def test_reading_that_cannot_be_taken_does_not_hold_the_gate(self):
        # The supervisor takes its own readings, and refuses the job when it cannot.
        self.settle = 5
        self.gpu = [RuntimeError(f"no telemetry from {self.root / 'tools'}")]
        with self.clock():
            code, _, report = self.gate('--only', 'native,clients')
        self.assertEqual((code, self.events), (0, ['native', 5, 'gpu', 'clients']))
        self.assertEqual(report['stages'][1]['hostWait'], {'seconds': 5.0, 'ready': False, 'waitedFor': [
            'host readings unavailable: no telemetry from <checkout>' + os.sep + 'tools']})

    def test_report_stays_incomplete_until_the_gate_itself_finishes(self):
        launch = self.launch

        def interrupted(stage, *arguments):
            if stage.name == 'native':
                raise KeyboardInterrupt
            return launch(stage, *arguments)

        self.launch = interrupted
        with self.assertRaises(KeyboardInterrupt):
            self.gate()
        report = self.report()
        self.assertEqual({check['stage'] for check in report['checks']}, {'cpu'})
        self.assertEqual((report['complete'], report['passed']), (False, False))
        self.assertNotIn('finishedAt', report)
        self.assertNotIn('selectionPassed', report)

    def test_stage_out_of_time_starts_nothing_it_cannot_finish(self):
        stage = verify.gate_stages(self.report_path)[0]
        clock = types.SimpleNamespace(now=1000.0)
        ends = clock.now + stage.timeout - verify.STAGE_RESERVE_SECONDS

        def spend(index):
            # The first step returns with 30 s of the stage left, the second with 5 s.
            clock.now = ends - (30.5, 5)[index]

        self.during_step = spend
        with mock.patch.object(verify, 'time', types.SimpleNamespace(monotonic=lambda: clock.now, sleep=lambda _seconds: None)):
            code, output, report = self.gate('--only', 'cpu')
        self.assertEqual(code, 1)
        self.assertEqual([options['deadline'] for _, options, _ in self.steps], [stage.steps[0][2], 30])
        ran, shortened, *skipped = report['checks']
        self.assertEqual((ran['deadlineSeconds'], shortened['deadlineSeconds']), (stage.steps[0][2], 30))
        self.assertEqual(len(skipped), len(stage.steps) - 2)
        for check in skipped:
            self.assertEqual((check['exitCode'], check['notStarted'], check['error']),
                             (None, True, 'Not started: the stage had no time left for it'))
            self.assertNotIn('deadlineSeconds', check)
        self.assertEqual((report['complete'], report['selectionPassed']), (False, False))
        self.assertIn('  FAIL: Not started', output)

    def test_step_that_cannot_be_stopped_blocks_the_rest_of_its_stage(self):
        self.outcomes['run lint'] = StepNotContained('The step was still running after its job was terminated')
        code, _, report = self.gate('--only', 'cpu')
        commands = [check['command'] for check in report['checks']]
        index = commands.index(['npm', 'run', 'lint'])
        self.assertEqual(code, 1)
        self.assertEqual(len(self.steps), index + 1)
        self.assertEqual((report['checks'][index]['exitCode'], report['checks'][index]['error']),
                         (None, 'The step was still running after its job was terminated'))
        self.assertEqual(len(commands), len(verify.gate_stages(self.report_path)[0].steps))
        for check in report['checks'][index + 1:]:
            self.assertIs(check['notStarted'], True)
            self.assertIn('an earlier step could not be stopped', check['error'])

    def test_stage_goes_quiet_about_a_step_that_outlives_its_deadline(self):
        # run_step returns by the step's deadline plus the time it allows for ending the step's
        # processes. A step still running later is stuck, and a stage that kept reporting it would
        # hold its job open until the job's timeout. The supervisor stops a job that prints
        # nothing, so the stage goes quiet.
        stage = verify.gate_stages(self.report_path)[0]
        last = len(stage.steps) - 1
        returns_by = stage.steps[last][2] + KILL_GRACE_SECONDS
        beat = verify.HEARTBEAT_SECONDS
        clock = types.SimpleNamespace(now=1000.0, tick=0, release_at=None)
        release = threading.Event()
        run_with_heartbeat = verify.run_with_heartbeat

        def monotonic():
            now = clock.now
            clock.now += clock.tick
            if clock.tick and now >= clock.release_at:
                clock.tick = 0
                release.set()
            return now

        def heartbeat(run, **options):
            if len(self.steps) < last:
                return run_with_heartbeat(run, **options)
            # While the last step runs, each look at the clock is one heartbeat after the one
            # before it. The step returns two minutes later than run_step should have.
            clock.tick, clock.release_at = beat, clock.now + returns_by + 120
            return run_with_heartbeat(run, heartbeat=0.01, **options)

        self.during_step = lambda index: index == last and release.wait(30)
        with mock.patch.object(verify, 'time', types.SimpleNamespace(monotonic=monotonic, sleep=lambda _seconds: None)), \
             mock.patch.object(verify, 'run_with_heartbeat', heartbeat):
            code, output, _ = self.gate('--only', 'cpu')
        reported = [int(seconds) for seconds in re.findall(r'still running \((\d+) s\)', output.rpartition('Verify (')[2])]
        self.assertEqual((code, release.is_set()), (0, True))
        # Reported at every heartbeat while run_step may still be at work, and quiet within one more.
        self.assertEqual(reported[:returns_by // beat], list(range(beat, returns_by + 1, beat)))
        self.assertLessEqual(reported[-1], returns_by + beat)

    def test_adapter_identity_is_kept_and_a_software_adapter_fails_the_gate(self):
        hardware = {'adapter': {'adapter_type': 'DiscreteGPU', 'device': 'Example GPU', 'backend_type': 'Vulkan'}, 'hardware': True}
        software = {'adapter': {'adapter_type': 'CPU', 'device': 'llvmpipe'}, 'hardware': False,
                    'error': "adapter type 'CPU' is not hardware (llvmpipe)"}
        for name, printed, exit_code, expected in (('hardware', 'a notice\n' + json.dumps(hardware) + '\n', 0, hardware),
                                                   ('software', json.dumps(software) + '\n', 1, software),
                                                   ('silent', 'no adapter line\n', 1, None)):
            with self.subTest(adapter=name):
                self.report_path = self.temp / 'evidence' / f'{name}.json'
                self.outcomes['scripts.verify_adapter'] = {**PASSED, 'exitCode': exit_code, 'stdout': printed}
                code, _, report = self.gate()
                self.assertEqual((code, report['adapter'], report['passed']), (exit_code, expected, exit_code == 0))

    def test_report_names_no_host_directory(self):
        # What a Linux run leaves of a folder that tempfile made in /tmp, and what a leak looks like.
        self.assertFalse(holds_directory('<temp>/tmp08w5jz22/evidence/gate-sdk.json', '/tmp'))
        self.assertTrue(holds_directory('see /tmp/tmp08w5jz22/evidence/gate-sdk.json', '/tmp'))
        places = (self.root, Path.home(), Path(tempfile.gettempdir()))
        leak = '\n'.join(f'{place / "private" / "file.txt"} {(place / "private").as_posix()}' for place in places)
        self.tools = {name: str(Path.home() / 'tools' / name) for name in TOOLS}
        self.outcomes['engine.lint'] = {**PASSED, 'stdout': leak, 'stderr': json.dumps(leak)}
        self.outcomes['run lint'] = {'exitCode': None, 'wallSeconds': 1.0, 'stdout': '', 'stderr': '',
                                     'error': f'Could not start: {Path.home() / "tools" / "npm"}'}
        self.receipts['evaluation'] = {'cleanupError': f'Workload termination failed: {self.root / "dist"}'}
        _, _, report = self.gate('--browser-cli', str(Path.home() / 'tools' / 'agent-browser'))
        found = [text.lower() for text in strings(report)]
        for place in (*places, self.temp, *self.tools.values()):
            place = Path(place)
            for spelling in (str(place), place.as_posix(), str(place).replace('\\', '\\\\')):
                with self.subTest(spelling=spelling):
                    self.assertEqual([text for text in found if holds_directory(text, spelling.lower())], [])
        for label in ('<checkout>', '<home>', '<temp>'):
            self.assertTrue(any(label in text for text in found), label)
        # The commands are the gate's own words for them, not this host's executables.
        self.assertEqual({check['command'][0] for check in report['checks']}, set(TOOLS))
        self.assertEqual(report['runDirectory'].split('/')[:3], ['dist', 'verification', 'release-gate'])

    def test_default_report_goes_to_a_new_folder_under_dist_verification(self):
        for _ in range(2):
            code, output, _ = self.gate('--only', 'cpu', report=False)
            self.assertEqual(code, 0)
        folders = sorted((self.root / 'dist/verification/release-gate').iterdir())
        self.assertEqual(len(folders), 2)
        for folder in folders:
            report = json.loads((folder / 'verification.json').read_text(encoding='utf-8'))
            self.assertEqual(report['runDirectory'], folder.relative_to(self.root).as_posix())
            self.assertTrue((folder / 'cpu' / 'report.json').is_file())
        self.assertTrue(any(f'Report: {folder / "verification.json"}' in output for folder in folders), output)
        # Nothing was written to docs/checkpoints or anywhere else in the checkout.
        self.assertEqual([entry.name for entry in self.root.iterdir()], ['dist'])

    def test_existing_report_is_never_overwritten(self):
        self.report_path.parent.mkdir(parents=True)
        self.report_path.write_text('earlier evidence', encoding='utf-8')
        self.assertIn('never overwritten', self.refused())
        self.assertEqual(self.report_path.read_text(encoding='utf-8'), 'earlier evidence')
        self.assertEqual(self.launched, [])

    def test_gate_does_not_run_inside_a_verification_job(self):
        self.assertIn('outside a verification job', self.refused(live=True))
        self.assertEqual(self.launched, [])
        self.assertIsNone(self.report())

    def test_missing_tool_stops_the_gate_before_any_stage(self):
        self.tools['npm'] = None
        with self.assertRaisesRegex(RuntimeError, 'npm and node are required'):
            self.gate()
        self.assertEqual(self.launched, [])
        self.assertIsNone(self.report())

    def test_stage_entry_needs_its_job_and_both_paths(self):
        arguments = ['verify', '--run-stage', 'cpu', '--report', str(self.report_path)]
        with mock.patch('scripts.verification_guard.assert_runtime_not_blocked'), \
             mock.patch('scripts.verification_job.live_job', return_value=False), \
             mock.patch('scripts.verification_step.run_step', self.step), mock.patch.dict(os.environ):
            with mock.patch.object(sys, 'argv', arguments), self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                verify.main()
            with mock.patch.object(sys, 'argv', [*arguments, '--logs', str(self.temp / 'logs')]), \
                 self.assertRaisesRegex(RuntimeError, 'runs only inside'):
                verify.main()
        self.assertEqual(self.steps, [])
        self.assertIsNone(self.report())


if __name__ == '__main__':
    unittest.main()
