---
section: Changed
commits:
  - perf(render): accumulate soft shadow blockers without branching
---
**Soft 3D shadows take less GPU time in WebGL scenes.** The blocker search accumulates the same depths and sample counts without a branch for every tap.
