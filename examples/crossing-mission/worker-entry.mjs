/** The page's Worker: the mission, its physics and every forecast live here. The page thread
 * holds no world; it sees boundary saves, forecast frames and verdicts. */
import * as api from 'state-space-engine/experimental/3d/multiphysics';
import { ticks } from '../../scripts/moving_crossing_scene.mjs';
import { createMissionHost, missionResponder } from './host.mjs';
import { briefing, createCrossingMission, crossingMissionScene } from './mission.mjs';
import { LIKELY_FIRST } from './orders.mjs';

const post = (message) => self.postMessage(message);
const ready = (async () => {
  const profiles = await api.createMultiphysicsProfiles3D();
  const host = createMissionHost({
    createMission: (save) => createCrossingMission(api, profiles, save),
    briefing,
    ranking: LIKELY_FIRST,
    turnTicks: ticks,
    // The joint as a new mission has it; the page calls a stronger one reinforced.
    opening: {
      joint:
        crossingMissionScene(api, profiles).bonds.find((b) => b.a === 'abutment' && b.b === 'deck')
          ?.strength ?? null,
    },
    fluid: (parcel) => !['solid', 'granular'].includes(profiles.byName[parcel.material]?.phase),
    post,
    // One macrotask between slices of work, so a new choice or a cancel is read promptly.
    schedule: api.createMultiphysicsTaskQueue3D().schedule,
  });
  return missionResponder(host, post);
})();
// Assigned before the profiles resolve: a request posted meanwhile is answered in order.
self.onmessage = ({ data }) => {
  ready.then(
    (respond) => respond(data),
    (error) =>
      post({
        sequence: data?.sequence,
        error: error instanceof Error ? error.message : String(error),
      }),
  );
};
