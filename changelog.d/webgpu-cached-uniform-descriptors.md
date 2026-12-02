---
section: Changed
commits:
  - perf(render): build WebGPU uniform descriptors only on cache misses
---
**WebGPU prepares uniform descriptors only when it needs a new bind group.** Scenes with many draws that reuse the same resources spend less CPU time on submission after warming the cache.
