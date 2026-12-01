---
section: Changed
commits:
  - perf(webgpu): reuse bound pipelines and shader layouts within draws
---
**Native WebGPU reuses resolved pipeline and binding state.** Repeated draws in a render pass reuse the pipeline already set on its encoder. Each shader also shares its resolved binding layouts with its pipeline variants and bind groups.
