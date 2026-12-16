"""CPU-only controls for the fixed Windows crossing. No live browser or GPU."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from scripts import verify_windows_forecast as crossing
from scripts.windows_forecast_series import check_control, schedule


def sample():
    frames, queries = [], []
    for i in range(24):
        tick = 92 + 4 * i
        queries.append(dict(tick=tick, predictionVisibleMs=154, transportPreviewMs=128, path='fresh'))
        for j in range(12):
            frames.append(dict(tick=tick, key=i * 12 + j, forecastTick=tick + 4 if j == 1 else None,
                               visibleTick=tick + min(4, max(0, j - 1)), callback=j, completed=j + 1))
    comparison = dict(exactHostedSlices=24, exactPreviewCommits=24,
                      firstHostedDifference=None, firstCommitDifference=None)
    return dict(comparison=comparison, queries=queries, frames=frames)


class WindowsForecastTests(unittest.TestCase):
    def test_paired_control_rejects_the_old_harness_or_a_different_sdk(self):
        control = json.loads((crossing.ROOT / 'scripts/battlefield/paired-control.json').read_bytes())
        check_control(control)
        for changed in (dict(tree='c6272d971c583ba1903b7928ff7f0e0d046c27eb'), dict(sdkSHA256='0' * 64)):
            with self.subTest(changed=changed), self.assertRaisesRegex(RuntimeError, 'control tree and SDK'):
                check_control({**control, **changed})

    def test_paired_stages_are_adjacent_and_each_build_leads_ten_times(self):
        ordered = list(schedule(True))
        self.assertEqual(len(ordered), 120)
        self.assertEqual([item for item in ordered if item[2] == 'candidate'], list(schedule()))
        for mode in ('continuous', 'checkpoint', 'mission'):
            pairs = [item for item in ordered if item[1] == mode]
            self.assertEqual([label for _, _, label in pairs[::2]], ['original', 'candidate'] * 10)
        for first, second in zip(ordered[::2], ordered[1::2]):
            self.assertEqual(first[:2], second[:2])
            self.assertEqual({first[2], second[2]}, {'original', 'candidate'})

    def test_slow_pass_only_reports_completed_decisions_between_updates(self):
        live = json.dumps(dict(progress='live', done=False))
        done = json.dumps(dict(progress='measured', done=True, passed=True))
        browser = Mock()
        # One unchanged live report for 60 seconds, including a repeated count.
        browser.call.side_effect = [None, None, (True, live, 24), (True, live, 28),
                                    (True, live, 28), (True, live, 42), (True, done, 48)]
        with patch.object(crossing.time, 'monotonic', side_effect=[0, 1, 16, 31, 46, 61]), \
             patch.object(crossing.time, 'sleep'), patch.object(crossing, 'durable_json') as save, \
             patch('builtins.print') as output:
            crossing.measure(browser, 'mock', Path('.'), {}, {})
        self.assertEqual([c.args for c in output.call_args_list],
                         [('Completed crossing decisions', 24), ('live',),
                          ('Completed crossing decisions', 28), ('Completed crossing decisions', 42),
                          ('Completed crossing decisions', 48), ('measured',)])
        self.assertTrue(all(c.kwargs.get('flush') for c in output.call_args_list))
        save.assert_called_once()
        self.assertIn('window.macQualification.completedDecisions', browser.call.call_args.kwargs['expression'])

    def test_invalid_or_incomplete_decision_progress_cannot_pass(self):
        live = json.dumps(dict(progress='live', done=False))
        done = json.dumps(dict(progress='measured', done=True, passed=True))
        for count in (True, 23, 25.5, 47, 49, None):
            browser = Mock()
            browser.call.side_effect = [None, None, (True, live, 24), (True, done, count)]
            with self.subTest(count=count), patch.object(crossing, 'durable_json'), \
                 patch.object(crossing.time, 'sleep'), patch('builtins.print'), \
                 self.assertRaisesRegex(RuntimeError, 'decision progress'):
                crossing.measure(browser, 'mock', Path('.'), {}, {})

    def test_progress_cannot_extend_the_fixed_measurement_deadline(self):
        browser = Mock()
        browser.call.side_effect = [None, None, (True, json.dumps(dict(progress='live', done=False)), 35)]
        with patch.object(crossing.time, 'monotonic', side_effect=[0, 84, 85]), \
             patch.object(crossing.time, 'sleep'), patch.object(crossing, 'durable_json'), \
             patch('builtins.print'), self.assertRaisesRegex(RuntimeError, 'Visible forecast deadline'):
            crossing.measure(browser, 'mock', Path('.'), {}, {})

    def test_restores_use_their_own_progress_and_never_claim_a_continuous_decision(self):
        for mode in ('checkpoint', 'mission'):
            progress = json.dumps(dict(progress=mode + ' 1', done=False))
            done = json.dumps(dict(progress='measured', done=True, passed=True))
            for count in (0, 1):
                browser = Mock()
                browser.call.side_effect = [None, None, (True, progress, 0), (True, done, count)]
                report = dict(stage=crossing.STAGES[mode])
                with self.subTest(mode=mode, count=count), patch.object(crossing.time, 'sleep'), \
                     patch.object(crossing, 'durable_json'), patch('builtins.print') as output:
                    if count:
                        with self.assertRaisesRegex(RuntimeError, 'Invalid decision progress'):
                            crossing.measure(browser, 'mock', Path('.'), {}, report)
                    else:
                        crossing.measure(browser, 'mock', Path('.'), {}, report)
                        self.assertEqual([c.args for c in output.call_args_list], [(mode + ' 1',), ('measured',)])

    def test_profile_only_permits_the_bounded_module(self):
        command = [sys.executable, '-m', 'scripts.verify_windows_forecast', 'capture', 'a' * 64]
        with patch.object(sys, 'platform', 'win32'):
            crossing.validate_launch(command, 120, 40)
            for mode in crossing.STAGES:
                crossing.validate_launch([*command, mode, '20'], 120, 40)
            for mode, attempt in [('other', '1'), ('mission', '0'), ('checkpoint', '21')]:
                with self.assertRaises(RuntimeError):
                    crossing.validate_launch([*command, mode, attempt], 120, 40)
            for changed in (['other', *command[1:]], command + ['more'], command[:-1] + ['bad'],
                            [*command[:2], 'scripts.verify_browser', *command[3:]]):
                with self.assertRaises(RuntimeError):
                    crossing.validate_launch(changed, 120, 40)
            for timeout, stall in [(121, 40), (120, 41), (0, 0)]:
                with self.assertRaises(RuntimeError):
                    crossing.validate_launch(command, timeout, stall)
        with patch.object(sys, 'platform', 'linux'), self.assertRaises(RuntimeError):
            crossing.validate_launch(command, 120, 40)

    def test_restored_missions_at_the_same_tick_have_separate_camera_sequences(self):
        data = sample()
        data['queries'] = data['queries'][:5]
        data['frames'] = data['frames'][:60]
        for i, row in enumerate(data['queries']):
            tick = 0 if i < 2 else 250
            row.update(index=i, tick=tick, ticksAtReady=0, exactTicks=4, receivedAt=2, firstTickAt=3,
                       loadToReadyMs=20, outcome='cancelled', submitted=100)
            for frame in data['frames'][i * 12:i * 12 + 12]:
                frame.update(index=i, tick=tick, visibleTick=tick, completed=254)
                if frame['forecastTick'] is not None:
                    frame['forecastTick'] = tick + 4
        self.assertEqual(crossing.check_pass(data, True, 'mission'), 60)
        for change in [dict(index=1), dict(ticksAtReady=1), dict(firstTickAt=1),
                       dict(outcome='committed'), dict(submitted=99)]:
            with patch.dict(data['queries'][2], change), self.assertRaises(RuntimeError):
                crossing.check_pass(data, True, 'mission')

    def test_held_checkout_does_not_start_a_supervisor_or_browser(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            hold = root / 'dist/verification/safety-hold.json'
            hold.parent.mkdir(parents=True)
            hold.write_text('{"blockRecovery":true}', encoding='utf-8')
            with patch.object(crossing, 'ROOT', root), patch.object(crossing, 'guarded_entry') as start, \
                    patch.object(crossing, 'PersistentBrowser') as browser, self.assertRaisesRegex(RuntimeError, 'blocked'):
                crossing.main()
            start.assert_not_called()
            browser.assert_not_called()

    def test_hosted_pin_binds_source_manifest_and_all_files(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            bundle = folder / 'native'
            bundle.mkdir()
            for name in crossing.FILES:
                (bundle / name).write_bytes(name.encode())
            manifest = dict(revision='a' * 40, files={n: crossing.digest(n.encode()) for n in crossing.FILES})
            raw = json.dumps(manifest).encode()
            (bundle / 'manifest.json').write_bytes(raw)
            pin = json.dumps(dict(tree='b' * 40, revision=manifest['revision'], sdkSHA256='c' * 64,
                                  manifestSHA256=crossing.digest(raw))).encode()
            (folder / 'windows.json').write_bytes(pin)

            def load():
                return crossing.load_capture(folder, crossing.digest(pin), 'b' * 40)

            with self.assertRaisesRegex(RuntimeError, 'frozen crossing'):
                load()
            with patch.object(crossing, 'PACKET', manifest['files']['choices.json']):
                _, _, files = load()
                with self.assertRaisesRegex(RuntimeError, 'tree'):
                    crossing.load_capture(folder, crossing.digest(pin), 'd' * 40)
                for path in [*(bundle / n for n in crossing.FILES), bundle / 'manifest.json', folder / 'windows.json']:
                    data = path.read_bytes()
                    path.write_bytes(data + b' ')
                    with self.subTest(name=path.name), self.assertRaises(RuntimeError):
                        load()
                    path.write_bytes(data)
                self.assertEqual(files['choices.json'], b'choices.json')

    def test_requires_real_visible_chrome_on_the_selected_device(self):
        meta = dict(headless=False, viewport=[1920, 1080], version=dict(product='Chrome/159', userAgent='Chrome'),
                    display=dict(bounds=dict(windowState='normal'), device=dict(vendorId=0x10DE, deviceId=0x2684),
                                 renderer='ANGLE (NVIDIA GeForce RTX 4090 Direct3D11)'))
        crossing.check_browser(meta)
        for target, change in [(meta, dict(headless=True)), (meta, dict(viewport=[1280, 720])),
                               (meta['version'], dict(userAgent='HeadlessChrome')),
                               (meta['display']['bounds'], dict(windowState='minimized')),
                               (meta['display']['device'], dict(deviceId=1)),
                               (meta['display'], dict(renderer='SwiftShader'))]:
            with patch.dict(target, change), self.assertRaises(RuntimeError):
                crossing.check_browser(meta)
        browser = Mock()
        browser.call.side_effect = [None, None, [False, '{}', 0]]
        with self.assertRaisesRegex(RuntimeError, 'Hidden'):
            crossing.measure(browser, 'http://127.0.0.1/', None, {}, {})

    def test_incomplete_or_incorrect_evidence_cannot_pass(self):
        live = sample()
        result = dict(done=True, passed=True, revision='rev', packetSHA256=crossing.PACKET,
                      resolution=[1920, 1080], viewport=[1920, 1080], userAgent='Chrome', devicePixelRatio=1,
                      adapter=dict(vendor='nvidia', isFallbackAdapter=False), images=['a' * 64, 'b' * 64],
                      exactTicks=96, initialDifference=None, finalDifference=None,
                      passes=dict(live=live, recorded=sample()))
        captures = {'0': 'c' * 64, '64': 'd' * 64}

        def check():
            return crossing.check_result(result, 'rev', captures)

        self.assertEqual(check(), 642)  # Slow, exact evidence still belongs in the series.
        for target, change in [
            (result, dict(done=False)), (result, dict(packetSHA256='changed')), (result, dict(revision='old')),
            (result, dict(exactTicks=95)), (result, dict(firstTickDifference={'tick': 95})),
            (result, dict(images=['a' * 64] * 2)), (captures, {'64': captures['0']}),
            (result['adapter'], dict(isFallbackAdapter=True)), (result['adapter'], dict(description='SwiftShader')),
            (live['comparison'], dict(exactHostedSlices=23)), (live['comparison'], dict(exactPreviewCommits=23)),
            (live, dict(queries=live['queries'][1:])), (live, dict(frames=live['frames'][:-1])),
            (live['queries'][3], dict(path='prepared')), (live['queries'][3], dict(predictionVisibleMs=float('nan'))),
            (live['frames'][1], dict(forecastTick=95)), (live['frames'][3], dict(key=4)),
            (live['frames'][11], dict(visibleTick=95)), (live['frames'][4], dict(completed=float('inf'))),
        ]:
            with self.subTest(fields=list(change)), patch.dict(target, change), self.assertRaises(RuntimeError):
                check()
        del captures['64']
        with self.assertRaises(RuntimeError):
            check()
