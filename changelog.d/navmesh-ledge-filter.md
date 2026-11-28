---
section: Changed
commits:
  - perf(navigation): stop scanning unreachable ledge candidates
---
**Navigation mesh baking is faster on stacked floors.** The voxel ledge filter stops checking a neighboring column once higher floors cannot change the result.
