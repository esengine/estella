---
section: Fixed
commits:
  - fix(terrain): blend anti-tiling into layer displacement
---
**Terrain relief transitions smoothly as anti-tiling is increased.** Geometry displacement uses the same blend thresholds as the terrain material, keeping the surface and its shadows aligned when only a little randomization is requested.
