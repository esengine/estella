---
section: Fixed
commits:
  - fix(foliage): stream hand-placed plants in their rotated bounds
---
**Hand-placed plants stream at their positions after a horizontal rotation or mirror.** The near and far grids follow the plant field's transform, so a camera or other streaming source loads the cells it is actually near.
