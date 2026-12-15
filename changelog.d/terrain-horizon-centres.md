---
section: Fixed
commits:
  - fix(terrain): align baked occlusion and horizon maps with terrain cells
---
**Terrain occlusion and horizon shadows now line up with the ground.** Land baking samples each texel at the centre of its cell, correcting a half-cell offset that shifted shading on ridges and summits. Re-bake existing lands to update the maps. The WebGPU terrain shader also skips horizon texture reads when horizon shadows are disabled or the point is outside the map.
