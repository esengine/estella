---
section: Fixed
commits:
  - fix(water): keep optical surface height available in WGSL
---
**Water caustics render correctly on WebGPU with the GPU wave field enabled.** The optical surface shader keeps the same wave height function when it samples the field or computes waves directly.
