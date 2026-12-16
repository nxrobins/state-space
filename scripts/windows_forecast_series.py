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


def schedule(paired=False):
    for attempt in range(1, 21):
        order = ('original', 'candidate') if attempt % 2 else ('candidate', 'original')
        for mode in STAGES:
            for label in (order if paired else ('candidate',)):
                yield attempt, mode, label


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


def check_control(hosted):
    control = read(ROOT / 'scripts/battlefield/paired-control.json')
    require(hosted['tree'] == control['tree'] and hosted['sdkSHA256'] == control['sdkSHA256'],
            'Expected the verified corner-velocity control tree and SDK')


def collect(receipt, plan, attempt, mode, evidence=EVIDENCE):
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
    folder = evidence / ('windows-forecast-' + job['id'])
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
    parser.add_argument('--against', nargs=3, metavar=('ORIGINAL_CHECKOUT', 'CAPTURE', 'PIN'))
    parser.add_argument('--resume', type=uuid.UUID, help='Resume the same plan without replacing any launched attempt')
    args = parser.parse_args()
    require(sys.platform == 'win32', 'Expected Windows')
    series = str(args.resume or uuid.uuid4())
    folder = EVIDENCE / ('forecast-series-' + series)
    print('Forecast series', folder, flush=True)
    builds = {'candidate': (ROOT, args.capture, args.pin)}
    if args.against:
        checkout, capture, pin = args.against
        builds['original'] = (Path(checkout).resolve(strict=True), Path(capture), pin)
    plans, outputs, stages = {}, {}, {}
    for label, (checkout, capture, pin) in builds.items():
        before = source(checkout)
        capture = capture.resolve(strict=True)
        hosted, _, files = load_capture(capture, pin, before['tree'], series=True)
        if label == 'original':
            check_control(hosted)
        plan = {'source': before, 'pin': pin, 'hosted': hosted, 'attempts': 20, 'trace': False}
        target = folder / label if args.against else folder
        if args.resume:
            require(read(target / 'plan.json') == plan and
                    (target / 'inputs.json').read_bytes() == files['inputs.json'], 'Changed series plan')
        else:
            target.mkdir(parents=True)
            durable_json(target / 'plan.json', plan)
            (target / 'inputs.json').write_bytes(files['inputs.json'])
        plans[label], outputs[label], stages[label] = plan, target, []
    if args.against:
        left, right = (p['hosted'] for p in plans.values())
        require(left['sdkSHA256'] != right['sdkSHA256'] and
                all(left[k] == right[k] for k in ('inputsSHA256', 'expectedSHA256')), 'Unmatched builds')
    receipts = host_directory()
    root = receipts / 'receipts' / folder.name if receipts else folder
    jobs = []
    configuration = None
    for attempt, mode, label in schedule(bool(args.against)):
        checkout, capture, pin = builds[label]
        plan = plans[label]
        slot = (root / label if args.against else root) / f'{attempt:02}-{mode}'
        # A supervisor refusal before child creation has no observation. Keep
        # that receipt, and only resume such a slot on an explicit invocation.
        prior = sorted(slot.glob('*/report.json'))
        launched = [path.parent for path in prior if 'childPid' in read(path)]
        require(len(launched) <= 1 and len(prior) == len(list(slot.glob('*'))), 'Ambiguous or interrupted job')
        if launched:
            receipt = launched[0]
        else:
            await_idle()
            require(source(checkout) == plan['source'], 'Source changed between stages')
            receipt = slot / uuid.uuid4().hex
            command = [sys.executable, '-m', 'scripts.verification_guard', '--kind', KIND,
                       '--timeout', str(LIMIT), '--output', str(receipt), '--', sys.executable,
                       '-m', 'scripts.verify_windows_forecast', str(capture.resolve(strict=True)),
                       pin, mode, str(attempt)]
            print('Starting', attempt, mode, label, flush=True)
            status = subprocess.call(command, cwd=checkout)
            require(status == 0, f'Stopped at {attempt} {mode}. Inspect {receipt}')
        stage = collect(receipt, plan, attempt, mode, checkout / 'dist/verification')
        if configuration is None:
            configuration = stage['configuration']
        require(configuration == stage['configuration'], 'Configuration changed')
        require(stage['job'] not in jobs, 'Duplicate job')
        jobs.append(stage['job'])
        stages[label].append(stage)
        durable_json(outputs[label] / 'observations.json', stages[label])
        if args.against:
            durable_json(folder / 'sequence.json', jobs)
        print('Verified', len(jobs), 'of', 60 * len(builds), label, attempt, mode, flush=True)
    for target in outputs.values():
        subprocess.run([sys.executable, '-m', 'scripts.verification_guard', '--kind', 'cpu', '--timeout', '120',
                        '--', 'node', 'scripts/battlefield/score-baseline.mjs', str(target)], cwd=ROOT, check=True)


if __name__ == '__main__':
    main()
