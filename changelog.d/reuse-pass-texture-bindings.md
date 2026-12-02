---
section: Changed
commits:
  - perf(render): reuse resolved WebGPU texture groups within a pass
---
**WebGPU reuses resolved texture bindings when a set of textures returns within the same pass.** Draws that alternate among a small set of materials avoid rebuilding the same view and sampler lists.
