---
section: Fixed
commits:
  - fix(render): preserve precision in the scene depth copy
---
**Shallow water keeps its color in large 3D worlds.** The depth copy preserves small differences between surfaces at large distances, so water, ground blending, and soft particles can use the same depth.
