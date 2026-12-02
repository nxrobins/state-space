# Windows native GPU regression, 2026-11-29

Every native Python GPU test, the three native fixtures and five structural browser stages passed on one Windows host with an RTX 4090, at merge revision `d4dfcc43e8e8c23aced24e540ce1ac58a5e9d389` (pull request #133). It is the first recorded native run since the 2D thermal and phase kernels changed on 2026-10-31, and the first recorded compile and run of the structural edit kernel's energy floor from #133.

This is a regression run. It is not a release gate (`python -m engine.verify` was not run) and it measures no performance.

| Group | Runs | Result |
| --- | ---: | --- |
| Native Python GPU tests | 9 modules, 63 tests | 63 passed, none skipped |
| Native fixtures | 3 files, 14 tests | 14 passed |
| Structural browser stages | 5 stages | 5 passed (see the note on the reactive stages) |

## Native Python GPU tests

Each module ran as its own `gpu` supervisor job with `STATE_SPACE_REQUIRE_GPU=1`, so a missing adapter would have been an error, not a skip.

| Module | Tests | Job seconds |
| --- | ---: | ---: |
| `tests.test_gpu_contracts` | 3 | 8.5 |
| `tests.test_enthalpy_gpu` | 8 | 8.5 |
| `tests.test_gpu_reuse` | 3 | 9.7 |
| `tests.test_fidelity` | 8 | 9.3 |
| `tests.test_structure_gpu` | 4 | 4.1 |
| `tests.test_structure_integration` | 9 | 9.8 |
| `tests.test_pressure` | 7 | 7.8 |
| `tests.test_sdk` | 12 | 5.9 |
| `tests.test_rendering` | 9 | 25.3 |

These are the tests hosted CI excludes from its CPU job.

## Native fixtures

Run with `node scripts/verify_checks.mjs --suite native --file <fixture>`.

| Fixture | Tests | Job seconds | Covers |
| --- | ---: | ---: | --- |
| `engine/conformance.test.ts` | 4 | 22.7 | Whole packed state after every pass against the CPU reference, across shapes and salts; public stepping and restore |
| `engine/structure.test.ts` | 6 | 5.9 | Every state coordinate, support diagnostic and component; exact reactions, fracture and softening; exact continuation from serialized state |
| `engine/sdk.test.ts` | 4 | 6.2 | Custom registries, edits and restore through the native public API, including every custom-scene pass delta and restart |

## Structural browser stages

Run with `python -m scripts.verify_volume_m5_browser --probe <stage>` against headless Chrome 158.0.8127.38. The adapter was the hardware NVIDIA adapter in every stage (`isFallbackAdapter: false`).

| Stage | Scope | Job seconds | Result |
| --- | --- | ---: | --- |
| `compile` | Compiles 15 structural entry points at 8³, including `editBatch`; no physics dispatch | 8.3 | Passed |
| `tiny` | 8³ dense GPU against CPU, 16 ticks per scenario with scripted edits, restart at tick 3 | 9.4 | Passed |
| `active-tiny` | The same in active mode | 9.1 | Passed |
| `m6-tiny` | 14 `ca-3d-m6` fixtures at 8³ and 16³, dense; GPU equal to the CPU oracle after every tick, zero energy drift | 14.1 | Passed |
| `m6-active-tiny` | The same in active mode | 15.2 | Passed |

**The reactive stages needed a verifier fix.** Their first runs were recorded as failed although the probe itself reported `passed: true` for all 14 fixtures. `verify_volume_m5_browser.py` looked for one top-level adapter record, and these probes report one per fixture. Both failed receipts are retained. The stages were rerun with the fix from pull request #134 applied on top of `d4dfcc4`; those are the passing runs in the table.

## What this does and does not establish

- **2D kernels.** `phase_2a_winner.wgsl` and `phase_2c_winner.wgsl` changed on 2026-10-31. Before this run the newest native evidence for the 2D engine predated that change. The conformance fixture now matches the CPU reference after every pass on the current kernel text, on this adapter.
- **Structural energy floor (#133).** The edited `editBatch` kernel compiles. The reactive fixtures apply energy edits to fuel cells through it and stay equal to the CPU oracle. No stage sends an edit below the floor to the GPU, so the rejection path (code 6) has still never fired on a GPU.
  Update, 2026-12-02: the reactive probes now send three such edits (#142). On the same host, dense and active, the GPU refused each with code 6 and stayed equal to the CPU (receipts `fb6197c8`, `28f246e2`).
- **Not covered.** The `compile` stage builds the non-reactive shader variant only, and only 15 of the 24 production entry points. Worlds larger than 16³, frame pacing, the gameplay and tactical GPU paths, the cavern clients and the legacy demos were not run. Neither were `test_cascade.py` and `test_invariants.py`, which only the release gate runs, or the Windows-only supervisor tests.
- **One host.** Windows 11 with one RTX 4090. Nothing here extends to another adapter, driver or operating system.

## Environment and receipts

- Clean checkout at the revision above, installed with `uv sync --locked` and `npm ci`: Python 3.13.2, wgpu 0.31.0, NumPy 2.4.4, Node 22.22.3.
- Every run went through `scripts/verification_guard.py` as a `gpu` job: Windows job containment, the independent watchdog, and its CPU and memory limits. Jobs ran one at a time, and no hold was active on the host.
- Receipt ids, in run order: `f75c1d50`, `5843622b`, `5a17d1c4`, `307a1843`, `bd087ffe`, `1432bfaf`, `f264fbe5`, `3d9c5699`, `e8a6b188` (Python); `f8776905`, `4ed01fee`, `fe302326` (fixtures); `29541189`, `ec696802`, `8dda2448` (compile and tiny stages); `6bcb3a7d`, `ec17d17a` (reactive stages, recorded as failed); `026adaad`, `a9ef37f8` (reactive stages, rerun).
- The receipts and stage reports are in that checkout's ignored `dist/verification/` and are not in the repository. A reader cannot re-derive this table from tracked files; rerun the commands above on a GPU host to check it.
