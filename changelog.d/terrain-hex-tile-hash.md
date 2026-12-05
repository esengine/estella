---
section: Fixed
commits:
  - fix(terrain): make hex tiling consistent across GPU backends
---
**Terrain hex tiles use the same random placement across rendering backends.** Cell offsets and rotations now use an integer hash. Existing terrain with hex tiling enabled will get a different random arrangement of its textures.
