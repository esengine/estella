---
section: Fixed
commits:
  - fix(render): sample dynamic resolution only on drawn frames
---
**Dynamic resolution keeps its scale while a scene is idle.** Render on Demand skips timing samples along with the draws, so the last GPU time cannot repeatedly lower the resolution of a still scene.
