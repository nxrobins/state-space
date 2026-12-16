"""Collect an ordered development series, one independently supervised launch at a time."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time
import uuid

from scripts.verification_guard import ROOT, assert_runtime_not_blocked
from scripts.verification_health import HostHealth, gpu_sample, health_error
from scripts.verification_host import host_directory
from scripts.verification_journal import durable_json
from scripts.verify_windows_forecast import (
    KIND, LIMIT, STAGES, TICKS, check_browser, check_result, digest, load_capture, require, source,
)

EVIDENCE = ROOT / 'dist/verification'


def schedule():
    return [(attempt, mode) for attempt in range(1, 21) for mode in STAGES]


def await_idle():
    # Avoid requesting a launch while the previous Chrome process is cooling down.
    # The supervisor still performs its own complete preflight under the lease.
    monitor = HostHealth()
    monitor.sample()
    until = time.monotonic() + 180
    while True:
        assert_runtime_not_blocked(ROOT)
        time.sleep(1)
        error = health_error(monitor.sample(), gpu_sample(), preflight=True)
        if not error:
            return
        if time.monotonic() >= until:
            raise RuntimeError(error)
        print('Waiting for idle host:', error, flush=True)
        time.sleep(4)


def read(path):
    return json.loads(path.read_bytes())


def collect(receipt, plan, attempt, mode):
    job = read(receipt / 'report.json')
    require(job['passed'] is True and job['exitCode'] == 0 and job['kind'] == KIND
            and job['containment'] == 'Windows job' and job['independentWatchdog']['armed'] is True
            and job['cpuLimitPercent'] == 12 and job['memoryLimitMiB'] == 8192
            and job['timeoutSeconds'] == LIMIT and job['stallSeconds'] == 40
            and job['command'][-3:] == [plan['pin'], mode, str(attempt)]
            and not job.get('cleanupError') and not job.get('error'), 'Invalid supervisor receipt')
    health = [json.loads(line) for line in (receipt / 'telemetry.jsonl').read_bytes().splitlines()]
    require(len(health) > 1 and health[0]['stage'] == 'preflight'
            and all(row['gpu'] and not health_error(row['host'], row['gpu'], preflight=i == 0)
                    for i, row in enumerate(health)), 'Missing or unhealthy telemetry')
    folder = EVIDENCE / ('windows-forecast-' + job['id'])
    report = read(folder / 'report.json')
    require(report['supervisorJob'] == job['id'] and report['passed'] is True
            and report['mode'] == mode and report['attempt'] == attempt and report['stage'] == STAGES[mode]
            and report['hostedPin'] == plan['pin'] and report['hosted'] == plan['hosted']
            and report['source'] == plan['source'] and report['sourceUnchanged'] is True
            and report['visible'] is True and not report['consoleErrors'] and not report.get('cleanupErrors')
            and report['limits'] == {'ticks': TICKS[mode], 'frames': 4096}, 'Invalid browser receipt')
    check_browser(report['browser'])
    captures = {key: digest((folder / f'camera-{key}.png').read_bytes()) for key in ('0', '64')}
    result = report['result']
    require(captures == report['battlefieldImages']
            and check_result(result, plan['hosted']['revision'], captures, mode) == report['frames'],
            'Incomplete frame evidence')
    live = result['passes']['live']
    markers = [frame for frame in live['frames'] if frame['forecastTick'] is not None]
    samples = []
    for query, frame in zip(live['queries'], markers, strict=True):
        samples.append({**query, 'drawMs': frame['workMs'], 'renderMs': frame['renderMs'],
                        'frameCompletionMs': frame['completionMs'], 'marker': frame['forecastTick']})
    return {'mode': mode, 'attempt': attempt, 'job': job['id'], 'pin': report['hostedPin'],
            'configuration': [report['machine'], report['browser']['version']['product'], result['adapter']],
            'samples': samples, 'exactTicks': result['exactTicks'],
            'receiptSHA256': digest((receipt / 'report.json').read_bytes()),
            'reportSHA256': digest((folder / 'report.json').read_bytes())}


def main():
    assert_runtime_not_blocked(ROOT)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('capture', type=Path)
    parser.add_argument('pin')
    parser.add_argument('--resume', type=uuid.UUID, help='Resume the same plan without replacing any launched attempt')
    args = parser.parse_args()
    require(sys.platform == 'win32', 'Expected Windows')
    before = source()
    capture = args.capture.resolve(strict=True)
    pin, _, files = load_capture(capture, args.pin, before['tree'], series=True)
    plan = {'source': before, 'pin': args.pin, 'hosted': pin, 'attempts': 20, 'trace': False}
    series = str(args.resume or uuid.uuid4())
    folder = EVIDENCE / ('forecast-series-' + series)
    print('Forecast series', folder, flush=True)
    if args.resume:
        require(read(folder / 'plan.json') == plan and (folder / 'inputs.json').read_bytes() == files['inputs.json'],
                'Changed series plan')
    else:
        folder.mkdir(parents=True)
        durable_json(folder / 'plan.json', plan)
        (folder / 'inputs.json').write_bytes(files['inputs.json'])
    receipts = host_directory()
    root = receipts / 'receipts' / folder.name if receipts else folder
    stages = []
    for attempt, mode in schedule():
        slot = root / f'{attempt:02}-{mode}'
        # A supervisor refusal before child creation has no observation. Keep
        # that receipt, and only resume such a slot on an explicit invocation.
        prior = sorted(slot.glob('*/report.json'))
        launched = [path.parent for path in prior if 'childPid' in read(path)]
        require(len(launched) <= 1 and len(prior) == len(list(slot.glob('*'))), 'Ambiguous or interrupted job')
        if launched:
            receipt = launched[0]
        else:
            await_idle()
            require(source() == before, 'Source changed between stages')
            receipt = slot / uuid.uuid4().hex
            command = [sys.executable, '-m', 'scripts.verification_guard', '--kind', KIND,
                       '--timeout', str(LIMIT), '--output', str(receipt), '--', sys.executable,
                       '-m', 'scripts.verify_windows_forecast', str(capture), args.pin, mode, str(attempt)]
            print('Starting', attempt, mode, flush=True)
            status = subprocess.call(command, cwd=ROOT)
            require(status == 0, f'Stopped at {attempt} {mode}. Inspect {receipt}')
        stage = collect(receipt, plan, attempt, mode)
        require(not stages or stages[0]['configuration'] == stage['configuration'], 'Configuration changed')
        require(stage['job'] not in {item['job'] for item in stages}, 'Duplicate job')
        stages.append(stage)
        durable_json(folder / 'observations.json', stages)
        print('Verified', len(stages), 'of 60;', sum(len(row['samples']) for row in stages), 'observations', flush=True)
    subprocess.run([sys.executable, '-m', 'scripts.verification_guard', '--kind', 'cpu', '--timeout', '120',
                    '--', 'node', 'scripts/battlefield/score-baseline.mjs', str(folder)], cwd=ROOT, check=True)


if __name__ == '__main__':
    main()
