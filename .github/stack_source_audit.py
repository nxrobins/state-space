"""Exercise the M3 reference-input check with isolated file mutations only."""

import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

from scripts.verify_volume_replay import _sources

if sys.platform != "linux" or os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("Hosted CPU review only")

traces = Path("../traces") / Path.cwd().name
manifest = json.loads((traces / "sourceHashes.json").read_text())
chunk = "engine/experimental/volume/chunk-operations.ts"
world = "engine/experimental/volume/world-core.ts"
built = "dist/sdk/state-space-world.js"
assert all(key in manifest for key in [world, chunk, built])
report = {"sourceHashes": manifest}
results = {}
with tempfile.TemporaryDirectory() as scratch:
    root = Path(scratch)
    for key in manifest:
        assert (root / key).resolve().is_relative_to(root)
        (root / key).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(key, root / key)
    current, reference = _sources(root, "m3", report)
    assert current == manifest
    print("M3 manifest size", len(current), "reference inputs", sorted(reference))
    for key in [world, built, "examples/cavern/verify.js", chunk]:
        file = root / key
        before = file.read_bytes()
        if key == chunk:
            after = before.replace(
                b"checkedInteger(edits.length, 0, 64,",
                b"checkedInteger(edits.length, 0, 63,",
            )
        else:
            after = before + b"\n// diagnostic change to isolated copy\n"
        assert before != after
        file.write_bytes(after)
        try:
            changed, bound = _sources(root, "m3", report)
            assert bound == reference
            assert [name for name in changed if changed[name] != manifest[name]] == [
                key
            ]
            outcome = "accepted with new source hash"
        except ValueError as err:
            assert str(err).startswith("CPU reference inputs changed")
            outcome = "rejected"
        finally:
            file.write_bytes(before)
        results[key] = outcome
        print(key, outcome)
    assert _sources(root, "m3", report) == (current, reference)
assert results[world] == results[built] == "rejected"
assert results["examples/cavern/verify.js"].startswith("accepted")
gap = results[chunk] != "rejected"
print("Changed CPU helper accepted against old reference:", gap)
(traces / "mutations.json").write_text(
    json.dumps({"reference": reference, "controls": results, "gap": gap}, indent=2)
)
