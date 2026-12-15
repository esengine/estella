---
section: Changed
commits:
  - perf(terrain): share published edge codes with patch placement
---
**Streamed terrain takes less CPU time to place patches as the camera moves.** Terrain now reuses the edge data it already calculated to join neighbouring detail levels, including on displaced surfaces.
