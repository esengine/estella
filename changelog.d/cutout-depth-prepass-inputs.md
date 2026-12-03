---
section: Changed
commits:
  - perf(render): narrow cutout depth prepass inputs
---
**Cut-out meshes pass fewer values through the depth prepass.** The prepass carries texture coordinates and vertex opacity for coverage, which reduces shader work for foliage and other cut-out meshes.
