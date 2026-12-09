---
section: Changed
commits:
  - perf(terrain): allocate tiled paint buffers for sampled maps
---
**Streamed terrain uses less temporary memory when only part of the terrain is painted.** Detailed pages allocate weight buffers and a procedural fallback mask only as their samples need them.
