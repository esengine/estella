---
section: Changed
commits:
  - "perf(webgpu): a frame's passes go to the GPU's queue together"
  - "fix(webgpu): the second Metal queue lets go of a texture's bindings when the texture goes"
---
**Under WebGPU a frame's passes go to the GPU together.** Each render pass and each compute dispatch was handed over by itself, and each handover costs the CPU, most of all on a phone. They now wait for the end of the frame and go in one, except where the engine rewrites data that a waiting pass still has to read: that pass goes first, so the picture is the same. A dispatch also keeps its bindings from one frame to the next instead of making them again. At a phone's CPU speed the passes of a frame cost 0.5 to 0.9 ms less in the scenes measured. If the browser reports a pass as invalid, the passes go one by one again, and the faulty one costs the frame only itself.
