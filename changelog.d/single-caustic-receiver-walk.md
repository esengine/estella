---
section: Changed
commits:
  - perf(render): collect both caustic receiver maps in one mesh walk
---
**Water caustics traverse scene meshes once to prepare their receiver maps.** The renderer routes stationary and moving meshes to their own map during the same walk.
