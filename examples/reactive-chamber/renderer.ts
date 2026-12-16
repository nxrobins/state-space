/** Bounded reactive box renderer. One submit/completion per frame; caller owns the device. */
import { createInstancedRenderer } from '../shared/instanced-renderer.js';
import { TACTICAL_CAMERA_WGSL_3D } from 'state-space-engine/experimental/3d/tactical-renderer';
import { sceneData } from './presentation.js';
const SHADER =
  TACTICAL_CAMERA_WGSL_3D +
  `
struct Box { minimum:vec4f, size:vec4f, color:vec4f }
@group(1) @binding(0) var<storage,read> boxes:array<Box>;
struct Out { @builtin(position) position:vec4f, @location(0) color:vec4f, @location(1) uv:vec2f }
@vertex fn vertex(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->Out {
 let f=vertex/6u;let uvs=array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(1,1),vec2f(0,0),vec2f(1,1),vec2f(0,1));let uv=uvs[vertex%6u];
 var local=vec3f(0);switch f {
 case 0u:{local=vec3f(0,uv.y,uv.x);}case 1u:{local=vec3f(1,uv.y,1-uv.x);}
 case 2u:{local=vec3f(uv.x,0,1-uv.y);}case 3u:{local=vec3f(uv.x,1,uv.y);}
 case 4u:{local=vec3f(1-uv.x,uv.y,0);}default:{local=vec3f(uv.x,uv.y,1);}}
 let shades=array<f32,6>(.68,.82,1.,.55,.72,.88);let box=boxes[instance];var out:Out;
 out.position=projectWorld(box.minimum.xyz+local*box.size.xyz);out.color=vec4f(box.color.rgb*shades[f],1.);out.uv=uv;return out;
}
@fragment fn solid(v:Out)->@location(0) vec4f {return v.color;}
@fragment fn outline(v:Out)->@location(0) vec4f {if(all(v.uv>vec2f(.025))&&all(v.uv<vec2f(.975))){discard;}return vec4f(1.,.78,.3,1.);}
`;
export function createChamberRenderer(device: GPUDevice, format: GPUTextureFormat) {
  return createInstancedRenderer(device, format, {
    shader: SHADER,
    fragment: 'solid',
    clear: [0.035, 0.055, 0.08, 1],
    maxInstances: 4097,
    stride: 48,
    history: 256,
    invalidTarget: 'Invalid chamber render targets.',
    data: sceneData,
    instances: (data) => data.boxes,
    cacheKey: (scene) => scene,
    overlay: {
      fragment: 'outline',
      selected: (scene) => !!scene.selected,
      instances: (data) => data.selection,
    },
    grid: [8, 8, 8, 0xffffffff],
    drawEmpty: true,
    invalidSize: (c) => c.width < 1 || c.height < 1 || c.width > 1600 || c.height > 900,
    metrics: (stats) => ({
      get timings() {
        return [...stats.times];
      },
      get worstFrameMs() {
        return stats.worst;
      },
      get frameCount() {
        return stats.frames;
      },
      get state() {
        return stats.state;
      },
    }),
  });
}
export type ChamberRenderer = Awaited<ReturnType<typeof createChamberRenderer>>;
