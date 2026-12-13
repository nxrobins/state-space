"""Exercise the volume CLIs with a scripted transport, no browser or listening socket."""
import gzip
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import verify_volume_browser as lab, verify_volume_m2_browser as crossing, verify_volume_m3_browser as cavern


class VolumeReplayTests(unittest.TestCase):
    def test_reports_and_commands(self):
        for stage, module in enumerate((lab, crossing, cavern), 1):
            cases = ('verify', 'frames', 'wrong', 'errors', 'timeout', 'changed', 'failure', 'drift')
            if stage > 1:
                cases += ('fallback', 'legacy-change')
            for case in cases:
                with self.subTest(stage=stage, case=case), tempfile.TemporaryDirectory() as folder:
                    self.check_run(module, stage, case, Path(folder))

    def check_run(self, module, stage, case, root):
        sources = """dist/sdk/state-space-3d.js engine/experimental/3d.ts engine/experimental/3d-core.ts
            engine/thermal.ts engine/registry.ts engine/validation.ts engine/materials.json engine/generated/materials.ts
            scripts/verify_volume_m2.mjs examples/first-person/game.js examples/volume-lab/scenes.js examples/first-person/scene.js
            scripts/verify_volume_m3.mjs examples/cavern/game.js dist/sdk/state-space-world.js engine/experimental/world.ts
            engine/experimental/volume/world-core.ts examples/cavern/scene.js scripts/verify_volume_replay.py""".split()
        for path in sources:
            (root / path).parent.mkdir(exist_ok=True, parents=True)
            (root / path).write_bytes(path.encode())
        hashes = {p: hashlib.sha256(p.encode()).hexdigest() for p in sources}
        driver = 'scripts/verify_volume_replay.py'
        if case == 'legacy-change':
            del hashes[driver]
        game = {'initial': 1, 'final': {'status': 'won'}, 'commands': [2, 3]}
        fixtures = {}
        for key, name in zip(game, ('game-initial', 'game-final', 'commands')):
            (root / name).write_bytes(gzip.compress(json.dumps(game[key]).encode()))
            fixtures[name] = {'path': name}
        rows = [{'scene': i, 'hashes': {'0': i, '660': i + 1}} for i in range(3)]
        node = root / 'node.json'
        node.write_text(json.dumps(dict(passed=True, sourceUnchanged=True, sourceHashes=hashes,
                                        game=game, fixtures=fixtures, rows=rows)), encoding='utf-8')
        drift = '1' if case == 'drift' else '0'
        frames = dict(game, complete=True, energyBalance={'driftQ': drift}, cancelled=False,
                      rows=[dict(scene=i, initialHash=i, finalHash=i + 1, complete=True, energyDriftQ=drift)
                            for i in range(3)])
        if case == 'wrong':
            frames['rows'][1]['finalHash'] = frames['initial'] = 99
        calls = []

        def capture(command, stdin):
            op, *args = command[4:]
            calls.append([op, args, stdin])
            data = {}
            if op == 'eval' and args[0].endswith('.backendInfo'):
                data['result'] = {'isFallbackAdapter': case == 'fallback'}
            if op == 'eval' and args[0].startswith('({done:'):
                data['result'] = {'done': case != 'timeout', 'status': 'checking'}
            if op == 'eval' and args[0].endswith('.result'):
                data['result'] = frames if 'runBenchmark' in calls[-3][2] else {'passed': True}
            if op == 'errors':
                data['errors'] = ['fault'] if case == 'errors' else []
                if case == 'changed':
                    (root / sources[0]).write_bytes(b'changed')
                if case == 'legacy-change':
                    (root / driver).write_bytes(b'changed')
            if op == 'wait' and case == 'failure':
                return 1, '', 'failed to load'
            return 0, json.dumps({'success': True, 'data': data}), ''

        argv = ['verify', '--browser-cli', 'mock', '--output', str(root), '--node-report', str(node)]
        if case != 'verify':
            argv.append('--frames-only' if stage > 1 and case == 'drift' else '--frames')
        with (patch.object(sys, 'argv', argv), patch('platform.platform', return_value='host'),
              patch('http.server.ThreadingHTTPServer') as server,
              patch('threading.Thread'), patch('time.monotonic', side_effect=[0, 601] * 4),
              patch('uuid.uuid4') as identifier):
            identifier.return_value.hex = '0123456789abcdef'
            server.return_value.server_address = ('127.0.0.1', 9000)
            if case == 'fallback':
                with self.assertRaisesRegex(ValueError, 'Hardware WebGPU adapter required'):
                    module._verify(root, capture)
            elif case in ('failure', 'timeout'):
                with self.assertRaises(TimeoutError if case == 'timeout' else RuntimeError):
                    module._verify(root, capture)
            else:
                self.assertEqual(module._verify(root, capture), int(case not in ('verify', 'frames')))
            server.return_value.shutdown.assert_called_once()
            server.return_value.server_close.assert_called_once()
        self.assertEqual(calls[-1][0], 'close')
        if case == 'timeout':
            self.assertIn('cancelBenchmark()', calls[-2][1][0])
        report = json.loads((root / 'report.json').read_text(encoding='utf-8'))
        self.assertEqual(report['passed'], case in ('verify', 'frames'))
        if case == 'legacy-change':
            self.assertIn(driver, report['sourceHashes'])
            self.assertFalse(report['sourceUnchanged'])
        self.assertIsInstance(report.pop('host'), str)
        report.pop('recordedAt', None)
        progress = [json.loads(line) for line in (root / 'progress.jsonl').read_text(encoding='utf-8').splitlines()]
        for row in progress:
            del row['time']
        trace = json.dumps([calls, progress, report], sort_keys=True).replace(str(root), '<dir>')
        print(f"State Space comparison volume-m{stage}-{case} {hashlib.sha256(trace.encode()).hexdigest()}")
