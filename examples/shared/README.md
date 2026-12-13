# Shared client utilities

Utilities that more than one example client uses. They are plain TypeScript
with no engine imports.

| File | Role | Used by |
| --- | --- | --- |
| `frame-pump.ts` | One outstanding draw per invalidation with caller-supplied scheduling and guards | `scene-view.ts`, `tactical-slab/ui-runtime.ts` |
| `scene-view.ts` | Check for a runtime hold, acquire a native device, schedule frames and close the canvas | `reactive-chamber/view.ts`, `multiphysics-builder/view.ts` |
| `instanced-renderer.ts` | Own GPU buffers and submit one frame at a time using each client's shader, scene data and metrics | `reactive-chamber/renderer.ts`, `multiphysics-builder/renderer.ts` |
