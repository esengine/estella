---
section: Changed
commits:
  - perf(render): reuse pipeline setup across consecutive draws
---
**Consecutive draws in the same execution reuse the bound pipeline and its sampler mask.** This reduces CPU submission work when many draw commands use the same pipeline.
