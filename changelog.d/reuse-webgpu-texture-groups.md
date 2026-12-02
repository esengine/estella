---
section: Changed
commits:
  - perf(render): keep WebGPU texture groups across uniform changes
---
**WebGPU draw submission reuses texture bindings when only uniform buffers or ranges change.** Consecutive draws using the same textures avoid resolving those textures and samplers again.
