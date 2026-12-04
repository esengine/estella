---
section: Fixed
commits:
  - fix(editor): show WebGPU requirement only for effects without a fallback
  - fix(render): update active fragment fallbacks when effect values change
---
**Sharpen and Voxel GI respond to parameter changes on renderers using their fragment fallbacks.** With the effect already running, the renderer updates the active fallback passes. The inspector marks effects as WebGPU-only when they require compute support and have no fallback.
