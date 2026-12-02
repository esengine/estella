---
section: Changed
commits:
  - perf(render): reuse sky and reflection bake calculations
---
**Dynamic sky lighting takes less time to bake.** Each panorama column reuses its horizon colour, and reflection mip levels reuse their sample directions for live skies, reflection probes and imported environments.
