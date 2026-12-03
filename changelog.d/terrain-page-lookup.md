---
section: Changed
commits:
  - perf(terrain): avoid redundant atlas page lookups
---
**Terrain spends less CPU time choosing atlas pages to draw.** Pages already in the atlas resolve directly. Terrain still fills gaps with coarser pages as new detail streams in.
