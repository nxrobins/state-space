// Hosted, supervised, zero-horizon public consumer. All three builds use the same input.
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createStateSpaceStructuralWorld3D, MAT } from 'state-space-engine/experimental/3d/structural-world';
import { createTacticalSession3D } from 'state-space-engine/experimental/3d/tactical-session';

const cube = () => createStateSpaceStructuralWorld3D({width:4,height:4,depth:4,chunkSize:4});
const world=cube();
world.setCell(1,1,1,MAT.STONE,160);
const s=createTacticalSession3D({
  worldId:'probe',gameRulesVersion:'v1',game:{ap:2},terrain:world.snapshot(),
  reservoirs:[{id:'flask',terrain:cube().snapshot()}],
});
const saved=s.snapshot();
const hash=createHash('sha256');
const durations=[];
for(let i=0;i<320;i++) {
  const start=performance.now();
  const sibling=s.branch({horizonTicks:0});
  const b=s.branch({horizonTicks:0});
  b.setGame({ap:i});
  const view=b.queries({domain:'flask'});
  const inspected=b.inspect();
  const result=s.commit(b);
  const motion=result.motion();
  const restored=s.restore(saved);
  const elapsed=performance.now()-start;
  if(i>=64) durations.push(elapsed);
  assert.equal(result.snapshot.game.ap,i);
  assert.equal(restored.game.ap,2);
  assert.equal(restored.revision,2*(i+1));
  assert.equal(sibling.status,'stale');
  assert.equal(view.stamp.domain,'flask');
  hash.update(JSON.stringify([inspected,view.stamp,result.snapshot,result.receipt,motion,restored]));
}
writeFileSync('public-sessions.json',JSON.stringify({sha256:hash.digest('hex'),durations}));
