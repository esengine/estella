---
section: Fixed
commits:
  - fix(terrain): clip sparse surface collision to authored tile edges
---
**Sparse terrain collision reaches fractional tile edges.** Ground queries, terrain raycasts and collision keep the authored ground all the way to its boundary, including where an edge falls between collision grid points.
