---
section: Changed
commits:
  - perf(terrain): reuse row calculations while building pages
---
**Terrain pages take less CPU time to build as the camera moves.** Page generation reuses the coordinates and height indices shared by each sample row and skips encoding a second paint bank when a sample supplies only its first four weights.
