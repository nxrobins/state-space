"""Shared command transport and receipt handling for the three volume demos."""
import argparse
import functools
import gzip
import hashlib
import http.server
import json
import os
import platform
import shutil
import threading
import time
import uuid
from pathlib import Path

M3_WORLD_SOURCES = (
    'engine/experimental/volume/world-core.ts',
    'engine/experimental/volume/chunk-operations.ts',
)


def _sources(root, stage, expected):
    if stage == 'm1':
        return expected['sourceHashes'], {}

    # Keep the CPU inputs frozen even when the presentation code changes.
    paths = [
        'dist/sdk/state-space-3d.js', 'engine/experimental/3d.ts',
        'engine/experimental/3d-core.ts', 'engine/thermal.ts', 'engine/registry.ts',
        'engine/validation.ts', 'engine/materials.json', 'engine/generated/materials.ts',
    ]
    if stage == 'm3':
        paths += ['scripts/verify_volume_m3.mjs', 'examples/cavern/game.js',
                  'dist/sdk/state-space-world.js', 'engine/experimental/world.ts',
                  *M3_WORLD_SOURCES, 'examples/cavern/scene.js']
    else:
        paths += ['scripts/verify_volume_m2.mjs', 'examples/first-person/game.js',
                  'examples/volume-lab/scenes.js', 'examples/first-person/scene.js']
    recorded = expected.get('sourceHashes')
    if not isinstance(recorded, dict):
        raise ValueError('Missing source hashes. Regenerate the Node reference.')
    reference = {p: recorded.get(p) for p in paths}
    for path, digest in reference.items():
        source = root / path
        if not digest or not source.is_file():
            raise ValueError(f'Missing CPU reference input or hash ({path}). Regenerate the Node reference.')
        if hashlib.sha256(source.read_bytes()).hexdigest() != digest:
            raise ValueError('CPU reference inputs changed; regenerate the Node reference.')
    # Keep the verified CPU hashes through both unchanged() checks. Re-reading
    # them here could silently accept a change between validation and capture.
    current = reference.copy()
    # Older Node receipts predate this driver. Bind it to every new browser receipt.
    for path in [*recorded, 'scripts/verify_volume_replay.py']:
        if path not in current:
            current[path] = hashlib.sha256((root / path).read_bytes()).hexdigest()
    return current, reference


def _compare_frames(stage, frames, expected, root):
    if stage == 'm1':
        for row in frames['rows']:
            reference = next(r for r in expected['rows'] if r['scene'] == row['scene'])
            row['nodeExact'] = (row['initialHash'] == reference['hashes']['0'] and
                                row['finalHash'] == reference['hashes']['660'])
        return

    def read(key):
        if stage == 'm2':
            return expected['game'][key]
        name = 'commands' if key == 'commands' else 'game-' + key
        path = root / expected['fixtures'][name]['path']
        return json.loads(gzip.decompress(path.read_bytes()))

    frames['nodeExact'] = all(frames.get(key) == read(key) for key in ('initial', 'final', 'commands'))


def _job(cli, journal, stage, app, expression):
    lab = stage == 'm1'
    slot = 'window.__volumeJob' if lab else f'window.__{stage}Job'
    script = (slot + '={done:false}; void (async()=>{' + expression +
              '})().then(result=>' + slot + '={done:true,result},error=>' + slot +
              '={done:true,error:String(error.stack||error)}); "started"')
    cli('eval', '--stdin', stdin=script)
    deadline = time.monotonic() + 600
    last = ''
    while True:
        status = cli('eval', '({done:' + slot + '.done,error:' + slot +
                     '.error,status:document.getElementById("status").textContent})')['result']
        if status['status'] != last:
            last = status['status']
            journal('progress', **status)
            print(last, flush=True)
        if status.get('error'):
            raise RuntimeError(status['error'])
        if status['done']:
            return cli('eval', slot + '.result')['result']
        if time.monotonic() > deadline:
            cli('eval', f'window.{app}.cancelBenchmark(); "cancelled"')
            if lab:
                raise TimeoutError('Volume browser operation exceeded its deadline.')
            raise TimeoutError(f'{stage.upper()} browser operation exceeded deadline.')
        time.sleep(2)


def _evaluate(report, lab, frames_only):
    verified = (report['verification']['passed'] if lab else
                report.get('verification', {}).get('passed', frames_only))
    report['passed'] = verified and report['sourceUnchanged'] and not report['browserErrors']
    if 'frames' in report:
        frames = report['frames']
        if lab:
            report['passed'] &= (not frames['cancelled'] and not frames.get('error') and len(frames['rows']) == 3 and
                                 all(r['complete'] and r['nodeExact'] and r['energyDriftQ'] == '0' for r in frames['rows']))
        else:
            report['passed'] &= (frames['complete'] and frames['nodeExact'] and
                                 frames['energyBalance']['driftQ'] == '0' and frames['final']['status'] == 'won')
            # Correctness and performance are reported separately; a failed timing
            # gate cannot masquerade as a locked 60 Hz result.
            report['performancePassed'] = frames.get('performancePassed', False)


