---
section: Fixed
commits:
  - fix(render): preserve terrain heights at clipped page edges
---
**Sloped terrain keeps its authored height at the edges of its area.** Height, normals, and paint use the terrain edge's sampled value where the area clips through a terrain grid cell, keeping the visible surface and its shadow aligned.
