"""One supervised visible Windows crossing from an independently pinned hosted capture."""
import argparse
import ctypes
import hashlib
from http.server import BaseHTTPRequestHandler
import json
import math
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import threading
import time
from types import SimpleNamespace

from scripts.verification_browser import PersistentBrowser
from scripts.verification_guard import ROOT, assert_runtime_not_blocked, guarded_entry
from scripts.verification_journal import durable_json
from scripts.verify_volume_m5_browser import BoundedServer, finish_resources

KIND = 'windows-forecast'
STAGE = 'battlefield-fresh-visible'
LIMIT = 120
RESOLUTION = [1920, 1080]
PACKET = '37e4cbe4321da8272db6bd049de241c32652e76172794c8ca6048fb816f5bf0c'
FILES = ('app.js', 'choice-worker.js', 'worker.js', 'index.html', 'choices.json', 'packet.json')


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def valid_hash(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value) is not None


def validate_launch(command, timeout, stall):
    require(sys.platform == 'win32' and 0 < stall <= 40 and stall <= timeout <= LIMIT
            and len(command) == 5 and command[:3] == [sys.executable, '-m', 'scripts.verify_windows_forecast']
            and valid_hash(command[4]), 'Expected the fixed supervised Windows crossing command')


def source():
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=ROOT, timeout=10, text=True).strip()
    require(not git('status', '--porcelain'), 'Windows crossing requires a clean checkout')
    return {'revision': git('rev-parse', 'HEAD'), 'tree': git('rev-parse', 'HEAD^{tree}')}


def load_capture(folder, expected, tree):
    # Serve the verified bytes from memory. Never serve the checkout, a directory
    # listing, or a file reopened after the digest check.
    raw = (folder / 'windows.json').read_bytes()
    require(digest(raw) == expected, 'Wrong hosted pin')
    pin = json.loads(raw)
    require(pin['tree'] == tree and valid_hash(pin['sdkSHA256']), 'Source tree or SDK pin mismatch')
    bundle = folder / 'native'
    raw = (bundle / 'manifest.json').read_bytes()
    require(digest(raw) == pin['manifestSHA256'], 'Changed browser manifest')
    manifest = json.loads(raw)
    require(manifest['revision'] == pin['revision'] and re.fullmatch('[0-9a-f]{40}', pin['revision']),
            'Hosted revision mismatch')
    files = {name: (bundle / name).read_bytes() for name in FILES}
    require(manifest['files'] == {name: digest(data) for name, data in files.items()}
            and manifest['files']['choices.json'] == PACKET, 'Changed bundle or frozen crossing')
    return pin, manifest, {'manifest.json': raw, **files}


def machine():
    gpu = subprocess.check_output(
        ['nvidia-smi', '--query-gpu=name,driver_version', '--format=csv,noheader'],
        timeout=3, text=True, creationflags=subprocess.CREATE_NO_WINDOW,
    ).strip().split(', ')
    require(len(gpu) == 2 and gpu[0] == 'NVIDIA GeForce RTX 4090', 'Expected one RTX 4090')
    user, gdi = ctypes.windll.user32, ctypes.windll.gdi32
    user.GetDC.restype = ctypes.c_void_p
    dc = ctypes.c_void_p(user.GetDC(None))
    require(dc.value, 'No desktop display')
    try:
        width, height, hz = (gdi.GetDeviceCaps(dc, index) for index in (118, 117, 116))
        require(width >= 1920 and height >= 1080 and hz > 1, 'Missing 1080p desktop or refresh rate')
    finally:
        user.ReleaseDC(None, dc)
    return {'osBuild': platform.version(), 'gpu': gpu[0], 'driver': gpu[1],
            'desktop': [width, height], 'refreshHz': hz}


def check_browser(meta):
    version = meta['version']
    require(meta['headless'] is False and meta['viewport'] == RESOLUTION
            and version['product'].startswith('Chrome/') and 'Headless' not in version['userAgent'],
            'Expected visible Chrome at 1920x1080')
    display = meta['display']
    device = display['device']
    require(display['bounds']['windowState'] in ('normal', 'maximized', 'fullscreen')
            and device['vendorId'] == 0x10DE and device['deviceId'] == 0x2684
            and 'RTX 4090' in display['renderer']
            and not re.search('swiftshader|llvmpipe|software|basic render', display['renderer'], re.I),
            'Expected Chrome on the physical RTX 4090')


