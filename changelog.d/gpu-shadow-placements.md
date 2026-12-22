---
section: Changed
commits:
  - "feat(render): under WebGPU the GPU chooses which placed instances a sun's shadow maps hold"
---
**Under WebGPU, a field of plants that casts shadows costs the CPU by the patch too.** The camera's own instances were already chosen by the GPU, and a sun's shadow maps, which follow the camera, now have theirs chosen the same way: which are in each map, near enough to cast (`shadowDistance`), and throw a shadow into view. With 60,000 instances casting and the camera turning, drawing a frame took 24 to 41 ms of a phone-speed CPU and takes 15 to 19; with 240,000 it took 48 to 72 and takes 17 to 21. The picture is the same. The maps of lamps, and WebGL2, still choose on the CPU, and the quality setting `gpuPlacementInstances` governs both choices. The GPU timings list the new pass as `shadow-cull`.
