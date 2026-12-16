"""The root scenario scripts stay importable, and run wherever native GPU tests run.

``test_cascade.py`` and ``test_invariants.py`` are scripts, not unittest modules. They used to
run only as two commands of the release gate, so nothing else noticed when one stopped working.
A CPU job now imports both and builds every scenario, which needs no adapter. A GPU job runs
each script to its exit code, as the gate did.
"""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np

from tests.gpu_support import requires_gpu

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ('test_cascade.py', 'test_invariants.py')
# Each script finished in seconds in the gate report of 2026-10-13. The limit leaves room for
# the supervisor's CPU cap, and two of them still fit the step that runs the Python suite.
SCRIPT_DEADLINE_SECONDS = 240


def load(name):
    """Import a root script under a name that cannot collide with a module in tests/."""
    module_name = 'root_scenario_' + Path(name).stem
    if module_name in sys.modules:
        return sys.modules[module_name]
    spec = importlib.util.spec_from_file_location(module_name, ROOT / name)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module  # A dataclass resolves its annotations through sys.modules.
    path = list(sys.path)
    try:
        spec.loader.exec_module(module)
    except BaseException:
        del sys.modules[module_name]
        raise
    finally:
        sys.path[:] = path  # test_cascade.py prepends its folder, for use as a script.
    return module


class RootScenarioSourceTests(unittest.TestCase):
    """No adapter: these run in hosted CI."""

    def test_every_root_test_script_is_covered_here(self):
        self.assertEqual(sorted(path.name for path in ROOT.glob('test_*.py')), sorted(SCRIPTS))

    def test_cascade_grid_builds_as_its_scenario_describes(self):
        cascade = load('test_cascade.py')
        grid = cascade.build_cascade_grid()
        self.assertEqual((grid.dtype, grid.shape), (np.dtype(np.uint32), (128 * 128,)))
        counts = cascade.count_materials(grid)
        self.assertEqual((counts['wood'], counts['stone'], counts['air']), (25, 7, 128 * 128 - 32))
        self.assertGreater(cascade.total_thermal(grid), 0)
        self.assertTrue(callable(cascade.main))

    def test_every_invariant_scenario_builds_its_grid(self):
        invariants = load('test_invariants.py')
        names = [scenario.name for scenario in invariants.SCENARIOS]
        self.assertGreaterEqual(len(names), 18)
        self.assertEqual(len(set(names)), len(names))
        for scenario in invariants.SCENARIOS:
            with self.subTest(scenario=scenario.name):
                grid = scenario.build()
                self.assertEqual((grid.dtype, grid.shape), (np.dtype(np.uint32), (invariants.N,)))
                self.assertGreater(scenario.ticks, 0)
                self.assertTrue(callable(scenario.check))
        self.assertTrue(callable(invariants.main))


@requires_gpu
class RootScenarioScriptTests(unittest.TestCase):
    """Each script as its own process, with a deadline that ends its whole process tree."""

    def run_script(self, name):
        from engine.verify import run_with_heartbeat
        from scripts.verification_step import run_step
        with tempfile.TemporaryDirectory() as logs:
            # The script's output goes to files, so a supervisor's stall check needs these lines.
            result = run_with_heartbeat(lambda: run_step(
                [sys.executable, '-B', name], cwd=ROOT, deadline=SCRIPT_DEADLINE_SECONDS,
                stdout_log=Path(logs) / 'stdout.log', stderr_log=Path(logs) / 'stderr.log'), stream=sys.stderr)
        self.assertEqual(result['exitCode'], 0,
                         f"{name}: {result.get('error', 'failed')}\n{result['stdout'][-4000:]}\n{result['stderr'][-4000:]}")
        return result['stdout']

    def test_cascade_conserves_energy_and_replays(self):
        self.assertIn('ALL CONSERVATION TESTS PASSED', self.run_script('test_cascade.py'))

    def test_invariant_scenarios_pass(self):
        self.assertIn('ALL INVARIANT SCENARIOS PASSED', self.run_script('test_invariants.py'))


if __name__ == '__main__':
    unittest.main()
