---
section: Changed
commits:
  - perf(render): meshes that stand still are drawn from records kept in video memory
---
**Meshes that stand still no longer cost the frame anything each.** A mesh left alone for a few frames beside others with the same mesh and material is drawn from records that stay in video memory, a block of neighbours at a time, until it moves or changes. Drawing a base of 5,000 still pieces took 0.8 to 1.9 ms of CPU a frame on a desktop and now takes 0.1 to 0.3 ms (WebGL2; WebGPU draws them the same way). Nothing has to be marked. The profiler's `render.resting.*` counters say how many meshes are drawn this way.
