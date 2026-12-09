---
section: Changed
commits:
  - perf(terrain): reuse horizontal curves across tiled page samples
---
**Smooth tiled terrain pages build faster.** Page generation reuses height interpolation across rows while preserving terrain shape across tile seams and at the world boundary.
