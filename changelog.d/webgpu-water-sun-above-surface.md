---
section: Changed
commits:
  - perf(render): skip WebGPU caustic preparation above water
---
**WebGPU skips preparing underwater sunlight for surfaces above the highest waves.** This reduces the lighting cost for dry terrain and meshes near water.
