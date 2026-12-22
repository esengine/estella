---
section: Changed
commits:
  - "feat(render): under WebGPU the GPU chooses which placed instances a camera draws, and draws them indirectly"
---
**Under WebGPU, a field of plants costs the CPU by the patch and not by the plant.** Which instances of a `MeshInstances` set are in view, near enough, and drawn with which mesh used to be worked out one by one on the CPU every frame the camera moved, and the survivors' records sent to the GPU again. A compute pass does it now: the records stay on the GPU, and the draws take their counts from it. The picture is the same. Shadow maps and WebGL2 still choose on the CPU. It takes over from 4096 instances in a camera's reach, below which the CPU is quicker; the quality setting `gpuPlacementInstances` moves that point, and 0 leaves it to the CPU. The GPU timings list the new pass as `placement-cull`, and a compute pass that followed a clear now shows its own time there instead of the clear's.
