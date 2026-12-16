import * as api from 'state-space-engine/experimental/3d/multiphysics';
import { createCrossingMission } from '../../examples/crossing-mission/mission.mjs';
import { choicePass } from './choice-client.mjs';
import { createChoiceSession } from './choices.mjs';
import { sliceTicks, viewOf } from './slice.mjs';

// One lifetime, one load, one order. No answer data or command during init.
export function restoreSession() {
  let phase = 'load',
    mission,
    plan,
    crossing,
    tick,
    frames,
    firstTickAt,
    ticks = 0;
  function beginningTick() {
    if (phase !== 'running' || ++ticks > sliceTicks) throw Error('Unrequested forecast tick');
    firstTickAt ??= performance.now();
  }
  return async function request({ kind, mode, state, command }) {
    if (kind !== phase || !['load', 'preview', 'finish'].includes(kind))
      throw Error('Unexpected restore request');
    phase = 'busy';
    if (kind === 'load') {
      if (command !== undefined) throw Error('Premature command');
      if (mode === 'mission') {
        mission = createCrossingMission(api, await api.createMultiphysicsProfiles3D(), state);
        if (mission.state().status !== 'active') throw Error('Mission is over');
        tick = mission.save().world.tick;
      } else if (mode === 'checkpoint') {
        crossing = choicePass(await createChoiceSession(undefined, beginningTick), false);
        ({ tick } = await crossing({ kind: 'init', snapshot: state }));
      } else throw Error('Unknown restore mode');
      phase = 'preview';
      return { tick, ticks };
    }
    if (kind === 'preview') {
      const receivedAt = performance.now();
      phase = 'running';
      let views;
      if (mission) {
        plan = mission.prepare(command);
        frames = [];
        while (frames.length < sliceTicks) {
          beginningTick();
          let frame;
          do {
            frame = plan.advance(256);
          } while (!frame);
          frames.push(frame);
        }
        views = frames.map(({ result }) => viewOf(result.snapshot));
      } else {
        const reply = await crossing({ kind: 'preview', tick, edits: command });
        if (reply.path !== 'fresh') throw Error('Prepared forecast');
        views = reply.views;
      }
      if (ticks !== sliceTicks || firstTickAt < receivedAt) throw Error('Invalid tick boundary');
      phase = 'finish';
      return {
        views,
        receivedAt,
        firstTickAt,
        ticks,
        path: 'fresh',
        workerMs: performance.now() - receivedAt,
      };
    }
    phase = 'done';
    if (mission) {
      if (plan.status() !== 'running' || !plan.cancel()) throw Error('Uncancelled partial turn');
      return { frames, live: mission.save(), cancelled: true };
    }
    const committed = await crossing({ kind: 'commit', tick });
    return { committed, ...(await crossing({ kind: 'audit', tick: tick + sliceTicks })) };
  };
}
