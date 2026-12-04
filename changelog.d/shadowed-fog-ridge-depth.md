---
section: Fixed
commits:
  - fix(render): keep shadowed fog samples on the correct surface
---
**Narrow silhouettes retain contrast in shadowed volumetric fog.** Fog lighting filters nearby samples using their surface depth and traces the pixel's own ray when its surface is missing from the reduced-resolution buffer.
