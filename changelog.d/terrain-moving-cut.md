---
section: Changed
commits:
  - perf(terrain): keep resident patches across small camera moves
---
**Moving cameras reuse unchanged terrain patches.** Terrain detail still follows the camera while the renderer reuses resident pages and mesh placement when the selected patches stay the same.
