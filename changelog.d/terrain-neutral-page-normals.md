---
section: Fixed
commits:
  - fix(terrain): preserve flat normals in ground atlases
---
**Level terrain retains its upright normal under low sunlight.** Terrain and planet pages, packed terrain layer normals, and baked terrain surfaces share an encoding that preserves zero slope.
