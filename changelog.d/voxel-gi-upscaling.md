---
section: Fixed
commits:
  - fix(render): preserve the upscaled image in voxel global illumination
---
**Voxel global illumination preserves the whole image after temporal upscaling.** Its compute pass now keeps the incoming colour resolution and samples the corresponding scene depth, so it no longer enlarges one corner of the frame.
