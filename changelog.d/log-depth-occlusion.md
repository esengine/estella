---
section: Fixed
commits:
  - fix(render): preserve occlusion ordering with logarithmic depth
---
**Depth occlusion respects the source camera's encoding.** In the experimental logarithmic mode, occlusion culling now reconstructs the previous frame's surfaces with the captured clip planes and compares bounds without losing far-distance precision.
