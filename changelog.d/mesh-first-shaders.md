---
section: Changed
commits:
  - perf(render): link the batch shader of mesh-first materials on demand
---
**Water scenes avoid compiling an unused shader during WebGL startup.** With asynchronous linking enabled, shaders that declare `#pragma feature ES_MESH_FIRST` can load their material parameters and compile the mesh programs a scene uses. The full batch program stays available and compiles on its first use, including in previews.
