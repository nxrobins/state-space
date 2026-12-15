"""Run the release gate as supervised stages; retain commands, output and source hashes."""

import argparse
import functools
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
# The supervisor stops a child that prints nothing for 40 seconds, and each gate
# step's own output is captured, so the gate reports liveness well inside that.
HEARTBEAT_SECONDS = 15
# The supervisor refuses a longer --timeout, so the gate runs as stages that each fit in one.
SUPERVISOR_LIMIT_SECONDS = 1800
# Starting a step, ending its process tree and saving the report, on top of its deadline.
STEP_OVERHEAD_SECONDS = 15
# Interpreter start, loading the report and a margin before the supervisor's own deadline.
STAGE_RESERVE_SECONDS = 60
# A step that cannot have this long is not started.
MINIMUM_STEP_SECONDS = 10
# The previous stage has only just stopped. The gate waits this long before each look at the host.
STAGE_SETTLE_SECONDS = 5
# How long the gate waits for a host that the next stage's preflight would refuse.
STAGE_SETTLE_LIMIT_SECONDS = 300


def run_with_heartbeat(run, heartbeat=HEARTBEAT_SECONDS, stream=None, limit=None):
    """Return run() from a worker thread, printing one line per heartbeat until it finishes.

    Exceptions from run() are raised in the caller, including BaseException. After limit
    seconds the heartbeat goes quiet: a step that outlives its own deadline must look stalled
    to the supervisor instead of holding the job open until its timeout.
    """
    stream = stream or sys.stdout
    outcome = {}

    def target():
        try:
            outcome["value"] = run()
        except BaseException as error:  # Re-raised below, in the caller's thread.
            outcome["error"] = error

    started = time.monotonic()
    worker = threading.Thread(target=target, daemon=True)
    worker.start()
    while True:
        worker.join(heartbeat)
        if not worker.is_alive():
            break
        elapsed = time.monotonic() - started
        if limit is None or elapsed <= limit:
            print(f"  ... still running ({elapsed:.0f} s)", file=stream, flush=True)
    if "error" in outcome:
        raise outcome["error"]
    return outcome["value"]


def source_hashes() -> dict[str, str]:
    paths = []
    for directory in ("engine", "eval", "tests", "locked", "web", "scripts", "examples", "game/src", "tower-defense-rogue/src"):
        paths.extend(path for path in (ROOT / directory).rglob("*")
                     if path.suffix in (".py", ".ts", ".js", ".mjs", ".json", ".wgsl", ".html", ".css", ".c", ".wasm")
                     and not any(part in ("node_modules", "__pycache__", ".ruff_cache") for part in path.parts))
    paths.extend(ROOT / name for name in ("pyproject.toml", "package.json", "package-lock.json", "uv.lock",
                                         "evolve_ss.py", "test_invariants.py", "test_cascade.py",
                                         "ENGINE_CONTRACT.md", "ENGINE_INVARIANTS.md", "docs/SDK.md", "docs/EVOLUTION.md", "docs/STRUCTURES.md", "docs/PRESSURE.md", "docs/CAPABILITIES.md"))
    return {path.relative_to(ROOT).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(paths) if path.is_file()}


@dataclass(frozen=True)
class Stage:
    """One supervised job. Each step is (directory, command, deadline in seconds)."""
    name: str
    kind: str
    steps: tuple

    @property
    def timeout(self) -> int:
        return sum(deadline + STEP_OVERHEAD_SECONDS for _, _, deadline in self.steps) + STAGE_RESERVE_SECONDS


