---
section: Changed
commits:
  - perf(render): skip the cloud shadow map under clear skies
---
**Clear skies free a tile in the shadow atlas.** Sky Atmosphere skips its cloud shadow map when both cloud layers and overcast have zero coverage, leaving the tile available for other shadows.
