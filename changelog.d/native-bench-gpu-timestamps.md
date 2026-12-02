---
section: Fixed
commits:
  - fix(profiler): preserve native GPU benchmark timestamp precision
---
**Native benchmarks resolve short GPU passes with finer timing.** An explicit benchmark uses the GPU's timestamp precision on Dawn devices that support timestamp queries.
