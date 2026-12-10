---
section: Fixed
commits:
  - fix(render): preserve local particle offsets after rebasing
---
**Local-space particles stay aligned with parented emitters in large worlds.** CPU simulation, WebGPU compute, and WebGL transform feedback use the same rebased emitter position for drawing. Local GPU particle trails follow the emitter along with their particles.
