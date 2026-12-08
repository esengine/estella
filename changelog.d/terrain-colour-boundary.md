---
section: Fixed
commits:
  - fix(terrain): share the clipped mesh across terrain passes
---
**Finite terrain keeps its colour up to the clipped edge.** Terrain colour, depth and shadows use the same clipped mesh, preventing a thin strip at the edge from losing colour because of rounding.
