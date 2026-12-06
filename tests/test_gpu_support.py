"""CPU discovery must never touch a native adapter."""
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import textwrap
import types
import unittest
from unittest.mock import patch

from tests import gpu_support


class GpuSelectionTests(unittest.TestCase):
    def test_cpu_mode_skips_before_adapter_discovery(self):
        for required in ('', '0'):
            with self.subTest(required=required), patch.dict(os.environ, {
                'STATE_SPACE_VERIFICATION_KIND': 'cpu', 'STATE_SPACE_REQUIRE_GPU': required,
            }), patch.object(gpu_support, 'adapter_error') as probe:
                test = gpu_support.requires_gpu(lambda: None)
                self.assertTrue(test.__unittest_skip__)
                probe.assert_not_called()

    def test_cpu_gpu_conflict_and_invalid_policy_fail_before_adapter_discovery(self):
        for required in ('1', 'invalid'):
            with self.subTest(required=required), patch.dict(os.environ, {
                'STATE_SPACE_VERIFICATION_KIND': 'cpu', 'STATE_SPACE_REQUIRE_GPU': required,
            }), patch.object(gpu_support, 'adapter_error') as probe:
                with self.assertRaises(RuntimeError):
                    gpu_support.requires_gpu(lambda: None)
                probe.assert_not_called()

    def test_explicit_gpu_mode_keeps_success_and_missing_adapter_failure(self):
        with patch.dict(os.environ, {
            'STATE_SPACE_VERIFICATION_KIND': 'gpu', 'STATE_SPACE_REQUIRE_GPU': '1',
        }), patch.object(gpu_support, 'adapter_error', return_value=None) as probe:
            def target():
                pass
            self.assertIs(gpu_support.requires_gpu(target), target)
            probe.assert_called_once()
            probe.return_value = 'unavailable'
            with self.assertRaisesRegex(RuntimeError, 'no WebGPU adapter'):
                gpu_support.requires_gpu(target)

    def test_optional_adapter_behavior_outside_cpu_job(self):
        with patch.dict(os.environ, {
            'STATE_SPACE_VERIFICATION_KIND': '', 'STATE_SPACE_REQUIRE_GPU': '0',
        }), patch.object(gpu_support, 'adapter_error', return_value='unavailable'):
            self.assertTrue(gpu_support.requires_gpu(lambda: None).__unittest_skip__)

    def test_required_gpu_rejects_a_software_adapter_that_optional_mode_accepts(self):
        def target():
            pass
        required = {'STATE_SPACE_VERIFICATION_KIND': 'gpu', 'STATE_SPACE_REQUIRE_GPU': '1'}
        optional = {'STATE_SPACE_VERIFICATION_KIND': '', 'STATE_SPACE_REQUIRE_GPU': '0'}
        software = ({'adapter_type': 'CPU', 'device': 'llvmpipe', 'backend_type': 'Vulkan'}, None)
        with patch.object(gpu_support, 'adapter_probe', return_value=software):
            with patch.dict(os.environ, required), self.assertRaisesRegex(RuntimeError, 'not hardware.*llvmpipe'):
                gpu_support.requires_gpu(target)
            with patch.dict(os.environ, optional):
                self.assertIs(gpu_support.requires_gpu(target), target)
        for kind in ('DiscreteGPU', 'IntegratedGPU'):
            hardware = ({'adapter_type': kind, 'device': 'Example GPU'}, None)
            with self.subTest(kind=kind), patch.object(gpu_support, 'adapter_probe', return_value=hardware), \
                 patch.dict(os.environ, required):
                self.assertIs(gpu_support.requires_gpu(target), target)
        with patch.object(gpu_support, 'adapter_probe', return_value=(None, 'RuntimeError: no backend')), \
             patch.dict(os.environ, required), self.assertRaisesRegex(RuntimeError, 'no backend'):
            gpu_support.requires_gpu(target)

    def test_software_adapter_from_wgpu_fails_a_required_gpu_test(self):
        # The whole path from the wgpu request: any adapter that was not None used to be accepted.
        import wgpu

        def target():
            pass
        software = types.SimpleNamespace(info={'adapter_type': 'CPU', 'device': 'llvmpipe', 'backend_type': 'Vulkan'})
        gpu_support.adapter_probe.cache_clear()
        self.addCleanup(gpu_support.adapter_probe.cache_clear)
        with patch.object(wgpu.gpu, 'request_adapter_sync', return_value=software) as request, \
             patch.dict(os.environ, {'STATE_SPACE_VERIFICATION_KIND': 'gpu', 'STATE_SPACE_REQUIRE_GPU': '1'}):
            with self.assertRaisesRegex(RuntimeError, r"adapter type 'CPU' is not hardware \(llvmpipe\)"):
                gpu_support.requires_gpu(target)
            request.assert_called_once_with(power_preference='high-performance')

    def run_adapter_probe(self, kind='gpu', **identity):
        from scripts import verify_adapter
        output = io.StringIO()
        with patch.object(verify_adapter, 'adapter_identity', **identity) as probe, \
             patch('scripts.verification_guard.guarded_entry') as guard, \
             patch.dict(os.environ, {'STATE_SPACE_VERIFICATION_KIND': kind}), contextlib.redirect_stdout(output):
            code = verify_adapter.main()
        guard.assert_called_once_with('gpu', 60, module='scripts.verify_adapter')
        probe.assert_called_once()
        return code, json.loads(output.getvalue())

    def test_adapter_probe_prints_the_identity_and_passes_only_hardware(self):
        for info, expected in (({'adapter_type': 'DiscreteGPU', 'device': 'Example GPU', 'backend_type': 'Vulkan'}, 0),
                               ({'adapter_type': 'IntegratedGPU', 'device': 'Example integrated'}, 0),
                               ({'adapter_type': 'CPU', 'device': 'llvmpipe'}, 1), ({'adapter_type': 'Unknown'}, 1), ({}, 1)):
            with self.subTest(info=info):
                code, printed = self.run_adapter_probe(return_value=info)
                self.assertEqual(code, expected)
                self.assertEqual(printed['adapter'], info)
                self.assertIs(printed['hardware'], expected == 0)
                self.assertEqual('error' in printed, expected == 1)
        code, printed = self.run_adapter_probe(side_effect=RuntimeError('No GPU adapter found'))
        self.assertEqual((code, printed['adapter'], printed['hardware']), (1, None, False))
        self.assertIn('No GPU adapter found', printed['error'])

    def test_adapter_probe_refuses_a_cpu_job_before_requesting_an_adapter(self):
        from scripts import verify_adapter
        with patch.object(verify_adapter, 'adapter_identity') as probe, patch('scripts.verification_guard.guarded_entry'), \
             patch.dict(os.environ, {'STATE_SPACE_VERIFICATION_KIND': 'cpu'}):
            with self.assertRaisesRegex(RuntimeError, 'CPU verification job'):
                verify_adapter.main()
            probe.assert_not_called()

    def test_whole_cpu_discovery_does_not_request_an_adapter(self):
        root = Path(__file__).resolve().parent.parent
        code = textwrap.dedent('''
            import unittest
            from unittest.mock import patch
            import wgpu
            with patch.object(wgpu.gpu, 'request_adapter_sync', side_effect=AssertionError('GPU requested')) as probe:
                loader = unittest.TestLoader()
                suite = loader.discover('tests')
                assert suite.countTestCases() > 300
                assert not loader.errors, loader.errors
                probe.assert_not_called()
        ''')
        env = {**os.environ,
            'STATE_SPACE_VERIFICATION_KIND': 'cpu', 'STATE_SPACE_REQUIRE_GPU': '0',
        }
        subprocess.run([sys.executable, '-B', '-c', code], cwd=root, env=env, check=True, timeout=20)
