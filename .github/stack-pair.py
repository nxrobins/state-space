"""Compare pinned implementations with both sets of tests on an isolated hosted runner."""

import os
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

if os.environ.get("GITHUB_ACTIONS") != "true" or not sys.platform.startswith("linux"):
    raise SystemExit("This comparison is for the hosted Ubuntu audit job only.")
mode = sys.argv[1]
refs = {
    "prior": "db78ed63fec58226ec2f66479bc85083caa79ff1",
    "revised": "305417ab07421ef01f00ef3e0aa51cceb711398d",
}
out = Path("traces").resolve()
out.mkdir()
probe = Path("probe/.github").resolve()
guard = [
    "uv",
    "run",
    "python",
    "-B",
    "-m",
    "scripts.verification_guard",
    "--kind",
    "cpu",
    "--timeout",
    "90",
    "--",
]
versions = tuple(refs)
sequence = ["prior", "revised", "revised", "prior"]
errors = []
stats = []


def save(file, data):
    (out / file).write_text(json.dumps(data, indent=2) + "\n")


def check(condition, label):
    print(label, "OK" if condition else "DIFFERENT", flush=True)
    if not condition:
        errors.append(label)


def run(root, name, args, required=False):
    print(root, name, flush=True)
    start = time.monotonic()
    with (out / (name + ".log")).open("wb") as log:
        rc = subprocess.run(
            args, cwd=root, stdout=log, stderr=subprocess.STDOUT
        ).returncode
    stats.append([name, rc, time.monotonic() - start])
    save("commands.json", stats)
    body = re.sub(
        r"\x1b\[[0-9;]*m", "", (out / (name + ".log")).read_text(errors="replace")
    )
    if rc != 0:
        errors.append(name)
        print(body[-1750:], flush=True)
        if required:
            raise RuntimeError(name)
    else:
        print(
            "exit 0",
            round(stats[-1][-1], 3),
            re.findall(r"Tests\s+(\d+) passed", body),
            flush=True,
        )
    return body


def summary(body):
    rows = re.findall(r"State Space comparison (\S+) ([0-9a-f]{64})", body)
    assert len(set(k for k, h in rows)) == len(rows)
    return dict(sorted(rows))


def diff(before, after, tag):
    changed = {
        k: [before.get(k), after.get(k)]
        for k in sorted(before.keys() | after.keys())
        if before.get(k) != after.get(k)
    }
    save(tag + "-differences.json", changed)
    print(tag, len(before), len(after), len(changed), list(changed)[:12], flush=True)
    check(bool(before) and not changed, tag)


def layer(version):
    base = Path(version)
    files = (
        subprocess.check_output(
            ["git", "ls-files", "-z", "engine", "game", "tower-defense-rogue"],
            cwd=version,
        )
        .decode()
        .split("\0")
    )

    def is_test(p):
        return (
            p.endswith(".test.ts")
            or p.endswith(".test.fixtures.ts")
            or ("/test-support/" in p and p.endswith(".ts"))
        )

    return {p: (base / p).read_bytes() for p in files if is_test(p)}


def swap_tests():
    # Only the extra crossover runs use test files from the other revision.
    # Both complete stock suites run before this function is called.
    old, new = map(layer, versions)
    paths = [p for p in sorted(old.keys() | new.keys()) if old.get(p) != new.get(p)]
    assert not (old.keys() - new.keys())
    assert not set(paths) & {
        "engine/conformance.test.ts",
        "engine/structure.test.ts",
        "engine/sdk.test.ts",
    }
    assert not any("runtime-cases" in p for p in paths)

    def sha(b):
        return hashlib.sha256(b).hexdigest() if b is not None else None

    save("test-files.json", {p: [sha(old.get(p)), sha(new.get(p))] for p in paths})
    for p in paths:
        dst = Path("prior") / p
        dst.parent.mkdir(exist_ok=True, parents=True)
        dst.write_bytes(new[p])
        if p in old:
            (Path("revised") / p).write_bytes(old[p])
        else:
            # Preserve the new-only fixture outside discovery for the original-test run.
            park = Path("new-only") / p
            park.parent.mkdir(exist_ok=True, parents=True)
            (Path("revised") / p).rename(park)
    for root, expected in [("prior", new), ("revised", old)]:
        assert all(
            (Path(root) / p).read_bytes() == blob for p, blob in expected.items()
        )
        assert all(not (Path(root) / p).exists() for p in set(paths) - expected.keys())
        changes = (
            subprocess.check_output(["git", "diff", "--name-only"], cwd=root)
            .decode()
            .splitlines()
        )
        assert set(changes) <= set(paths)
    print("Rechecked reciprocal test inputs", len(paths), flush=True)


