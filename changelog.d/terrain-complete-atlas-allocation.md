---
section: Fixed
commits:
  - fix(terrain): publish only complete atlas allocations
---
**Terrain keeps its previous draw and collision when an atlas cannot be allocated.** Incomplete height and paint atlas sets are released. Surface queries and collisions use the loaded ground even when preparing its draw fails.
