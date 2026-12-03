---
section: Changed
commits:
  - perf(render): precompute soft shadow blocker tap distances
---
**Soft shadow shaders reuse precomputed sample distances.** WebGL2 and WebGPU use the same table for blocker searches.
