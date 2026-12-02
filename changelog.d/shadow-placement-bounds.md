---
section: Changed
commits:
  - perf(render): reuse mesh placement bounds in shadow planning
---
**Shadow planning reuses bounds for mesh instances.** Terrain, foliage and other scenes with many placement sets spend less CPU time fitting 3D shadow maps. Edited placements and transforms invalidate the bounds before they can be reused.
