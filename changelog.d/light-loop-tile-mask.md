---
section: Changed
commits:
  - perf(render): skip light tile lookups when every light reaches every tile
---
**Directional-only scenes do less work per lit pixel.** 2D and 3D surfaces consult the light tile mask only when it can rule out a light. Local lights still use screen tiles where they reduce shading work.
