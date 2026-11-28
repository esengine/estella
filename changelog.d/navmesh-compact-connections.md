---
section: Changed
commits:
  - perf(navigation): reduce voxel neighbor work during mesh baking
---
**Navigation mesh baking checks stacked floors faster.** The compact heightfield skips floors outside the agent’s step range and writes each span’s four neighboring connections together.
