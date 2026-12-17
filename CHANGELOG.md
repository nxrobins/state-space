# Changelog

All notable changes to State Space. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Entries name the
pull request that landed them and describe what changed, not what was
measured. Qualification and performance claims live in
[validation status](docs/VALIDATION_STATUS.md) and the
[checkpoint reports](docs/checkpoints/README.md), not here.

No Git tag marks a release yet. Each section covers the period during which
`pyproject.toml` and `package.json` carried that version string, with the
date of the last change in the section.

## 0.4.0 - unreleased (version string since 2026-10-11, entries to 2026-12-17)

### Added

- Reuse box corners and their velocities within each impact sweep. Check the
  per-sweep lifetime and evaluation counts against the frozen forecasts (#205).

- Reuse each box corner velocity within a single contact advance and verify
  evaluation counts alongside the exact forecast comparisons. Use the same
  verified control build for CPU and visible Windows comparisons (#203).

- Compare rigid collision decisions against the original solver at three work
  schedules and check that three injected faults are detected (#202).

- Measure 20 supervised attempts at each of 53 fresh forecasts, including
  independent checkpoint restores and first orders after loading mission saves (#201).

- Verify four-tick forecasts for 24 continuous decisions, 24 independent checkpoint
  restores and five mission orders against frozen crossing histories (#199).

- Score fresh four-tick forecasts against a strict 100 ms limit at each crossing
  decision, with separate development and acceptance series (#198).

- Run one supervised visible four-tick crossing on Windows against a pinned
  hosted bundle. Report each completed decision to the supervisor and check
  hardware, camera, replay and cleanup (#200).

- Add a browser page for the two-turn crossing mission and publish it on the demo site. An order's
  forecast runs in a Worker and is shown before the commit, with progress, cancel, background
  forecasts of the likely orders, and save export and reload. A CPU check plays the four checkpoint
  order sequences through the built page and Worker (#155).

- Check in the `ca-3d-m6` browser probes that the GPU edit kernel refuses an energy edit
  below a fuel's chemical energy, as the CPU does, and leaves state unchanged (#142).

- Record a Windows native GPU regression run on an RTX 4090: 63 Python GPU tests, the three native fixtures and five structural browser stages (#140).

- Profile late four-tick battlefield forecasts and reuse unchanged rigid contact geometry within each step (#132).

- Add a one-worker, two-choice crossing preview with stale-selection rejection and separate prepared and fresh latency receipts (#131).

- Pin density-kernel cube rounding to the Linux x64 reference and check exact v1 and v2 replay across runtimes (#130).

- Add a paired battlefield camera and crossing-preview benchmark with a hosted CPU replay packet (#129).

- Add a two-turn squad crossing mission with preview, commit, win and loss conditions and hosted save/replay checks (#128).

- Add a multi-turn crossing with an engineer approach, a premature crossing control and hosted replay across the turn save (#127).

- Add a two-unit crossing order with an in-reach deck reinforcement, a wait control, and hosted exact replay (#126).

- Add a v2 center impulse edit and a hosted commanded crossing with transactional preview and replay (#125).

- Verify moving units crossing a breakable deck on hosted CPU (#124).

- Exercise a loaded crossing on the v2 CPU world and retain the support, fracture, water motion, and replay histories (#123).

- Profile complete v2 water ticks on hosted CPU with exact replay checks (#122).
- Capture v2 cup, tank, and resting-water pressure systems for paired dense and matrix-free CPU replay (#121).
- Version the experimental liquid heat rule and restore original v1 replay behavior.
  The builder and SDK also support explicit import of the heat-paying release's v1 saves (#120).

- Deterministic pressure, quantized velocity and dam/steam failure, with
  schema 4 and rules `ca-v4` (#14); refreshed physics demos (#16).
- Native material shading, lighting, water, haze and heat distortion (#10).
- Spillway, a 2D reference game with exact replay, full input recording and
  a full-frame benchmark (#17).
- Experimental 3D line: M1 volume lab and M2 WebGPU terrain with the
  first-person crossing (#18), M3 chunked worlds and the seeded cavern (#19),
  M4 active worlds with resident GPU gameplay (#20), M5 structural terrain
  and the structural cavern (#22), naturalistic cavern materials and
  atmospherics (#21).
- Tactical and reactive SDK families, lighting caches and guarded
  verification (#24); the reactive chamber with real Worker previews and
  exact replay (#29); three measured 16-cubed reactive sandbox scenarios
  (#34); the opt-in thermal material pack with three reactive scenes (#35).
- macOS qualification stages, portable CI and installed SDK checks (#25);
  bulk evidence archives with verified restoration (#26).
- Experimental `ca-3d-m6` structural worlds: a validated reactive catalog
  (builtins, custom definitions or the thermal pack) binds its cold table into
  the M5 CPU, dense GPU and active GPU backends and adds the six-neighbor
  combustion pass with consumed supports; `ca-3d-m5` is unchanged (#83).
- Catalog-driven terrain rendering and two reactive structural cavern chambers:
  a 256-entry palette from the world's law with gas cutouts and catalog-derived
  flame/melt glow, `inspectMaterials()` on structural worlds, and the
  `burning-bridge` and `thermal-valve` scenes (with a ceramic toggle) behind a
  `catalog` parameter, with pinned tick windows in the pilots and replays;
  supervised macOS qualification stages `m6-gameplay-*` and `m6-replay-*` for
  those chambers at 32³ and 64³, and `m6-tiny-dense` / `m6-tiny-active` for the
  8³/16³ parity probes from the structural probe bundle (#83).
- Private multiphysics gate closure: named tipping, hydrostatic column, viscous
  decay, moving paddle and displaced-liquid cases with a published per-gate
  budget table; a module Worker entry and page probe bundled by
  `npm run build:multiphysics-probe`; and headless `multiphysics-worker-<scene>`
  macOS stages for the five demonstrations and a 26-sample timed cup (#90).
- The multiphysics runtime is public: the world, edit receipts, previews, tick
  jobs, demonstrations and the module Worker are exported from
  `experimental/3d/multiphysics`, with `serveMultiphysicsWorker3D` and
  `startMultiphysicsWorker3D`. The interactive multiphysics builder
  (`npm run build:multiphysics-builder`) has an oriented renderer, edits with
  receipts, compare, cancel, save and load, and visible
  `multiphysics-builder-<scene>-visible` macOS stages (#91).
- A hosted demo site on GitHub Pages, built from `main`: a landing page and the
  engine lab, showcase, Spillway, the five 3D world clients, the reactive
  sandbox and the multiphysics builder. `npm run build:site` copies only the
  files those pages reference into `dist/site/` and fails on a missing
  reference or one outside the published trees; the held tactical slab is not
  published (#98).
- `AGENTS.md`, instructions for coding agents: check for an incident hold
  before running anything, how to verify a change, the exactness rules, the
  files whose bytes matter, evidence and claim rules, pull-request conventions
  and scope. `CLAUDE.md` imports it (#100).
- A collision reference harness with a CPU-scoped containment launcher and its
  write-ups, and exact-behaviour changes to the rigid kernel: owned parcels are
  reused, clearly separated cuboid pairs are rejected early and per-solve contact
  terms are cached (#104).
- 36 frozen liquid and contact cases with a per-tick digest, a command that checks
  them, and a supervised CPU profile for those ticks (#111).
- An opt-in `experimental/3d/multiphysics` entry with conservation, cuboid collision
  and DC circuit references, over a private coupled-physics foundation (#69).
- `setStyle()` and `inspectStyle()` on the shared chunked renderer, with an opt-in
  geological terrain profile (#73).
- A manually dispatched GPU verification workflow; native GPU tests skip on a host
  without an adapter (#37).
- Dependabot for npm, uv and GitHub Actions (#38).

### Changed

- Reuse rigid contact geometry within a step when the ordered pair, both
  owned poses and the contact tolerance are unchanged (#197).
- Share tactical and reactive change scans and freeze tactical report and
  motion identities in one place (#196).
- Share tactical preview identities and session publication, and check retained
  terrain and reservoir queries after commit (#195).
- Share geometry query dispatch and outgoing message construction across
  the reactive and tactical workers (#194).
- Share frame comparisons and restart points across the crossing mission,
  multi-turn and two-unit replay checks (#193).
- Share tactical branch setup, paused driver steps and rollback checks in
  gameplay and session tests (#187).
- Share geometry batches, malformed input checks and reactive preview setup in
  worker contract tests (#186).

- Group Relic Line progression by axis and share tower tuning and the
  display of earned bonuses (#184).
- Share rollback assertions, reentry attempts and ordered cell selections in
  reactive transaction tests (#183).
- Share tactical worker test setup and helpers for delayed, dropped and
  deliberately malformed replies (#182).
- Share opposed particle pairs, wall contacts and invalid inputs across the
  fluid reference tests (#181).
- Share branch setup, rollback checks and actor inputs across reactive session,
  geometry, movement and transport tests (#180).
- Share seeded run setup, card, enemy, wave and choice fixtures across Relic Line
  simulation tests and reuse the profile tests' in-memory store (#179).

- Share setup and continuation checks in the reactive and tactical SDK clients.
  Run both clients in CI and check reactive continuation from the tarball (#178).

- Share Relic Line rewards, hero recruitment, enemy modifiers, path geometry
  and catalog identifiers. Skip field creation while the menu is idle (#177).

- Share session inputs, small structural worlds and main-world command
  fixtures across tactical and reactive tests (#176).

- Share chunked world setup, save types and GPU adapters while retaining
  separate CPU classes, size limits and save versions (#175).

- Share multiphysics test scenes, thermal cases, finite battery inputs and
  worker setup across the world and reference suites (#174).

- Share test grid sizes, material profiles, seeded inputs and bonded stone
  rows across the reactive suites while retaining their independent physics checks (#173).

- Share progress, cancellation and result publication across seven reactive
  jobs while keeping their work budgets and simulation steps specific to each job (#172).

- Share the browser replay and reporting code for Volume Lab, Crossing and
  Cavern while keeping each demo's reference format and acceptance checks (#171).

- Share Element Fighter special move definitions, neutral action defaults and
  test fighter setup while retaining distinct command directions (#170).

- Share terrain transaction setup, fixed-point body inputs and translation
  scenes across tests while keeping each game's policy explicit (#169).

- Share controller lifetimes and browser mocks in the tactical slab tests,
  recording final state, driver counts and UI messages for comparison (#168).

- Re-export complete modules in the experimental tactical, reactive and
  multiphysics SDKs and check their public types and runtime names (#167).

- Share client setup, geometry inputs and malformed history checks across
  tactical worker tests while retaining per-case message traces (#166).

- Share canvas ownership and WebGPU frame submission across the reactive
  chamber and multiphysics builder while keeping their scene rules separate (#165).

- Share inert tactical drivers and synthetic support, motion and path inputs
  across the gameplay, worker and slab tests (#164).

- Define Relic Line cards, sprite keys and progression tiers through shared
  typed catalogs while retaining the original draw order (#163).

- Share material setup, world construction and bounded preview helpers in
  reactive tests. Keep the per-scene inputs and expectations in each suite (#162).

- Share supervised report setup and history recording across six crossing
  checks, keeping the scene rules and comparison criteria in each driver (#161).

- Share preview boundary checks for reactive movement reports and the actor carry
  calculation for terrain translations and reactive commands. Reuse the same
  reentry guard for reactive world, domain and session changes (#160).

- Share record, dense array, body and carry checks across experimental 3D readers. Validate
  motion and path reports against the same tactical tick and domain order while
  keeping each report's entry budget and wire format (#159).

- Share startup and shutdown handling between tactical and reactive Worker clients.
  Validate tactical replies with their requests and share the list of read-only operations
  between the client and host. Run the motion and path report contracts with shared
  asynchronous test fixtures (#158).

- Share the collision diagnostic runners and reports across fixed recipes. Use the same
  chunk ordering, region reads and edit validation for finite and active worlds. Share
  browser Worker event handling and the tactical capture test setup (#157).

- `python -m engine.verify` runs the release gate as four supervised stages (`cpu`, `native`,
  `clients`, `evaluation`), one supervisor job each, and is started outside a verification
  job. Before each later stage it waits, five minutes at most, until the host passes the
  supervisor's preflight check. `--only` runs chosen stages as a preflight that is never a
  release result. The gate report, the SDK report and the evaluation output default to the
  ignored `dist/verification/`, and the gate refuses to overwrite a report. `test_cascade.py`
  and `test_invariants.py` run in the Python suite instead of as gate commands (#154).

- Allow the supervised unit suite 240 seconds instead of 120, in `npm test` and in CI. Under
  the supervisor's Windows CPU cap the suite finished within seconds of the old limit. The
  smoke, native and legacy demo limits are unchanged (#153).

- Check in the CPU suite that the TypeScript and compiled structural planners equal the
  Python planner on every corpus scene and step, not only that broken planners differ (#141).

- The README opens with an "At a glance" table of measured results, each
  linked to its report, and the demo site's landing page lists four of them.
  No result or claim is new (#101).
- Vite 8 builds the SDK. `esbuild`, which the chamber, slab, multiphysics
  builder and fluid-study scripts import directly and Vite 6 used to bring in,
  is now an explicit development dependency at 0.28.2, the newest release Vite
  8 accepts. The completed coupled-solver study's comparison scripts refuse to
  run on this compiler, because their frozen baseline was built with 0.25.12
  (#75).
- GPU tick and global-support optimization for the public 256x256 backends
  (#8); browser frame pacing and pooled tick buffers (#13); one validation
  per tick with a dedicated solver marker (#11).
- Structural worklist reuse (#27); 128-cubed cut-scene profiling and
  structural optimizations (#28); bounded M5 solver fallback budgets (#23).
- Ownership, shared validation and SDK tooling refinements (#30, #32);
  SDK guide, evidence archive and experimental module organization (#33).
- README rewritten around engine setup and measured performance (#9).
- Reactive CPU tick: one validation per tick, uncopied hand-offs between
  evolution, reaction and structure stages, copy-on-write passes and an
  explicit structure stepper, with bit-identical results (#62).
- Prettier formats every hand-written engine, example, script and test
  source, with generated, vendored, archived and frozen files excluded, and
  CI checks the whole tree (#63).
- The rock textures ship once as `experimental/3d/rock-textures`, shared by
  the four GPU world bundles instead of copied into each (#64).
- The experimental root is split into `volume/`, `structural/` and
  `gameplay/` folders; SDK entry barrels, the frozen material-law sources
  and the primitives they import stay at the root (#65, #66).
- Audit housekeeping: two documentation links to unpublished evidence are
  corrected, the lab, SDK and shared example folders have READMEs, the README
  and game README use `sh` fences with repository-relative commands, the stale
  Windows developer files are removed, and the recorded evolution phase winners
  move from the root into `archive/` (#67).
- Second reactive CPU pass: per-registry thermal tables for the block check
  and the reaction passes, a batched structure stepper, one movement working
  copy per tick with row skipping, combustion elected from one scan, and an
  owned world that adopts a committed tick's state instead of copying it,
  with bit-identical results for plain data in an unmodified JavaScript
  realm. A realm whose built-ins caller code replaced or hooked carries no
  guarantee. For it, world ticks now fail when their check sees a listed
  array, map, set or typed-array built-in replaced after the SDK loaded,
  a world's snapshots and tick commits and the results and motion reports
  of world tick jobs copy without assigning through prototype setters, and
  a world tick job cannot be advanced or cancelled from inside its own
  `advance()`; the reactive materials guide gives the scope and limits of
  each. A standalone structure job driven one work unit per `advance()`
  call is slower than before (#68).
- Hosted CI runs the complete Python test suite and `python -m engine.lint`
  under the CPU supervisor, and a second job installs, tests and builds the
  `game/` and `tower-defense-rogue/` prototypes. The CPU-only cases of the
  native Vitest fixtures move to `engine/sdk.cpu.test.ts`,
  `engine/structure.cpu.test.ts` and `engine/conformance.cpu.test.ts`, which
  `npm test` selects; the structure negative controls plan their corpus with
  the bulk Python planner (`tests.structure_cpu_cases`) instead of the native
  transport. `tests/test_enthalpy*.py` import `tests.enthalpy_cases`, so
  `python -m unittest tests.test_enthalpy` resolves (#92).
- Cinematic is the default naturalistic terrain style. Classic and Geological remain
  selectable, and an omitted profile or `setStyle({})` selects Cinematic (#103).
- The rigid contact solve has its own sweep limit, and the liquid's inelastic
  constraint loss is paid as heat instead of being booked as numerical error. This
  changes the physical model; the frozen cases were re-recorded with it (#111).
- Five exact-behaviour changes reduce the work of a liquid and contact tick; the
  frozen cases are unchanged (#112).
- A `multiphysics-world-2` liquid solve no longer accepts an iterate reached by a
  direct step that a row cut short; it solves the remaining rows first, so a body
  resting on liquid no longer drifts off its support. This changes the physical
  model; the frozen cases were re-recorded with it, and `multiphysics-world-1`
  worlds are unchanged (#156).
- Coupled fluid projection caches frozen constraint geometry and skips zero-rate
  viscosity work (#70).
- TypeScript 7 runs type checks and SDK declarations; compiler-API consumers use the
  pinned TypeScript 6 compatibility package (#50).
- Development and CI use CPython 3.13 (#40), and CI runs the configured Ruff rules
  (#39).
- Dependency updates: ruff 0.17.6 (#108), setup-uv 10.4.0 (#113), anthropic 2.11.0
  (#114), and Vite, Vitest and Prettier development bumps for the SDK and both games
  (#115, #116, #117).

### Fixed

- Move running verification report flushes off the monitor thread, reject late
  writes and trace owned browser shutdown from launch through profile cleanup (#204).

- Bind Cavern replay and edit checks to the shared chunk operations introduced
  in #175. Reject missing or stale CPU inputs before browser startup (#185).

- Let the release gate run to its end. Its step deadlines added up to more than the
  supervisor's 1,800-second limit for the one job it ran in; each stage now fits a job of
  its own. A step's deadline ends its whole process tree, where a Windows `npm.cmd` step
  kept the gate waiting after its timeout, and the heartbeat stops once a step is past its
  deadline. The report is replaced whole on every save and records `python`, `npm` or
  `node` and placeholders instead of host paths (#154).
- A required GPU must be a hardware adapter: with `STATE_SPACE_REQUIRE_GPU=1` a software
  adapter fails the test instead of counting as a GPU, and the gate report records the
  adapter's identity (#154).
- Let the GPU workflow's Python step pass on a runner configured as documented: tests that
  mock subprocess no longer inherit the runner's host-state directory, collision evidence
  tests skip in a checkout without that evidence, and the step allows quiet tests (#143).
- Let the Windows structural browser verifier record a pass for the `ca-3d-m6`
  probes, which report their GPU adapter per fixture (#134).
- Refuse energy edits that would take a fuel cell below its chemical energy in
  `ca-3d-m6` structural worlds, on the CPU and in the GPU edit kernel (#133).
- Reject catalogs whose smoke is not inert: fire that goes out becomes smoke
  whether or not a fuel names it as a product (#133).
- Acknowledge a multiphysics Worker cancel that crosses its preview's failure
  instead of closing the Worker (#133).
- Build the multiphysics builder's lists and ledger from DOM nodes, so parcel ids
  from a loaded save cannot reach the page as markup, and lint example pages for
  HTML string sinks (#133).
- Honor an incident hold from any worktree of the repository in the supervisor and both
  hold checks, and on Windows accept `STATE_SPACE_VERIFICATION_JOB` only from a process
  inside the job it names (#144).

- Run all 36 frozen liquid/contact cases in CI on the recorded Node/V8 runtime
  and retain complete comparison records (#119).
- Update optional evolution dependencies to AnyIO 4.14.2 and OpenTelemetry API
  1.45.2, with an offline client compatibility check (#119).
- Bound multiphysics Worker startup and release resources after failed handshakes
  or invalid options (#119).
- Resume Element Fighter from the accepted replay prefix so subsequent saves
  retain progress (#119).
- Keep both game clients playable through denied or full browser storage and
  show when saves are unavailable (#119).
- Start the web full-frame benchmark from a button instead of on page load; the
  measurement harness opens it with `?autostart` (#145).

- Preserve self-hosted verification incident state and receipts outside fresh
  workflow checkouts, inspect linked checkout holds, and exclude GPU tests before
  CPU adapter discovery (#118).

- The hosted demo site serves a released hold status of its own at
  `dist/verification/safety-hold.json`. The reactive sandbox and the
  multiphysics builder request that file at startup and stop unless the answer
  is a 404 or a released hold, and GitHub Pages sometimes answers a missing
  file with 503. A checkout's own `dist/verification` is still never
  published (#99).
- The incident hold now stops the unsupervised benchmark and direct
  verification entry points (`scripts.benchmark_gpu`, `benchmark_frames`,
  `benchmark_browser`, `benchmark_spillway`, `verify_browser`,
  `verify_volume_browser`, and `npm run verify:3d`, `benchmark:cpu`,
  `benchmark:3d`) before they parse arguments or start work. M4 staged
  recovery refuses a hard hold before writing anything and records its
  permit atomically, as M5 recovery does. `python -m engine.verify` prints a
  heartbeat while a captured step runs, so its supervisor no longer stops it
  after 40 silent seconds, and it saves the report after every step, marked
  incomplete until the gate finishes (#97).
- Multiphysics: a solid counts toward a liquid row's resolved support only while
  touching it, so an approaching plate no longer switches on the zero-divergence
  constraint at a distance; parcel reads, inventories and the active-set factor
  avoid redundant copies and refactoring with bit-identical results (#90).
- `ca-3d-m6` CPU combustion rotates by the same 32-bit tick word as the GPU
  backends, so they no longer diverge from tick 2^32; the tiny probe's dormant
  check can now fail; retained Mac receipts use repo-relative paths (#84).
- The verification guard keeps a complete receipt when the POSIX watchdog fires
  on the supervisor's deadline (#84).
- Python-backed Vitest fixtures and the Node verification guard resolve one
  interpreter (`PYTHON`, `STATE_SPACE_PYTHON`, the checkout's venv, `python3`,
  `python`) instead of a bare `python`, so `npm test` passes on hosts whose
  default interpreter lacks numpy (#83).
- The native structure tests' negative controls match the formatted source
  again, and the CPU suite checks their anchors (#71).
- Default water stays liquid at the reference temperature (#15).
- Historical source-hash collectors retain nested modules (#33).
- Frame-clock wording in the heat performance report (#12).
- Windows tooling: link fixtures use directory junctions, and volume evidence reports
  use repository paths (#110).
- Supervised vitest runs stream progress, so the supervisor's stall limit no longer
  stops a healthy run (#36).
- Slab wind reaches only the parcel it pushes (#61).
- Allow the battlefield benchmark's capture 240 seconds of silence instead of 100, which
  stopped healthy runs on slower hosted runners (#147).
- The verification journal's tests no longer fail when a real file create or flush is
  slow: a journal a test appends to is built with the journal's own three-second
  deadline, and the half-second deadline applies only where the flush is patched or the
  record is refused before it is written. A new test covers the startup deadline with a
  patched flush (#152).

## 0.3.0 - 2026-09-09 (version string 2026-09-07 to 2026-10-11)

### Added

- The v3 engine SDK with coupled structural physics (cohesion, support,
  breakage, coherent fragments), rules `ca-v3`, and the reference lab (#7).
- The C1 to C7 checkpoint series: authoritative contracts, backend
  conformance, exact energy accounting, embedding and extension, trustworthy
  evolution and performance, richer interacting physics, and the engine
  reference release. See `ENGINE_ROADMAP.md`.
- MIT license and open-source preparation (2026-09-09, no pull request).

## 0.1.0 - 2026-05-18 (version string 2026-05-06 to 2026-09-07)

### Added

- Stabilized engine baseline and the engine invariant harness, following the
  April 2026 evolutionary kernel search recorded in `EVOLUTION_CHRONICLE.md`
  (2026-05-06, no pull request).
- Conservative movement v2 (#2).
- Deterministic invariant fuzz coverage (#5, #6).
- Element Fighter prototype (#1, #4) and its engine snapshot combat bridge (#3).
