---
section: Changed
commits:
  - perf(planet): reuse camera projection during terrain LOD selection
---
**Moving around a planet takes less CPU time to select its terrain detail.** The LOD traversal shares the camera projection and position buffers across nodes and atlas budget retries.