def compare_sets():
    reports = {}
    for i, v in enumerate(sequence):
        if i == 2:
            swap_tests()
        tests = v if i < 2 else ("prior" if v == "revised" else "revised")
        key = v + "-with-" + tests
        if mode == "engine":
            body = run(v, key, ["node", "scripts/verify_checks.mjs", "--suite", "unit"])
            digests = {
                k: h for k, h in summary(body).items() if not k.startswith("sdk-")
            }
        else:
            body = "\n".join(
                run(Path(v) / d, key + "-" + d, ["npm", "test"]) for d in games
            )
            digests = summary(body)
        counts = re.findall(r"Tests\s+(\d+) passed", body)
        reports[key] = (counts, digests)
        save(key + ".json", digests)
    for tests in versions:
        before, after = [reports[v + "-with-" + tests] for v in versions]
        check(
            before[0] == after[0] and len(before[0]) == (1 if mode == "engine" else 2),
            tests + " test counts",
        )
        if tests == "revised":
            check(
                len(before[1]) == (806 if mode == "engine" else 63),
                "full comparison count",
            )
            diff(before[1], after[1], mode)
    if mode == "games":
        captures = []
        for v in versions:
            shutil.copyfile(
                probe / "relic-comparison.ts",
                Path(v) / "tower-defense-rogue/src/game/run-comparison.test.ts",
            )
        for i, v in enumerate(sequence, 1):
            log = run(
                Path(v) / "tower-defense-rogue",
                f"relic-{i}-{v}",
                ["npm", "test", "--", "src/game/run-comparison.test.ts"],
            )
            rows = re.findall(r"Relic sample (\S+),(\d+),([a-f0-9]{64})", log)
            check(
                len(rows) == len(set(k for k, _, _ in rows)) == 187,
                "relic count " + str(i),
            )
            captures.append(rows)
        save("samples.json", captures)
        check(all(c == captures[0] for c in captures), "all game samples in order")


for v, ref in refs.items():
    assert (
        subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=v).decode().strip()
        == ref
    )
save("revisions.json", refs)
games = ["game", "tower-defense-rogue"]
for v in versions:
    if mode == "games":
        for game in games:
            run(Path(v) / game, v + "-install-" + game, ["npm", "ci"], True)
    else:
        run(v, v + "-uv", ["uv", "sync", "--locked"], True)
        run(v, v + "-npm", ["npm", "ci"], True)
        run(v, v + "-sdk", ["npm", "run", "build:sdk"], True)
        if mode == "engine":
            run(
                v,
                v + "-smoke",
                ["node", "scripts/verify_checks.mjs", "--suite", "smoke"],
            )
if mode in ("games", "engine"):
    compare_sets()
elif mode == "clients":
    sources = {
        (src, script): (Path(src) / "scripts" / script).read_bytes()
        for src in versions
        for script in [
            "check_tactical_session_sdk.mjs",
            "check_reactive_materials_sdk.mjs",
        ]
    }
    inventories = []
    built = {}
    installed = {}
    for v in versions:
        sdk = Path(v) / "stack-sdk.mjs"
        shutil.copyfile(probe / sdk.name, sdk)
        manifest = out / (v + "-inventory.json")
        run(v, v + "-inventory", guard + ["node", sdk.name, str(manifest)])
        if manifest.exists():
            inventories.append(json.loads(manifest.read_text()))
        package = out / v
        package.mkdir()
        run(
            v,
            v + "-pack",
            ["npm", "pack", "--ignore-scripts", "--pack-destination", str(package)],
            True,
        )
        (tgz,) = package.glob("*.tgz")
        with tempfile.TemporaryDirectory() as directory:
            client = Path(directory)
            run(
                v,
                v + "-install",
                [
                    "npm",
                    "install",
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                    "--prefix",
                    directory,
                    str(tgz),
                ],
                True,
            )
            for src in versions:
                for script in [
                    "check_tactical_session_sdk.mjs",
                    "check_reactive_materials_sdk.mjs",
                ]:
                    (Path(v) / "scripts" / script).write_bytes(sources[src, script])
                key = v + "-with-" + src
                body = run(
                    v,
                    "built-" + key,
                    guard + ["node", "scripts/check_tactical_session_sdk.mjs"],
                )
                built[key] = [
                    line
                    for line in body.splitlines()
                    if line.startswith('{"passed":true,')
                ]
                check(len(built[key]) == 1, "built " + key)
                test = client / "check_reactive_materials_sdk.mjs"
                test.write_bytes(sources[src, "check_reactive_materials_sdk.mjs"])
                body = run(
                    v,
                    "installed-" + key,
                    guard
                    + [
                        "node",
                        "--input-type=module",
                        "-e",
                        'const {checkReactiveMaterialsSdk}=await import(process.argv[1]); console.log("Installed",JSON.stringify(await checkReactiveMaterialsSdk()))',
                        str(test),
                    ],
                )
                installed[key] = [
                    line for line in body.splitlines() if line.startswith("Installed ")
                ]
                check(len(installed[key]) == 1, "installed " + key)
    for label, outputs in [("installed", installed), ("built", built)]:
        save(label + ".json", outputs)
        check(
            len(outputs) == 4
            and all(x == next(iter(outputs.values())) for x in outputs.values()),
            label + " cross-client outputs",
        )
    check(
        len(inventories) == 2 and all(len(x) == 15 for x in inventories),
        "all 15 SDK entry points",
    )
    if len(inventories) == 2:
        diff(*inventories, "exports")
else:
    raise ValueError(mode)
save("failures.json", errors)
if errors:
    raise RuntimeError(errors)
