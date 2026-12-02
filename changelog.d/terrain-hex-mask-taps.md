---
section: Changed
commits:
  - perf(terrain): skip negligible hex mask taps
---
**Terrain and planet surface shading skip negligible hex mask reads.** The shaders use the packed height range to bound a cell's contribution before sampling its mask.