def gate_stages(report: Path, browser_cli: str | None = None) -> tuple[Stage, ...]:
    """Every command of the release gate, in order.

    A command starts with python, npm or node; tool_paths() names the executable when the step
    starts. The cpu stage's deadlines are at least three times what each step took under the
    supervisor's cpu profile on a 16-thread Windows host. The other stages have not been timed
    under the supervisor: their deadlines are the limits their entry points declare, or the
    gate's earlier ones.
    """
    sdk_report = str(report.with_name(report.stem + "-sdk.json"))
    browser = ["--browser-cli", browser_cli] if browser_cli else []
    return (
        Stage("cpu", "cpu", (
            (".", ["python", "-m", "engine.lint"], 120),
            (".", ["python", "-m", "ruff", "check", "."], 60),
            (".", ["npm", "test"], 360),
            (".", ["npm", "run", "lint"], 60),
            (".", ["npm", "run", "typecheck"], 120),
            ("game", ["npm", "test"], 120),
            ("game", ["npm", "run", "build"], 120),
            ("tower-defense-rogue", ["npm", "test"], 120),
            ("tower-defense-rogue", ["npm", "run", "build"], 120),
            (".", ["node", "--test", "examples/lab/lab.test.mjs"], 60),
        )),
        Stage("native", "gpu", (
            (".", ["python", "-m", "scripts.verify_adapter"], 60),
            # Includes the long cascade and invariant scenarios through tests/test_root_scenarios.py.
            (".", ["python", "-m", "unittest", "discover", "-s", "tests", "-v"], 600),
            (".", ["npm", "run", "test:native", "--", "--file", "engine/conformance.test.ts"], 180),
            (".", ["npm", "run", "test:native", "--", "--file", "engine/structure.test.ts"], 180),
            (".", ["npm", "run", "test:native", "--", "--file", "engine/sdk.test.ts"], 180),
            (".", ["npm", "run", "test:demos"], 180),
        )),
        Stage("clients", "gpu", (
            (".", ["python", "scripts/verify_sdk.py", "--report", sdk_report], 600),
            (".", ["python", "-m", "scripts.verify_browser", "--output", str(report.with_name(report.stem + "-browser")),
                   "--sdk-report", sdk_report, *browser], 600),
        )),
        Stage("evaluation", "gpu", (
            (".", ["python", "-m", "eval.verify", "--benchmark", "--output", str(report.with_name(report.stem + "-evaluation"))], 900),
        )),
    )


def tool_paths() -> dict:
    """The executables behind the three names a gate command may start with."""
    return {"python": sys.executable, "npm": shutil.which("npm.cmd" if sys.platform == "win32" else "npm"),
            "node": shutil.which("node")}


@functools.lru_cache(maxsize=4)
def host_paths(checkout: Path) -> tuple[tuple[str, str], ...]:
    """Each spelling of this host's checkout, home and temporary directories, longest first."""
    pairs = set()
    for place, label in ((checkout, "<checkout>"), (Path.home(), "<home>"), (Path(tempfile.gettempdir()), "<temp>")):
        # A tool may print the resolved form of a directory the environment names another way.
        for path in {place, place.resolve()}:
            if len(path.parts) > 1:
                pairs.update((spelling, label) for spelling in (str(path), path.as_posix(), str(path).replace("\\", "\\\\")))
    return tuple(sorted(pairs, key=lambda pair: (-len(pair[0]), pair)))


def scrub(text: str) -> str:
    """Replace this host's checkout, home and temporary directories with placeholders.

    A report may be copied into the repository as evidence, and host paths do not belong there.
    Other host details that a step prints are not recognised.
    """
    for spelling, label in host_paths(ROOT):
        text = re.sub(re.escape(spelling) + r"(?![\w.-])", lambda _match: label, text,
                      flags=re.IGNORECASE if os.name == "nt" else 0)
    return text


def save_report(path: Path, report: dict) -> None:
    """Replace the report in one step, so a stop during the write keeps the last complete one."""
    from scripts.verification_journal import durable_json
    path.parent.mkdir(parents=True, exist_ok=True)
    durable_json(path, report)


