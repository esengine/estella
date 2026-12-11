---
section: Fixed
commits:
  - fix(foliage): keep grass roots on finite terrain edges
---
**Grass stays rooted at the edge of raised terrain.** Cells that cross the terrain boundary place blades against the actual ground, while interior cells continue to use shared GPU grass patches.
