---
section: Changed
commits:
  - perf(terrain): skip unused normals in wide layer taps
---
**Terrain and planet layers use fewer texture reads at a distance.** The wider tile supplies color and mask data. The surface normal comes from the regular tile.