def check_pass(data, live):
    comparison = data['comparison']
    require(comparison['exactHostedSlices'] == comparison['exactPreviewCommits'] == 24
            and comparison['firstHostedDifference'] is None and comparison['firstCommitDifference'] is None,
            'Incomplete preview or commit comparison')
    frames, queries = data['frames'], data['queries']
    require(len(queries) == 24, 'Missing decisions')
    offset = 0
    for i, query in enumerate(queries):
        tick = 92 + 4 * i
        require(query['tick'] == tick and (not live or query['path'] == 'fresh'),
                'Unexpected forecast order or prepared result')
        latency = query['predictionVisibleMs']
        transport = query['transportPreviewMs']
        require(all(type(ms) in (int, float) and math.isfinite(ms) for ms in (latency, transport))
                and 0 <= transport <= latency, 'Missing visible timing')
        start = offset
        shown = []
        while offset < len(frames) and frames[offset]['tick'] == tick:
            frame = frames[offset]
            require(frame['key'] == i * 12 + min(offset - start, 11)
                    and math.isfinite(frame['completed']) and frame['completed'] >= frame['callback'],
                    'Invalid camera sequence or frame completion')
            if frame['forecastTick'] is not None:
                shown.append(frame['forecastTick'])
            offset += 1
        require(12 <= offset - start <= 120 and shown == [tick + 4]
                and frames[offset - 1]['visibleTick'] == tick + 4, 'Missing forecast or playback frame')
    require(offset == len(frames), 'Unexpected trailing frames')
    return offset


def check_result(result, revision, captures):
    require(result['done'] is True and result['passed'] is True and 'error' not in result
            and result['revision'] == revision and result['packetSHA256'] == PACKET,
            'Incomplete or unpinned result')
    adapter = result['adapter']
    require(result['resolution'] == result['viewport'] == RESOLUTION and result['devicePixelRatio'] == 1
            and 'Headless' not in result['userAgent'] and adapter['isFallbackAdapter'] is False
            and adapter['vendor'].lower() == 'nvidia'
            and not re.search('swiftshader|llvmpipe|software|basic render', json.dumps(adapter), re.I),
            'Unexpected display or software adapter')
    images = result['images']
    require(set(captures) == {'0', '64'} and len(images) == 2
            and all(len(set(pair)) == 2 and all(map(valid_hash, pair)) for pair in (captures.values(), images)),
            'Missing or identical camera captures')
    require(result['exactTicks'] == 96 and result['initialDifference'] is None
            and result['finalDifference'] is None and result.get('firstTickDifference') is None,
            'Crossing replay mismatch')
    passes = result['passes']
    require(set(passes) == {'recorded', 'live'}, 'Expected recorded and live passes')
    count = 2 + 2 * 32 + sum(check_pass(passes[name], name == 'live') for name in passes)
    require(count <= 4096, 'Frame budget exceeded')
    return count


def serve(files, faults):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            name = 'index.html' if self.path == '/' else self.path[1:]
            if name not in files:
                self.send_error(404)
                return
            data = files[name]
            self.send_response(200)
            self.send_header('Content-Type', {'.js': 'text/javascript', '.html': 'text/html',
                                             '.json': 'application/json', '.png': 'image/png'}[Path(name).suffix])
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = BoundedServer(('127.0.0.1', 0), Handler, faults)
    try:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        server.verification_started = True
        return server
    except BaseException:
        server.server_close()
        raise


