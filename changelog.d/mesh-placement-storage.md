---
section: Changed
commits:
  - perf(render): allocate placement data only for grouped meshes
---
**Ordinary meshes use less CPU memory in the renderer.** Only mesh instance groups now allocate storage for placement bounds, level-of-detail meshes and selection caches. This reduces the memory needed to retain large scenes of individually placed objects.
