---
section: Fixed
commits:
  - fix(render): keep partial pixels in the depth occlusion grid
---
**Preserve visible objects through narrow gaps.** The depth occlusion grid now includes pixels that straddle a cell boundary, keeping wall openings visible at resolutions that do not divide evenly into the grid.
