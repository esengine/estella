---
section: Fixed
commits:
  - fix(terrain): preserve slope shading at bounded edges
---
**Terrain keeps its slope shading and slope-based paint at the outer edge.** Terrain pages and heightmap normals account for the actual distance between samples at the edge, so a steep slope keeps its lighting and rock layer all the way to the boundary.
