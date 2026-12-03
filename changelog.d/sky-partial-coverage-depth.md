---
section: Changed
commits:
  - perf(render): limit sky coverage depth reads to partial surfaces
---
**Sky Atmosphere reads neighbouring depths only for partially covered surfaces.** This reduces sky compositing work while retaining the coverage of thin silhouettes and cutouts.
