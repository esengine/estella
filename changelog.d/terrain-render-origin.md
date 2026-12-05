---
section: Fixed
commits:
  - fix(terrain): preserve terrain height across render-origin shifts
---
**Terrain stays at its authored elevation when the render origin moves.** Both terrain shaders keep their page heights and LOD distances in the renderer's coordinate space, and shoreline wetness still follows the world-space waterline.
