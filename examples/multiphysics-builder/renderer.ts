/** Oriented multiphysics renderer. One submit and completion per frame; caller owns the device. */
import { createInstancedRenderer } from '../shared/instanced-renderer.js';
import { TACTICAL_CAMERA_WGSL_3D } from 'state-space-engine/experimental/3d/tactical-renderer';
import { INSTANCE_FLOATS, MAX_INSTANCES, type BuilderScene } from './presentation.js';
const SHADER =
  TACTICAL_CAMERA_WGSL_3D +
  `
struct Instance { center:vec4f, rotation:vec4f, half:vec4f, color:vec4f }
@group(1) @binding(0) var<storage,read> instances:array<Instance>;
struct Out {
 @builtin(position) position:vec4f,
 @location(0) color:vec4f,
 @location(1) uv:vec2f,
 @location(2) @interpolate(flat) shape:u32,
 @location(3) normal:vec3f,
}
fn rotate(q:vec4f,v:vec3f)->vec3f { let t=2.*cross(q.xyz,v); return v+q.w*t+cross(q.xyz,t); }
@vertex fn vertex(@builtin(vertex_index) vertex:u32,@builtin(instance_index) index:u32)->Out {
 let item=instances[index];var out:Out;out.color=item.color;out.shape=u32(item.center.w);
 let uvs=array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(1,1),vec2f(0,0),vec2f(1,1),vec2f(0,1));
 let uv=uvs[vertex%6u];out.uv=uv;
 if(out.shape==1u){
  // Camera-facing disc at the sample's radius; faces after the first collapse to nothing.
  if(vertex>=6u){out.position=vec4f(0,0,2,1);out.normal=vec3f(0,0,1);return out;}
  let r=item.half.x;let corner=(uv*2.-1.)*r;
  out.position=projectWorld(item.center.xyz+camera.right.xyz*corner.x+camera.up.xyz*corner.y);
  out.normal=-camera.forward.xyz;return out;
 }
 let f=vertex/6u;var local=vec3f(0);var normal=vec3f(0);
 switch f {
  case 0u:{local=vec3f(-1,uv.y*2.-1.,uv.x*2.-1.);normal=vec3f(-1,0,0);}
  case 1u:{local=vec3f(1,uv.y*2.-1.,1.-uv.x*2.);normal=vec3f(1,0,0);}
  case 2u:{local=vec3f(uv.x*2.-1.,-1,1.-uv.y*2.);normal=vec3f(0,-1,0);}
  case 3u:{local=vec3f(uv.x*2.-1.,1,uv.y*2.-1.);normal=vec3f(0,1,0);}
  case 4u:{local=vec3f(1.-uv.x*2.,uv.y*2.-1.,-1);normal=vec3f(0,0,-1);}
  default:{local=vec3f(uv.x*2.-1.,uv.y*2.-1.,1);normal=vec3f(0,0,1);}
 }
 out.position=projectWorld(item.center.xyz+rotate(item.rotation,local*item.half.xyz));
 out.normal=rotate(item.rotation,normal);return out;
}
@fragment fn fragment(v:Out)->@location(0) vec4f {
 let light=normalize(vec3f(.45,.8,.35));
 if(v.shape==1u){
  let p=v.uv*2.-1.;let d=dot(p,p);if(d>1.){discard;}
  let shade=.45+.55*sqrt(1.-d);return vec4f(v.color.rgb*shade*v.color.a,1.);
 }
 let shade=.42+.58*max(dot(normalize(v.normal),light),0.);
 let edge=min(min(v.uv.x,1.-v.uv.x),min(v.uv.y,1.-v.uv.y));
 let outline=select(1.,.62,edge<.03);
 return vec4f(v.color.rgb*shade*outline,1.);
}
`;
export function createBuilderRenderer(device: GPUDevice, format: GPUTextureFormat) {
  return createInstancedRenderer(device, format, {
    shader: SHADER,
    fragment: 'fragment',
    clear: [0.035, 0.05, 0.075, 1],
    maxInstances: MAX_INSTANCES,
    stride: INSTANCE_FLOATS * 4,
    history: 512,
    drawEmpty: false,
    invalidTarget: 'Invalid builder render targets.',
    data: (scene: BuilderScene) => scene,
    instances: (scene) => scene.instances,
    cacheKey: (scene) => scene.identity,
    metrics: (stats) => ({
      /** Completed-frame durations (encode through GPU completion), most recent 512. */
      get timings() {
        return [...stats.times];
      },
      get worstFrameMs() {
        return stats.worst;
      },
      get frameCount() {
        return stats.frames;
      },
      resetTimings() {
        stats.times.length = 0;
        stats.worst = 0;
      },
    }),
  });
}
export type BuilderRenderer = Awaited<ReturnType<typeof createBuilderRenderer>>;
