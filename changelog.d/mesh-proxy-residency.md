---
section: Changed
commits:
  - perf(render): skip unchanged mesh lookups in retained draws
---
**Large 3D scenes spend less CPU time collecting mesh draws.** The renderer rechecks retained mesh geometry and its placement LOD when mesh resources change.
