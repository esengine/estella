---
section: Changed
commits:
  - perf(terrain): simplify hex tiling blend weights
---
**Terrain hex tiling blends its texture samples with less shader work.** Terrain and planet materials use multiplications for the fixed seventh power in their shared blend weights.
