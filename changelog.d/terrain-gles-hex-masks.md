---
section: Fixed
commits:
  - fix(terrain): keep hex mask reads uniform on GLES
---
**Layered terrain keeps its intended colours and material masks on Adreno GLES.** GLSL reads all three hex masks before blending them, and WebGPU still skips negligible mask reads.
