---
section: Fixed
commits:
  - fix(render): preserve tiled model detail in large worlds
---
**Model surfaces keep their repeating detail far from the world origin.** Triplanar detail retains the scale and alignment of its texture, including when either sampler axis mirrors across tiles.
