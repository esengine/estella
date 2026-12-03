---
section: Changed
commits:
  - perf(terrain): skip paint reads for cached terrain surfaces
---
**Terrain virtual texture pages avoid extra paint texture reads.** When a baked surface is ready, the terrain shades it without re-reading the layer weights. Steep ground and pages still being baked continue to use the live layers.
