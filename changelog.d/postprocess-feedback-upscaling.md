---
section: Fixed
commits:
  - fix(render): size post-process history after temporal upscaling
---
**Local lights remain visible in volumetric fog after temporal upscaling.** Post-processing passes with history buffers now use the same resolution as the surrounding passes after an upscale.
