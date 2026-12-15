---
section: Changed
commits:
  - perf(render): defer optional batch programs during synchronous mesh loading
---
**Mesh-only scenes can skip compiling unused batch shaders even with synchronous rendering.** On GL backends, materials marked `ES_MESH_FIRST` link their batch program when it is first needed. A sprite using the same material still waits for that program before drawing.
