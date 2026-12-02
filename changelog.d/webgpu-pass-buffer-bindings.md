---
section: Changed
commits:
  - perf(render): reuse WebGPU buffer bindings within a pass
---
**WebGPU reuses vertex and index buffer bindings across draws in the same render pass.** This reduces CPU submission work when several draws use the same buffer ranges and index format.
