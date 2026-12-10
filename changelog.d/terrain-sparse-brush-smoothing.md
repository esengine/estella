---
section: Fixed
commits:
  - fix(terrain): use overview samples across sparse brush boundaries
---
**Terrain brushes preserve height and paint at the edge of a missing tile.** Height smoothing, clay and paint smoothing read the surrounding overview where no detailed tile exists, avoiding trenches and colour bands along the boundary.