def measure(browser, url, out, files, report):
    browser.call('open', url=url)
    browser.call('eval', expression="""
        if (document.hidden || !window.macQualification?.ready) throw Error('Crossing unavailable');
        window.crossingHidden = false;
        document.addEventListener('visibilitychange', () => { if (document.hidden) window.crossingHidden = true; });
        window.macQualification.run('battlefield-fresh-visible');
    """)
    deadline = time.monotonic() + 85
    captures = report['battlefieldImages'] = {}
    previous = None
    completed = 0
    # Both recorded and live passes complete 24 decisions. Read the counter with
    # the report so no extra CDP calls or full report writes enter the frame loop.
    while time.monotonic() < deadline:
        # Watch the whole interval, including transitions between rendered frames.
        visible, raw, decisions = browser.call('eval', expression="""
            [document.visibilityState === 'visible' && window.crossingHidden === false,
             document.getElementById('report').textContent, window.macQualification.completedDecisions]
        """)
        report['visible'] = visible
        require(visible is True, 'Hidden crossing')
        require(type(decisions) is int and completed <= decisions <= 48, 'Invalid decision progress')
        if decisions > completed:
            completed = decisions
            print('Completed crossing decisions', completed, flush=True)
        if raw and raw != previous:
            state = report['result'] = json.loads(raw)
            previous = raw
            print(state['progress'], flush=True)
            if state['done']:
                require(state['passed'] is True, state.get('error', 'Failed crossing'))
                require(completed == 48, 'Incomplete decision progress')
                return
            if 'captureKey' in state:
                key = state['captureKey']
                require(type(key) is int and key in (0, 64) and str(key) not in captures, 'Unexpected camera')
                browser.call('screenshot')
                data = (out / 'view.png').read_bytes()
                require(data[:8] == b'\x89PNG\r\n\x1a\n' and data[16:24] == b'\0\0\x07\x80\0\0\x04\x38',
                        'Expected a 1920x1080 camera image')
                name = f'camera-{key}.png'
                (out / name).write_bytes(data)
                files[name] = data
                captures[str(key)] = digest(data)
                ack = json.dumps({'key': key, 'url': '/' + name})
                browser.call('eval', expression='window.battlefieldCapture = ' + ack)
            durable_json(out / 'report.json', report)
        time.sleep(.15)
    raise RuntimeError('Visible forecast deadline')


def main():
    assert_runtime_not_blocked(ROOT)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('capture', type=Path, help='Hosted capture directory containing windows.json and native/')
    parser.add_argument('pin', help='SHA-256 printed in the hosted capture log')
    args = parser.parse_args()
    module = 'scripts.verify_windows_forecast'
    validate_launch([sys.executable, '-m', module, str(args.capture), args.pin], LIMIT, 40)
    guarded_entry(KIND, LIMIT, module=module)
    require(os.environ.get('STATE_SPACE_VERIFICATION_KIND') == KIND, 'Wrong supervisor profile')
    job = os.environ['STATE_SPACE_VERIFICATION_JOB']
    out = ROOT / 'dist/verification' / ('windows-forecast-' + job)
    out.mkdir(parents=True)
    report = {'stage': STAGE, 'supervisorJob': job, 'passed': False, 'releaseAccepted': False,
              'hostedPin': args.pin, 'limits': {'ticks': 100, 'frames': 4096}}
    browser = server = None
    faults = SimpleNamespace(error=None)
    try:
        before = report['source'] = source()
        pin, manifest, files = load_capture(args.capture, args.pin, before['tree'])
        report['hosted'] = pin
        report['battlefieldManifest'] = manifest
        report['machine'] = machine()
        durable_json(out / 'report.json', report)
        print('Starting one supervised visible crossing', flush=True)
        server = serve(files, faults)
        chrome = Path(os.environ['ProgramFiles']) / 'Google/Chrome/Application/chrome.exe'
        browser = PersistentBrowser(chrome, out)
        report['browser'] = browser.metadata
        check_browser(browser.metadata)
        measure(browser, f'http://127.0.0.1:{server.server_port}/', out, files, report)
        report['consoleErrors'] = browser.call('errors')
        require(not report['consoleErrors'] and not faults.error, faults.error or 'Browser console error')
        report['frames'] = check_result(report['result'], pin['revision'], report['battlefieldImages'])
        load_capture(args.capture, args.pin, before['tree'])
        require(source() == before, 'Checkout changed during measurement')
        report['sourceUnchanged'] = True
        report['passed'] = True
    except Exception as error:
        report['error'] = str(error)
        print('Windows forecast failed:', error, flush=True)
    finally:
        finish_resources(report, browser, server, None)
        durable_json(out / 'report.json', report)
        print('Windows forecast report:', out / 'report.json', flush=True)
    return int(not report['passed'])


if __name__ == '__main__':
    raise SystemExit(main())
