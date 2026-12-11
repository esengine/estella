---
section: Fixed
commits:
  - fix(water): interpolate decoded distances across shorelines
---
**Shoreline shading follows the baked water boundary more closely.** Coarse water grids now preserve the shoreline location more accurately when the GPU blends distances between wet and dry samples.
