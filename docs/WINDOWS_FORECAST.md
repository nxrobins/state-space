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
