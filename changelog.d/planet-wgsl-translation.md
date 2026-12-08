---
section: Fixed
commits:
  - fix(shader): translate vertex world position overrides to WGSL
---
**GLSL vertex hooks can override world position on WebGPU.** The shader translator now recognizes the writable world position used by procedural meshes that opt in with `ES_VERTEX_WORLD_POSITION`. The built-in Planet shader uses this path, generating its WGSL from the same source used by WebGL.
