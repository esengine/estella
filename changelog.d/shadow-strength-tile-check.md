---
section: Changed
commits:
  - perf(render): combine mesh shadow tile and strength checks
---
**Mesh shadow receivers combine the tile-count and shadow-strength checks.** This reduces the work needed to decide whether to sample a light's shadow map.
