---
section: Changed
commits:
  - perf(tilemap): skip chunk scans when only the collision origin moves
---
**Moving a tile layer's origin costs less in play mode.** When the tiles and collision settings stay the same, Estella moves the existing physics bodies without scanning the layer's chunks again.
