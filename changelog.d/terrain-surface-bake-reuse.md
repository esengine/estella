---
section: Fixed
commits:
  - fix(terrain): preserve equivalent surface bakes when detail changes
---
**Terrain keeps its baked textures through more LOD changes.** Changing the terrain detail range now keeps the baked texture on patches where the layer tiling is unchanged, avoiding a temporary switch back to live layer shading.
