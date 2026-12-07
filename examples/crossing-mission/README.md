# Crossing mission

Get the heavy unit safely onto the far bank within two committed turns. Both units start on the near bank, with the engineer outside reinforcement range. A turn is 250 physics ticks. A heavy unit supported on the far bank with speed below 0.0001 model units per second wins at the end of a turn. At that boundary, a heavy unit short of the objective loses if the deck has fractured. An intact deck and a missed objective at the end of turn two give a deadline loss.

| Squad order | Engineer | Heavy unit |
| --- | --- | --- |
| `move-engineer` | Move into reach of the joint and brake | Wait |
| `advance-together` | Move into reach and brake | Cross |
| `reinforce-and-cross` | Reinforce the intact joint from within reach | Cross |
| `cross` | Wait | Cross |
| `hold` | Wait | Wait |

### Play in the browser

The page puts the mission behind a forecast-then-commit loop. Build it with `npm run build:sdk` and `npm run build:crossing-mission`, serve the checkout with `npm run lab` and open `http://127.0.0.1:8765/dist/crossing-mission/`. The hosted demo site carries the same build.

Choose an order to see its forecast before anything is committed: the predicted verdict, the turn's physical events and the motion, which plays in the view and can be scrubbed. **Commit** publishes that forecast as the turn, and the page says whether the mission is won, lost or still open. **Export save** downloads the boundary save as JSON and **Load save** resumes one. The Node client reads and writes the same file. A rejected save leaves the mission on the page as it was.

The mission and its physics run in a module Worker through `mission.mjs` and the public multiphysics entry. The page thread holds no world. A 250-tick forecast takes seconds of CPU, so the Worker advances it in slices of about 8 ms, reports each completed tick and reads a new choice or a cancel between slices. A cancelled forecast keeps its completed ticks and resumes when the order is chosen again. While the player decides, the Worker forecasts the two likeliest legal orders in turn, so one of them may already be finished when it is chosen. The checkbox under the orders turns this off, and a background forecast it stops part-way keeps its ticks as well. The view is the multiphysics builder's WebGPU renderer. Without WebGPU the page says so and the mission plays as text. The page reads the runtime hold before it starts its Worker and starts nothing while one is in force.

`npm run verify:crossing-mission-page` checks the page on the CPU without a browser. It builds the page, loads the built `app.js` against a stand-in document and the built `worker.js` in a worker thread, and plays the four order sequences of the checkpoint through the page's controls. Each must reach the frozen verdict and final save. The check does not open the WebGPU view. The **Crossing mission** workflow runs it on pull requests that touch the page.

### Play on hosted CPU

The **Crossing mission** GitHub Actions workflow accepts a first and second order through **Run workflow** once the workflow is on the default branch. The default sequence is `move-engineer`, then `reinforce-and-cross`. The public SDK runner previews and commits each chosen order, stops if the mission ends, and reports the result in the job summary. An out-of-range reinforcement is an illegal order and spends no turn. All simulation runs under the CPU supervisor on hosted Ubuntu. [Workflow](../../.github/workflows/crossing-mission.yml)

### Preview and choose

A Node client can inspect two alternatives before committing either. The injected `api` is the public `state-space-engine/experimental/3d/multiphysics` module, and `profiles` comes from `await api.createMultiphysicsProfiles3D()`. Run workloads on an eligible supervised host.

```js
import { createCrossingMission } from './mission.mjs';

const mission = createCrossingMission(api, profiles);
const approach = mission.prepare('move-engineer');
const rush = mission.prepare('advance-together');
for (const plan of [approach, rush]) {
  while (plan.status() === 'running') plan.advance(64);
}
const alternatives = [approach.result().mission, rush.result().mission];
const receipt = mission.commit(approach);
const resumed = createCrossingMission(api, profiles, JSON.parse(JSON.stringify(mission.save())));
```

A preview returns its predicted mission verdict and underlying turn events. Only a successful commit appends the order and spends a turn. Unselected previews become stale on commit. The versioned boundary save carries the full v2 world and committed order list. On restore, the controller checks that the order count agrees with the world tick and derives the objective from the restored physical state. Terminal saves retain their verdict and reject further orders. A first-turn collapse leaves one unused turn on the clock.

[Hosted acceptance and replay](../../docs/checkpoints/CROSSING_MISSION.md)
