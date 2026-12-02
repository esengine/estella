---
section: Added
commits:
  - feat(profiler): print native benchmark GPU scopes
---
**Native benchmarks can report GPU time by render pass.** Set `ESTELLA_BENCH_GPU_DETAIL=1` alongside `ESTELLA_BENCH_FRAMES` to print the latest GPU scopes. GLES devices with timer queries can also split scene timings by shader.
