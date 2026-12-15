---
section: Changed
commits:
  - perf(render): run full-resolution AO only for missing samples
---
**SSAO and GTAO use less GPU time on native and WebGPU renderers.** The composite pass now computes full-resolution occlusion only where the reduced grid misses a surface, such as a thin foreground edge.