def load_report(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def adapter_record(stdout: str):
    """What the adapter probe printed about the native adapter, or None when it printed nothing."""
    for line in reversed(stdout.splitlines()):
        try:
            value = json.loads(line)
        except ValueError:
            continue
        if isinstance(value, dict) and "adapter" in value:
            return value
    return None


def require_stage_job(stage: Stage) -> None:
    from scripts.verification_job import live_job
    if not live_job() or os.environ.get("STATE_SPACE_VERIFICATION_KIND") != stage.kind:
        raise RuntimeError(f"Stage {stage.name} runs only inside the {stage.kind} job that python -m engine.verify starts for it")


def run_stage(name: str, report_path: Path, logs: Path, browser_cli: str | None = None) -> int:
    """Run one stage's steps inside its supervisor job, saving the report after each one."""
    from scripts.verification_step import KILL_GRACE_SECONDS, StepNotContained, run_step
    started = time.monotonic()
    stage = {stage.name: stage for stage in gate_stages(report_path, browser_cli)}[name]
    require_stage_job(stage)
    if stage.kind == "gpu":
        # A GPU stage that cannot find an adapter must fail, never skip, whatever the caller's shell held.
        os.environ["STATE_SPACE_REQUIRE_GPU"] = "1"
    tools = tool_paths()
    report = load_report(report_path)
    ends = started + stage.timeout - STAGE_RESERVE_SECONDS
    blocked = None
    checks = []
    for index, (cwd, command, deadline) in enumerate(stage.steps, 1):
        check = {"stage": name, "cwd": cwd, "command": [scrub(part) for part in command]}
        allowed = min(deadline, int(ends - time.monotonic()))
        print(f"Verify ({cwd}): {' '.join(check['command'])}", flush=True)
        if blocked or allowed < MINIMUM_STEP_SECONDS:
            check.update(exitCode=None, notStarted=True,
                         error="Not started: " + (blocked or "the stage had no time left for it"))
        else:
            log = logs / f"{name}-{index:02d}"
            check["deadlineSeconds"] = allowed
            try:
                # Past its deadline and the time to stop its tree, the step is stuck: let the supervisor see silence.
                check.update(run_with_heartbeat(
                    lambda: run_step([tools[command[0]], *command[1:]], cwd=ROOT / cwd, deadline=allowed,
                                     stdout_log=log.with_suffix(".stdout.log"), stderr_log=log.with_suffix(".stderr.log")),
                    limit=allowed + KILL_GRACE_SECONDS + HEARTBEAT_SECONDS))
            except StepNotContained as error:
                # Its processes may still be running, so nothing else in this stage starts.
                blocked = f"an earlier step could not be stopped ({error})"
                check.update(exitCode=None, error=str(error))
            for key in ("stdout", "stderr", "error"):
                if key in check:
                    check[key] = scrub(check[key])
            if "scripts.verify_adapter" in command:
                report["adapter"] = adapter_record(check.get("stdout", ""))
        checks.append(check)
        report["checks"].append(check)
        # A stage stopped by its supervisor keeps the steps it finished.
        save_report(report_path, report)
        seconds = "" if "wallSeconds" not in check else f" in {check['wallSeconds']:.1f} s"
        print(("  PASS" if check["exitCode"] == 0 else f"  FAIL: {check.get('error', 'exit code ' + str(check['exitCode']))}") + seconds, flush=True)
    return int(any(check["exitCode"] != 0 for check in checks))


def launch_stage(stage: Stage, report_path: Path, run_directory: Path, browser_cli: str | None = None) -> int:
    """Run one stage as its own supervised job; return the supervisor's exit code."""
    command = [sys.executable, "-m", "scripts.verification_guard", "--kind", stage.kind, "--timeout", str(stage.timeout),
               "--output", str(run_directory / stage.name), "--",
               sys.executable, "-m", "engine.verify", "--run-stage", stage.name, "--report", str(report_path),
               "--logs", str(run_directory / "steps"), *(["--browser-cli", browser_cli] if browser_cli else [])]
    return subprocess.call(command, cwd=ROOT)


def wait_for_host(stage: Stage) -> dict:
    """Wait until the supervisor's preflight would accept this host for the stage's job.

    A job may run with the GPU at up to 75 C and the processor busy. The next job's preflight
    refuses a GPU at 65 C or in use, and a processor more than half busy, and a refusal ends the
    gate. So the gate applies the supervisor's own preflight check to the same readings every
    STAGE_SETTLE_SECONDS, for STAGE_SETTLE_LIMIT_SECONDS at most. It never decides for the
    supervisor: when the time is up, or a reading cannot be taken, the stage's job is started
    and its preflight accepts or refuses the host.
    """
    from scripts.verification_health import HostHealth, gpu_sample, health_error
    started = time.monotonic()
    waited_for, ready = [], False
    try:
        health = HostHealth()
        health.sample()  # Each later sample gives the processor's use since the one before it.
        while not ready:
            time.sleep(STAGE_SETTLE_SECONDS)
            refusal = health_error(health.sample(), gpu_sample() if stage.kind in ("gpu", "frames") else None, preflight=True)
            ready = refusal is None
            if refusal and refusal not in waited_for:
                waited_for.append(refusal)
                print(f"Stage {stage.name} waits for the host, {STAGE_SETTLE_LIMIT_SECONDS} s at most: {refusal}", flush=True)
            if time.monotonic() - started >= STAGE_SETTLE_LIMIT_SECONDS:
                break
    except Exception as error:  # The supervisor takes its own readings and refuses the job without them.
        waited_for.append(scrub(f"host readings unavailable: {error}"))
    return {"seconds": round(time.monotonic() - started, 1), "ready": ready, "waitedFor": waited_for}


def stage_record(stage: Stage, code: int | None, receipt_directory: Path | None, checks: list,
                 host_wait: dict | None = None) -> dict:
    """What the gate keeps about one stage's job; the receipt folder holds the rest.

    Without a receipt folder the stage was not started. hostWait is what wait_for_host returned
    before the job; the first stage of a run has none.
    """
    record = {"name": stage.name, "kind": stage.kind, "timeoutSeconds": stage.timeout, "steps": len(stage.steps),
              "recorded": sum(check["stage"] == stage.name for check in checks), "hostWait": host_wait,
              "supervisorExitCode": code, "receipt": None}
    if receipt_directory is None:
        return record
    try:
        receipt = json.loads((receipt_directory / "report.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return record
    job = (receipt.get("lastHealth") or {}).get("job") or {}
    record["receipt"] = {key: scrub(value) if isinstance(value, str) else value
                         for key, value in {**{name: receipt.get(name) for name in (
                             "id", "passed", "exitCode", "error", "cleanupError", "startedAt", "finishedAt",
                             "containment", "cpuLimitPercent", "memoryLimitMiB")},
                             "cpuSeconds": job.get("cpuSeconds"), "peakMemoryMiB": job.get("peakMemoryMiB")}.items()
                         if value is not None}
    return record


def main() -> int:
    from scripts.verification_guard import assert_runtime_not_blocked
    # An incident hold stops the gate before argument parsing or any work.
    assert_runtime_not_blocked(ROOT)
    names = [stage.name for stage in gate_stages(Path("report.json"))]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, help="report to write; by default verification.json in a new folder under "
                        "dist/verification/release-gate. An existing report is never overwritten")
    parser.add_argument("--browser-cli", default=os.environ.get("STATE_SPACE_BROWSER_CLI"), help="agent-browser executable or JavaScript launcher; otherwise use PATH")
    parser.add_argument("--only", help="comma-separated stages to run instead of the whole gate (" + ", ".join(names)
                        + "). A partial run is a preflight, never a release result")
    parser.add_argument("--run-stage", choices=names, help=argparse.SUPPRESS)
    parser.add_argument("--logs", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.run_stage:
        if args.report is None or args.logs is None:
            parser.error("--run-stage is how the gate re-enters itself inside a supervisor job; use --only to choose stages")
        return run_stage(args.run_stage, args.report, args.logs, args.browser_cli)

    from scripts.verification_job import live_job
    if live_job():
        parser.error("the gate starts one supervised job for each stage; run it outside a verification job")
    selection = names if args.only is None else [name.strip() for name in args.only.split(",") if name.strip()]
    if not selection or len(set(selection)) != len(selection) or any(name not in names for name in selection):
        parser.error("--only takes each of these stages at most once: " + ", ".join(names))
    if None in tool_paths().values():
        raise RuntimeError("npm and node are required to verify the browser engine and integration clients")
    # New raw output belongs under the ignored dist/verification; each run gets a folder of its own.
    run_directory = ROOT / "dist/verification/release-gate" / (
        datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:8])
    report_path = (args.report or run_directory / "verification.json").resolve()
    if report_path.exists():
        parser.error(f"{report_path} exists. A report is evidence and is never overwritten; choose another --report")
    selected = [stage for stage in gate_stages(report_path, args.browser_cli) if stage.name in selection]
    before = source_hashes()
    report = {"reportVersion": 2, "startedAt": datetime.now(timezone.utc).isoformat(), "python": sys.version,
              "platform": platform.platform(), "sourceHashes": before, "selection": [stage.name for stage in selected],
              # Each stage's supervisor receipt and every step's complete output are in this folder of the checkout.
              "runDirectory": run_directory.relative_to(ROOT).as_posix(),
              "stages": [], "checks": [], "complete": False, "passed": False}
    save_report(report_path, report)
    stopped = None
    for stage in selected:
        if stopped:
            report["stages"].append({**stage_record(stage, None, None, report["checks"]),
                                     "notStarted": f"the {stopped} stage did not run to its own exit"})
            continue
        host_wait = wait_for_host(stage) if report["stages"] else None
        print(f"Stage {stage.name}: {len(stage.steps)} commands in one {stage.kind} job, {stage.timeout} s at most", flush=True)
        code = launch_stage(stage, report_path, run_directory, args.browser_cli)
        try:
            report = load_report(report_path)
        except (OSError, ValueError):
            pass  # Keep the report as this process last saved it; the stage record shows what is missing.
        record = stage_record(stage, code, run_directory / stage.name, report["checks"], host_wait)
        report["stages"].append(record)
        save_report(report_path, report)
        receipt = record["receipt"]
        if receipt is None or "error" in receipt or "cleanupError" in receipt:
            # The supervisor refused this job, stopped it or left no receipt. That is a host
            # condition to look at, so no later stage starts on the same host in this run.
            stopped = stage.name
            print(f"Stage {stage.name} did not run to its own exit: "
                  f"{(receipt or {}).get('error') or (receipt or {}).get('cleanupError') or 'no supervisor receipt'}. "
                  "No later stage was started.", flush=True)
    report["sourceUnchangedDuringVerification"] = before == source_hashes()
    ran_every_step = (all(record["recorded"] == record["steps"] for record in report["stages"])
                      and not any(check.get("notStarted") for check in report["checks"]))
    selection_passed = (ran_every_step and report["sourceUnchangedDuringVerification"]
                        and all(check["exitCode"] == 0 for check in report["checks"])
                        and all(record["supervisorExitCode"] == 0 for record in report["stages"]))
    # Only the whole gate can be complete or passed; a selection reports its own result beside them.
    report["complete"] = ran_every_step and len(selected) == len(names)
    report["selectionPassed"] = selection_passed
    report["passed"] = report["complete"] and selection_passed
    report["finishedAt"] = datetime.now(timezone.utc).isoformat()
    save_report(report_path, report)
    print(f"Report: {report_path}")
    if len(selected) != len(names):
        print("Not a release result. Stages not run: " + ", ".join(name for name in names if name not in selection))
    return int(not selection_passed)


if __name__ == "__main__":
    raise SystemExit(main())
