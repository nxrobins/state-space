"""Compare identical dry-run inputs. M3 receipts must gain just one pinned CPU hash."""

from pathlib import Path
import json
import re

folder = Path("traces")
chunk = "engine/experimental/volume/chunk-operations.ts"
prior, revised = [
    json.loads((folder / rev / "mutations.json").read_text())
    for rev in ("prior", "revised")
]
assert prior["gap"] and not revised["gap"]
assert prior["reference"].keys() | {chunk} == revised["reference"].keys()
assert all(v == revised["reference"][k] for k, v in prior["reference"].items())
for k, v in prior["controls"].items():
    assert revised["controls"][k] == ("rejected" if k == chunk else v)
rows = []
for rev in ("prior", "revised"):
    body = (folder / rev / "common.log").read_text()
    records = dict(re.findall(r"State Space comparison (\S+) ([a-f0-9]{64})", body))
    assert len(records) == 28
    rows.append(records)
assert rows[0].keys() == rows[1].keys()
assert {k for k in rows[0] if rows[0][k] != rows[1][k]} == {
    k for k in rows[0] if k.startswith("volume-m3-")
}
for key in rows[0]:
    left, right = [
        json.loads((folder / rev / (key + ".json")).read_text())
        for rev in ("prior", "revised")
    ]
    if key.startswith("volume-m3-"):
        assert chunk not in left[2]["referenceInputHashes"]
        assert (
            right[2]["referenceInputHashes"].pop(chunk)
            == left[2]["sourceHashes"][chunk]
        )
    assert left == right, key
print("Control results confirmed. Only the new hash in the 10 M3 receipts changed.")
