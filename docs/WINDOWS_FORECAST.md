# Visible Windows forecast check

This supervised check runs the continuous, fresh crossing once on an RTX 4090.
It checks replay and records visible latency. One run cannot qualify the 100 ms
target. Each request starts after the previous commit, with speculative work off.

## Prepare the capture

Use a clean checkout and a successful **Battlefield benchmark** hosted run for
its Git tree. Download the run's battlefield artifact to a new ignored folder.
Use its `battlefield/capture-*` directory containing `windows.json` and `native/`.
Copy the 64-character **Windows forecast pin** from the hosted capture step log.
Keep that independently obtained hash with the run URL. A PR build can have a
different merge revision and the same source tree as the local branch.

Check incident holds in this and sibling checkouts, the [contributor
instructions](../CONTRIBUTING.md) and available resources before launching.
Use installed Google Chrome, Node 22 and the project Python interpreter.
Leave the window visible until it closes. The following command runs from the
checkout root with the capture path and pin supplied as PowerShell variables.

```powershell
python -m scripts.verify_windows_forecast $capture $pin
```

The supervisor owns one job, monitors the host and NVIDIA telemetry, and arms
the independent watchdog. The GPU profile limits the process tree to 12% CPU
and 8 GiB of memory with a 120-second deadline and a 40-second stall limit.
Do not change these limits or bypass a failed preflight. Keep any failed receipt.

The controller reports advances in completed decisions across the recorded and
live passes (24 each). Each decision counts after the committed playback finishes.
Repeated frames and unchanged polls cannot keep a stuck worker alive.
Checkpoint and mission stages report each completed restore separately.
They never advance the continuous crossing counter.

## Read both receipts

Under `dist/verification/`, match `windows-forecast-<job>/report.json` and the
two camera PNGs with `<job>/report.json` and `<job>/telemetry.jsonl`. A configured
host state directory stores the supervisor receipt under its own receipts root.
Require both reports to pass, a matching job ID, healthy telemetry, the armed
watchdog, a zero exit code and clean shutdown. A browser report alone is
insufficient.

The recorded pass draws reference views. The live pass warms up for four ticks,
restores tick 92, and compares 24 previews and commits across 96 ticks. The two
camera checks and both 32-frame warm-ups count toward the 4,096-frame bound.
Use `result.passes.live.queries[].predictionVisibleMs` for submission through GPU
completion of the frame showing the fourth tick. OS scanout is excluded.
Keep worker times, missed deadlines and lost display slots as separate diagnostics.

## Development baseline

For a full series use the same clean Windows tree, a capture whose hosted
reference step passed, and the independent pin from that run. The capture
directory must also contain `restore-worker.js`, `inputs.json` and `expected.json`.

```powershell
python -m scripts.windows_forecast_series $capture $pin
```

The controller runs 20 rounds in continuous, checkpoint and mission order.
Each of the 60 visible launches has its own supervisor and two camera checks.
Checkpoint and mission stages use 96 and 20 ticks respectively. They start one
worker per decision and submit on readiness with no practice or warm-up frames.
Only the page has the answers. The worker receives the state, then the order.
The mission worker cancels the partial preview after display.

The printed series directory retains the plan, per-slot supervisor receipts,
input bytes, observations and final JSON and CSV. Match each job ID to its
`windows-forecast-<job>` browser directory. A changed configuration, failed
replay or missing evidence stops the series. If interrupted between launches,
use the same command with `--resume <series-uuid>`. Prior launches are checked
again and never replaced. Keep failed series and begin a separate series if
a measured attempt failed. Only a complete series produces a score. A correct
slow forecast counts as a timing miss. Each decision needs 19 of 20 under
100 ms, with the median, p95 and maximum reported separately.

## Paired corner-velocity pilot

Keep the original PR 4 checkout, captures and failed series intact. The
pre-optimization diagnostic at `1ce10bd7` counted calls on a private build
and sampled the normal SDK separately. Those records describe that revision.

For a new comparison, use the verified control at `6734d246` for
`$originalCheckout`. Both sides must use the updated supervisor, progress
reporting and Chrome shutdown diagnostics. This control also includes the
contact cache and liquid solver changes that landed after PR 4. Its
[hosted capture](https://github.com/nxrobins/state-space/actions/runs/49751227347/job/153262882850)
has the same Git tree. Use that capture directory for `$originalCapture`
and the Windows forecast pin from that run for `$originalPin`. Build the
SDK in the clean control checkout and set `$originalSDK` to an ignored
`.mjs` copy of its multiphysics entry. Both comparison paths use the
tree and SDK hashes in `scripts/battlefield/paired-control.json`.
Start a fresh series. Earlier attempts remain separate.

The affected cases are both crossing modes from tick 96 through 184. Tick 92
and the five mission orders exercise only the particle path in these checks.

From the clean candidate checkout, build the candidate SDK and use its matching
hosted capture. Run each command separately. The Windows series opens 120
visible windows in sequence. Keep both checkouts unchanged throughout.

```powershell
python -B -m scripts.verification_guard --kind cpu --timeout 1200 -- node scripts/battlefield/compare-cpu.mjs $originalCapture $originalSDK
python -m scripts.windows_forecast_series $capture $pin --against $originalCheckout $originalCapture $originalPin
node scripts/battlefield/score-pairs.mjs $seriesFolder $cpuSummary
```

Use the CPU job's `forecast-cpu-pairs/<id>/summary.json` as `$cpuSummary` and
the printed series directory as `$seriesFolder`. The scorer checks the SDK and
reference hashes, the schedule, and both complete baseline scores. The CPU job
uses synchronous four-tick SDK calls and records thread CPU time and elapsed
time separately. Its timing ends before cancellation and result comparison.
Thread CPU measurements can be coarse on Windows.

Each order leads ten times per case. The comparison CSV reports original minus
candidate in milliseconds. For each metric and decision, both groups of ten
paired differences must have a median greater than the original series'
median absolute deviation to count as faster. A loss uses the same test in
reverse. For these comparisons the median averages the middle two values.
The existing visible latency gate keeps its nearest-rank percentiles.
Require both CPU metrics for a computational gain and review regressions
before expanding. Keep all attempts, including scheduler delays.
