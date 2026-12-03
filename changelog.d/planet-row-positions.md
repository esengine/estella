---
section: Changed
commits:
  - perf(planet): reuse adjacent terrain sample positions
---
**Planet terrain pages encode faster as the camera moves.** The engine reuses neighboring rows of world positions while generating the same heights, normals and paint textures.