def replay(root, capture, stage, description):
    lab = stage == 'm1'
    folder, app, verifier = {
        'm1': ('volume-lab', 'volumeLab', 'verifyVolumeBrowser'),
        'm2': ('first-person', 'crossing', 'verifyCrossing'),
        'm3': ('cavern', 'cavern', 'verifyCavern'),
    }[stage]
    defaults = Path('docs/checkpoints') / f'volume-{stage}'
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument('--browser-cli', type=Path, required=True)
    parser.add_argument('--node-report', type=Path, default=defaults / ('node-verification.json' if lab else 'node.json'))
    parser.add_argument('--output', type=Path, default=defaults / 'browser')
    parser.add_argument('--frames', action='store_true')
    if not lab:
        parser.add_argument('--frames-only', action='store_true')
    args = parser.parse_args()
    frames_only = not lab and args.frames_only
    args.output.mkdir(parents=True, exist_ok=True)
    expected = json.loads(args.node_report.read_text(encoding='utf-8'))
    if not expected.get('passed') or not expected.get('sourceUnchanged'):
        if lab:
            raise ValueError('A passing fresh Node verification report is required.')
        raise ValueError('Passing fresh Node reference required.')
    sources, reference = _sources(root, stage, expected)

    def unchanged():
        return all((root / p).is_file() and hashlib.sha256((root / p).read_bytes()).hexdigest() == h
                   for p, h in sources.items())

    if not unchanged():
        if lab:
            raise ValueError('Node report sources differ from current sources. Rerun verify_volume.mjs.')
        raise ValueError(f'Sources differ from Node reference; rerun verify_volume_{stage}.mjs.')
    session = ('volume-' if lab else f'volume-{stage}-') + uuid.uuid4().hex[:12]
    prefix = [shutil.which('node'), str(args.browser_cli)] if args.browser_cli.suffix in ('.js', '.mjs') else [str(args.browser_cli)]
    commands = []

    def journal(event, **details):
        with (args.output / 'progress.jsonl').open('a', encoding='utf-8') as stream:
            stream.write(json.dumps({'time': time.time(), 'event': event, **details}) + '\n')
            stream.flush()
            os.fsync(stream.fileno())

    def cli(*arguments, stdin=None):
        code, stdout, stderr = capture([*prefix, '--session', session, '--json', *arguments], stdin=stdin)
        commands.append({'arguments': arguments, 'exitCode': code, 'stderr': stderr})
        result = json.loads(stdout) if stdout else {}
        if code or not result.get('success'):
            raise RuntimeError(f'Browser operation failed: {stdout}\n{stderr}')
        return result['data']

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *_args):
            pass

    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(root)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if lab:
        report = {'reportVersion': 1, 'passed': False, 'host': platform.platform(), 'sourceHashes': sources}
    else:
        report = {'version': 1, 'passed': False, 'recordedAt': time.time(), 'host': platform.platform(),
                  'sourceHashes': sources, 'referenceInputHashes': reference,
                  'nodeReferenceReceiptHash': hashlib.sha256(args.node_report.read_bytes()).hexdigest()}
    journal('started', session=session)
    try:
        cli('open', f'http://127.0.0.1:{server.server_address[1]}/examples/{folder}/')
        if not lab:
            cli('set', 'viewport', '1920', '1080')
        cli('wait', '--fn', f'Boolean(window.{app}?.ready)')
        if not lab:
            report['backendInfo'] = cli('eval', f'window.{app}.backendInfo')['result']
            if report['backendInfo'].get('isFallbackAdapter') is not False:
                raise ValueError('Hardware WebGPU adapter required.')
        cli('screenshot', str((args.output / 'ready.png').resolve()))
        if not frames_only:
            load = f'const {{{verifier}}}=await import("./verify.js"); '
            if lab:
                script = load + 'return await verifyVolumeBrowser(' + json.dumps(expected) + ');'
            else:
                url = json.dumps('/' + args.node_report.as_posix())
                script = (load + f'const expected=await fetch({url}).then(r=>r.json()); '
                          f'return await {verifier}(expected);')
            report['verification'] = _job(cli, journal, stage, app, script)
            cli('screenshot', str((args.output / 'verified.png').resolve()))
        if args.frames or frames_only:
            report['frames'] = _job(cli, journal, stage, app, f'return await window.{app}.runBenchmark();')
            _compare_frames(stage, report['frames'], expected, root)
            cli('screenshot', str((args.output / 'measured.png').resolve()))
        report['browserErrors'] = cli('errors').get('errors', [])
        report['sourceUnchanged'] = unchanged()
        _evaluate(report, lab, frames_only)
        timing = {} if lab else {'performancePassed': report.get('performancePassed')}
        journal('completed', passed=report['passed'], **timing)
    except BaseException as error:
        report['error'] = str(error)
        journal('interrupted' if isinstance(error, KeyboardInterrupt) else 'failed', error=str(error))
        raise
    finally:
        report['commands'] = commands
        (args.output / 'report.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        try:
            cli('close')
        finally:
            server.shutdown()
            server.server_close()
    return int(not report['passed'])
