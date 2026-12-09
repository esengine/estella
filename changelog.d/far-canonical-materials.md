---
section: Fixed
commits:
  - fix(render): share wide-depth clipping with canonical materials
---
**Distant particles remain visible with logarithmic depth.** Materials that use the engine's default vertex stage now share the clipping rule used by meshes and sprites.
